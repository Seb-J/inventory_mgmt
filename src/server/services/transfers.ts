// Suivi des transferts par les admins : demandé → validé → en route → arrivé (ou annulé).
// La localisation de l'outil ne change qu'à l'arrivée, déclarée par un admin.

import { ACTIVE_TRANSFER_STATES, isIsoDate } from '../../shared/types.ts';
import type { AdminTransferDTO, EventPayload, EventType, Id, Me, TransferOp, TransferState } from '../../shared/types.ts';
import { AppError } from '../context.ts';
import type { Ctx } from '../context.ts';
import { addEvent, bumpRev, transferDto } from './core.ts';
import type { ToolRow, TransferRow } from './core.ts';

type AdminRow = TransferRow & { tool_name: string; tool_code: string; requested_by_name: string };

const SELECT = `
  SELECT t.*, tools.name AS tool_name, tools.code AS tool_code, users.name AS requested_by_name
  FROM transfers t
  JOIN tools ON tools.id = t.tool_id
  JOIN users ON users.id = t.requested_by`;

function toAdmin(row: AdminRow): AdminTransferDTO {
  return { ...transferDto(row), toolName: row.tool_name, toolCode: row.tool_code, requestedByName: row.requested_by_name };
}

/** Transferts dont la date prévue tombe dans l'intervalle, plus tous ceux encore en cours. */
export function listTransfers(ctx: Ctx, range: { from?: string; to?: string } = {}): AdminTransferDTO[] {
  const from = range.from && isIsoDate(range.from) ? range.from : '0000-01-01';
  const to = range.to && isIsoDate(range.to) ? range.to : '9999-12-31';
  return ctx.db
    .all<AdminRow>(
      `${SELECT}
       WHERE (t.planned_date BETWEEN ? AND ?) OR t.state IN ('requested', 'approved', 'in_transit')
       ORDER BY t.planned_date, t.created_at`,
      from,
      to,
    )
    .map(toAdmin);
}

const NEXT: Record<Exclude<TransferOp['type'], 'reschedule'>, { from: TransferState[]; to: TransferState; event: EventType }> = {
  approve: { from: ['requested'], to: 'approved', event: 'transfer_approved' },
  start: { from: ['requested', 'approved'], to: 'in_transit', event: 'transfer_started' },
  complete: { from: ['requested', 'approved', 'in_transit'], to: 'done', event: 'transfer_done' },
  cancel: { from: ['requested', 'approved', 'in_transit'], to: 'cancelled', event: 'transfer_cancelled' },
};

function applyOne(ctx: Ctx, actor: Me, row: TransferRow, op: TransferOp): boolean {
  const now = ctx.now();
  const log = (type: EventType, payload: EventPayload): void =>
    addEvent(ctx, { toolId: row.tool_id, type, actorId: actor.id, occurredAt: now, payload: { transferId: row.id, ...payload } });

  if (op.type === 'reschedule') {
    if (!ACTIVE_TRANSFER_STATES.includes(row.state)) return false;
    if (op.plannedDate === row.planned_date) return true;
    ctx.db.run('UPDATE transfers SET planned_date = ?, handled_by = ?, updated_at = ? WHERE id = ?', op.plannedDate, actor.id, now, row.id);
    log('transfer_rescheduled', { plannedDate: op.plannedDate });
    return true;
  }

  const step = NEXT[op.type];
  if (!step.from.includes(row.state)) return false;

  const plannedDate = op.type === 'approve' && op.plannedDate ? op.plannedDate : row.planned_date;
  ctx.db.run(
    'UPDATE transfers SET state = ?, planned_date = ?, handled_by = ?, updated_at = ? WHERE id = ?',
    step.to,
    plannedDate,
    actor.id,
    now,
    row.id,
  );

  if (op.type === 'complete') {
    // À l'arrivée, l'outil est sur le lieu de destination et n'est plus au nom de personne.
    const tool = ctx.db.get<ToolRow>('SELECT * FROM tools WHERE id = ?', row.tool_id) as ToolRow;
    ctx.db.run(
      'UPDATE tools SET location_id = ?, location_since = ?, holder_id = NULL, holder_since = ?, updated_at = ? WHERE id = ?',
      row.to_location_id,
      tool.location_id === row.to_location_id ? tool.location_since : now,
      now,
      now,
      row.tool_id,
    );
    log(step.event, { fromLocationId: tool.location_id, toLocationId: row.to_location_id, fromHolderId: tool.holder_id });
  } else {
    log(step.event, { plannedDate, toLocationId: row.to_location_id });
  }
  return true;
}

/**
 * Applique une opération à un ou plusieurs transferts (traitement groupé depuis le calendrier).
 * Sur un seul transfert, une opération impossible est une erreur ; sur un groupe, les transferts
 * qui ne sont pas dans le bon état sont simplement laissés tels quels.
 */
export function applyTransferOp(ctx: Ctx, actor: Me, ids: Id[], op: TransferOp): AdminTransferDTO[] {
  if ((op.type === 'reschedule' || (op.type === 'approve' && op.plannedDate !== undefined)) && !isIsoDate(op.plannedDate)) {
    throw new AppError('invalid', 'plannedDate');
  }
  const unique = [...new Set(ids)];
  return ctx.db.tx(() => {
    let touched = 0;
    for (const id of unique) {
      const row = ctx.db.get<TransferRow>('SELECT * FROM transfers WHERE id = ?', id);
      if (!row) throw new AppError('not_found');
      if (applyOne(ctx, actor, row, op)) touched += 1;
      else if (unique.length === 1) throw new AppError('invalid_transition');
    }
    if (touched > 0) bumpRev(ctx);
    return unique.map((id) => toAdmin(ctx.db.get<AdminRow>(`${SELECT} WHERE t.id = ?`, id) as AdminRow));
  });
}
