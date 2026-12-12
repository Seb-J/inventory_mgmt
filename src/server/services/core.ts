// Briques communes aux services : numéro de révision du catalogue, journal d'événements,
// conversions ligne SQL → objet d'API.

import { randomBytes } from 'node:crypto';

import { generateCode } from '../../shared/codes.ts';
import { buildTree, pathLabel, rootOf } from '../../shared/tree.ts';
import type { Tree } from '../../shared/tree.ts';
import type {
  AdminToolDTO,
  EventPayload,
  EventType,
  Id,
  LocationDTO,
  StatusDTO,
  TransferDTO,
  TransferState,
} from '../../shared/types.ts';
import type { Ctx } from '../context.ts';

// --- Révision ---

export function getRev(ctx: Ctx): number {
  const row = ctx.db.get<{ value: string }>("SELECT value FROM meta WHERE key = 'rev'");
  return Number(row?.value ?? 1);
}

/** À appeler dans toute transaction qui modifie ce que les téléphones synchronisent. */
export function bumpRev(ctx: Ctx): void {
  ctx.db.run("UPDATE meta SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT) WHERE key = 'rev'");
}

// --- Journal ---

export function addEvent(
  ctx: Ctx,
  event: { id?: Id; toolId: Id; type: EventType; actorId: Id | null; occurredAt: number; payload?: EventPayload },
): void {
  ctx.db.run(
    'INSERT INTO tool_events (id, tool_id, type, actor_id, occurred_at, recorded_at, payload) VALUES (?, ?, ?, ?, ?, ?, ?)',
    event.id ?? ctx.uuid(),
    event.toolId,
    event.type,
    event.actorId,
    event.occurredAt,
    ctx.now(),
    JSON.stringify(event.payload ?? {}),
  );
}

// --- Outils ---

export interface ToolRow {
  id: Id;
  code: string;
  name: string;
  description: string;
  photo: string | null;
  thumb: string | null;
  status_id: Id;
  status_since: number;
  location_id: Id;
  location_since: number;
  holder_id: Id | null;
  holder_since: number;
  created_at: number;
  updated_at: number;
  archived_at: number | null;
}

export function toolDto(row: ToolRow, categoryIds: Id[]): AdminToolDTO {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    description: row.description,
    photo: row.photo,
    thumb: row.thumb,
    statusId: row.status_id,
    statusSince: row.status_since,
    locationId: row.location_id,
    locationSince: row.location_since,
    holderId: row.holder_id,
    holderSince: row.holder_since,
    categoryIds,
    updatedAt: row.updated_at,
    createdAt: row.created_at,
    archivedAt: row.archived_at,
  };
}

export function categoriesByTool(ctx: Ctx): Map<Id, Id[]> {
  const map = new Map<Id, Id[]>();
  for (const row of ctx.db.all<{ tool_id: Id; category_id: Id }>('SELECT tool_id, category_id FROM tool_categories')) {
    const list = map.get(row.tool_id);
    if (list) list.push(row.category_id);
    else map.set(row.tool_id, [row.category_id]);
  }
  return map;
}

// --- Lieux ---

interface LocationRow {
  id: Id;
  parent_id: Id | null;
  name: string;
  code: string;
  sort_order: number;
}

export function listLocations(ctx: Ctx, includeArchived = false): LocationDTO[] {
  const where = includeArchived ? '' : 'WHERE archived_at IS NULL';
  return ctx.db
    .all<LocationRow>(`SELECT id, parent_id, name, code, sort_order FROM locations ${where} ORDER BY sort_order, name`)
    .map((r) => ({ id: r.id, parentId: r.parent_id, name: r.name, code: r.code, sortOrder: r.sort_order }));
}

export function locationTree(ctx: Ctx, includeArchived = false): Tree<LocationDTO> {
  return buildTree(listLocations(ctx, includeArchived));
}

export function siteIdOf(tree: Tree<LocationDTO>, locationId: Id): Id | null {
  return rootOf(tree, locationId)?.id ?? null;
}

export function locationLabel(tree: Tree<LocationDTO>, locationId: Id): string {
  return pathLabel(tree, locationId) || '?';
}

export function activeLocationExists(ctx: Ctx, id: Id): boolean {
  return ctx.db.get('SELECT 1 AS x FROM locations WHERE id = ? AND archived_at IS NULL', id) !== undefined;
}

// --- Statuts ---

interface StatusRow {
  id: Id;
  name: string;
  color: string;
  email_alert: number;
  is_default: number;
  sort_order: number;
}

export function listStatuses(ctx: Ctx, includeArchived = false): StatusDTO[] {
  const where = includeArchived ? '' : 'WHERE archived_at IS NULL';
  return ctx.db
    .all<StatusRow>(`SELECT id, name, color, email_alert, is_default, sort_order FROM statuses ${where} ORDER BY sort_order, name`)
    .map((r) => ({
      id: r.id,
      name: r.name,
      color: r.color,
      emailAlert: r.email_alert === 1,
      isDefault: r.is_default === 1,
      sortOrder: r.sort_order,
    }));
}

// --- Transferts ---

export interface TransferRow {
  id: Id;
  tool_id: Id;
  requested_by: Id;
  from_location_id: Id;
  to_location_id: Id;
  planned_date: string;
  remark: string;
  state: TransferState;
  created_at: number;
  updated_at: number;
}

export function transferDto(r: TransferRow): TransferDTO {
  return {
    id: r.id,
    toolId: r.tool_id,
    requestedBy: r.requested_by,
    fromLocationId: r.from_location_id,
    toLocationId: r.to_location_id,
    plannedDate: r.planned_date,
    remark: r.remark,
    state: r.state,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export const ACTIVE_STATES_SQL = "('requested', 'approved', 'in_transit')";

// --- Mini-codes ---

/** Code unique à la fois parmi les outils et les lieux, pour que la saisie manuelle soit sans ambiguïté. */
export function newCode(ctx: Ctx): string {
  for (let attempt = 0; attempt < 20; attempt++) {
    const code = generateCode((n) => randomBytes(n));
    const taken =
      ctx.db.get('SELECT 1 AS x FROM tools WHERE code = ?', code) ?? ctx.db.get('SELECT 1 AS x FROM locations WHERE code = ?', code);
    if (!taken) return code;
  }
  throw new Error('Impossible de générer un code unique');
}
