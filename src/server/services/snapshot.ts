// Ce que les téléphones téléchargent : le catalogue complet (quelques centaines d'outils, donc
// un seul envoi plutôt qu'une synchro différentielle) et, à la demande, l'historique d'un outil.

import type { EventDTO, EventPayload, EventType, Id, Snapshot, SyncResponse, Timeline, UserRef } from '../../shared/types.ts';
import { AppError } from '../context.ts';
import type { Ctx } from '../context.ts';
import { listCategories } from './catalog.ts';
import {
  ACTIVE_STATES_SQL,
  categoriesByTool,
  getRev,
  listLocations,
  listStatuses,
  locationLabel,
  locationTree,
  toolDto,
  transferDto,
} from './core.ts';
import type { ToolRow, TransferRow } from './core.ts';

export function buildSnapshot(ctx: Ctx): Snapshot {
  // Une seule transaction : toutes les tables sont lues au même numéro de révision.
  return ctx.db.tx(() => {
    const categories = categoriesByTool(ctx);
    const tools = ctx.db
      .all<ToolRow>('SELECT * FROM tools WHERE archived_at IS NULL ORDER BY name COLLATE NOCASE, code')
      .map((row) => {
        const { archivedAt: _archivedAt, createdAt: _createdAt, ...dto } = toolDto(row, categories.get(row.id) ?? []);
        return dto;
      });

    // Les comptes actifs, plus toute personne encore détentrice d'un outil ou à l'origine d'un transfert en cours.
    const users = ctx.db.all<UserRef>(
      `SELECT id, name FROM users
       WHERE status = 'active'
          OR id IN (SELECT holder_id FROM tools WHERE holder_id IS NOT NULL AND archived_at IS NULL)
          OR id IN (SELECT requested_by FROM transfers WHERE state IN ${ACTIVE_STATES_SQL})
       ORDER BY name COLLATE NOCASE`,
    );

    const transfers = ctx.db
      .all<TransferRow>(`SELECT * FROM transfers WHERE state IN ${ACTIVE_STATES_SQL} ORDER BY planned_date, created_at`)
      .map(transferDto);

    return {
      rev: getRev(ctx),
      epoch: ctx.epoch,
      serverTime: ctx.now(),
      tools,
      locations: listLocations(ctx),
      categories: listCategories(ctx),
      statuses: listStatuses(ctx),
      users,
      transfers,
    };
  });
}

/** Réponse à un téléphone qui annonce la révision qu'il possède déjà. */
export function getSync(ctx: Ctx, known: { rev: number; epoch: string } | null): SyncResponse {
  const rev = getRev(ctx);
  if (known && known.rev === rev && known.epoch === ctx.epoch) return { unchanged: true, rev, serverTime: ctx.now() };
  return buildSnapshot(ctx);
}

interface EventRow {
  id: Id;
  tool_id: Id;
  type: EventType;
  actor_id: Id | null;
  occurred_at: number;
  recorded_at: number;
  payload: string;
}

export function getTimeline(ctx: Ctx, toolId: Id, limit = 100): Timeline {
  if (!ctx.db.get('SELECT 1 AS x FROM tools WHERE id = ?', toolId)) throw new AppError('not_found');

  const events: EventDTO[] = ctx.db
    .all<EventRow>(
      'SELECT * FROM tool_events WHERE tool_id = ? ORDER BY occurred_at DESC, recorded_at DESC LIMIT ?',
      toolId,
      Math.min(Math.max(limit, 1), 500),
    )
    .map((r) => ({
      id: r.id,
      toolId: r.tool_id,
      type: r.type,
      actorId: r.actor_id,
      occurredAt: r.occurred_at,
      recordedAt: r.recorded_at,
      payload: JSON.parse(r.payload) as EventPayload,
    }));

  const userIds = new Set<Id>();
  const locationIds = new Set<Id>();
  const statusIds = new Set<Id>();
  for (const e of events) {
    if (e.actorId) userIds.add(e.actorId);
    if (e.payload.fromHolderId) userIds.add(e.payload.fromHolderId);
    if (e.payload.fromLocationId) locationIds.add(e.payload.fromLocationId);
    if (e.payload.toLocationId) locationIds.add(e.payload.toLocationId);
    if (e.payload.fromStatusId) statusIds.add(e.payload.fromStatusId);
    if (e.payload.toStatusId) statusIds.add(e.payload.toStatusId);
  }

  const refs: Timeline['refs'] = { users: {}, locations: {}, statuses: {} };
  for (const id of userIds) {
    const row = ctx.db.get<{ name: string }>('SELECT name FROM users WHERE id = ?', id);
    if (row) refs.users[id] = row.name;
  }
  // Lieux et statuts archivés compris : l'historique doit rester lisible.
  const tree = locationTree(ctx, true);
  for (const id of locationIds) refs.locations[id] = locationLabel(tree, id);
  const statuses = new Map(listStatuses(ctx, true).map((s) => [s.id, s.name]));
  for (const id of statusIds) refs.statuses[id] = statuses.get(id) ?? '?';

  return { events, refs };
}
