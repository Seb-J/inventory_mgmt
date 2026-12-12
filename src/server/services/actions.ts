// Réception des actions des techniciens (prendre, ranger, déposer, statut, commentaire, demande
// de transfert). Elles arrivent par lots, parfois des heures après le geste : chaque action porte
// un identifiant unique (jamais rejouée deux fois) et son heure d'origine.

import { applyAction, pickState, sameState } from '../../shared/rules.ts';
import type { Action, ActionResult, ActionsResponse, EventPayload, EventType, Id, Me, RejectReason } from '../../shared/types.ts';
import { isUuid, parseAction } from '../../shared/validate.ts';
import type { Ctx } from '../context.ts';
import { alertLocationChanged, alertStatusChanged, alertTransferRequested } from './alerts.ts';
import { ACTIVE_STATES_SQL, activeLocationExists, addEvent, bumpRev, getRev, listStatuses } from './core.ts';
import type { ToolRow } from './core.ts';

function compute(ctx: Ctx, user: Me, action: Action, requestedAt: number): ActionResult {
  const fail = (reason: RejectReason): ActionResult => ({ id: action.id, ok: false, reason });

  const row = ctx.db.get<ToolRow>('SELECT * FROM tools WHERE id = ? AND archived_at IS NULL', action.toolId);
  if (!row) return fail('tool_not_found');
  // Le journal est daté : un geste ne peut pas précéder l'existence de la fiche (ni, plus haut, venir du futur).
  const at = Math.max(requestedAt, row.created_at);

  const before = pickState({
    holderId: row.holder_id,
    holderSince: row.holder_since,
    locationId: row.location_id,
    locationSince: row.location_since,
    statusId: row.status_id,
    statusSince: row.status_since,
  });
  const statuses = listStatuses(ctx);
  const result = applyAction(before, action, {
    actorId: user.id,
    at,
    hasLocation: (id) => activeLocationExists(ctx, id),
    hasStatus: (id) => statuses.some((s) => s.id === id),
    activeTransfer:
      ctx.db.get(`SELECT 1 AS x FROM transfers WHERE tool_id = ? AND state IN ${ACTIVE_STATES_SQL}`, row.id) !== undefined,
  });
  if (!result.ok) return fail(result.reason);

  const { next } = result;
  let changed = false;
  if (!sameState(before, next)) {
    ctx.db.run(
      `UPDATE tools SET holder_id = ?, holder_since = ?, location_id = ?, location_since = ?,
                        status_id = ?, status_since = ?, updated_at = ? WHERE id = ?`,
      next.holderId,
      next.holderSince,
      next.locationId,
      next.locationSince,
      next.statusId,
      next.statusSince,
      ctx.now(),
      row.id,
    );
    changed = true;
  }

  if (!result.noop) {
    changed = true;
    const log = (type: EventType, payload: EventPayload): void =>
      // L'événement reprend l'identifiant de l'action : l'interface peut ainsi reconnaître ses propres envois.
      addEvent(ctx, { id: action.id, toolId: row.id, type, actorId: user.id, occurredAt: at, payload });

    switch (action.type) {
      case 'take':
        log('taken', { fromHolderId: before.holderId });
        break;

      case 'return':
        log('returned', { fromHolderId: before.holderId });
        break;

      case 'deposit':
        log('deposited', { fromHolderId: before.holderId, fromLocationId: before.locationId, toLocationId: next.locationId });
        alertLocationChanged(ctx, row, before.locationId, next.locationId, user.name);
        break;

      case 'status':
        log('status_changed', { fromStatusId: before.statusId, toStatusId: next.statusId });
        alertStatusChanged(ctx, { ...row, locationId: next.locationId }, before.statusId, next.statusId, user.name);
        break;

      case 'comment':
        log('comment', { text: action.text.trim() });
        break;

      case 'transfer_request': {
        const remark = action.remark.trim();
        ctx.db.run(
          `INSERT INTO transfers (id, tool_id, requested_by, from_location_id, to_location_id, planned_date, remark, state, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'requested', ?, ?)`,
          action.id,
          row.id,
          user.id,
          before.locationId,
          action.toLocationId,
          action.plannedDate,
          remark,
          at,
          ctx.now(),
        );
        log('transfer_requested', { transferId: action.id, toLocationId: action.toLocationId, plannedDate: action.plannedDate, remark });
        alertTransferRequested(
          ctx,
          row,
          { fromLocationId: before.locationId, toLocationId: action.toLocationId, plannedDate: action.plannedDate, remark },
          user.name,
        );
        break;
      }
    }
  }

  if (changed) bumpRev(ctx);
  return { id: action.id, ok: true, noop: result.noop };
}

function applyOne(ctx: Ctx, user: Me, action: Action, at: number): ActionResult {
  return ctx.db.tx(() => {
    const done = ctx.db.get<{ user_id: Id; result: string }>('SELECT user_id, result FROM processed_actions WHERE id = ?', action.id);
    if (done) {
      // Renvoi après une coupure : on rend le résultat d'origine sans rien rejouer.
      if (done.user_id !== user.id) return { id: action.id, ok: false, reason: 'invalid' };
      return JSON.parse(done.result) as ActionResult;
    }
    const result = compute(ctx, user, action, at);
    ctx.db.run(
      'INSERT INTO processed_actions (id, user_id, result, created_at) VALUES (?, ?, ?, ?)',
      action.id,
      user.id,
      JSON.stringify(result),
      ctx.now(),
    );
    return result;
  });
}

/** Erreur de contrainte SQLite (doublon de clé, référence inconnue) : rejouer l'action donnerait le même échec. */
function isConstraintViolation(error: unknown): boolean {
  const e = error as { code?: unknown; errcode?: unknown } | null;
  return e?.code === 'ERR_SQLITE_ERROR' && typeof e.errcode === 'number' && (e.errcode & 0xff) === 19;
}

/**
 * Applique un lot d'actions, dans l'ordre. Chaque action a sa propre transaction : une action
 * refusée n'empêche pas les suivantes de passer.
 *
 * Une panne passagère (disque plein, base occupée) n'est pas un refus : le traitement s'arrête là,
 * sans réponse pour cette action ni pour les suivantes, et le téléphone les garde pour les renvoyer.
 */
export function applyActions(ctx: Ctx, user: Me, batch: { actions: unknown[] }): ActionsResponse {
  const now = ctx.now();

  const results: ActionResult[] = [];
  for (const raw of batch.actions) {
    const action = parseAction(raw);
    if (!action) {
      const id = (raw as { id?: unknown } | null)?.id;
      if (isUuid(id)) results.push({ id, ok: false, reason: 'invalid' });
      continue;
    }
    // Le téléphone date déjà ses gestes à l'heure du serveur ; un geste ne peut pas venir du futur.
    const at = Math.min(now, action.occurredAt);
    try {
      results.push(applyOne(ctx, user, action, at));
    } catch (error) {
      if (isConstraintViolation(error)) {
        // Identifiant déjà pris par autre chose : cette action ne passera jamais, on la refuse pour de bon.
        results.push({ id: action.id, ok: false, reason: 'invalid' });
        continue;
      }
      console.error('action non traitée, le téléphone la renverra', action.id, error);
      break;
    }
  }
  return { results, rev: getRev(ctx) };
}
