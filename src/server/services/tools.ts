// Fiches outils côté admin : création, modification, duplication, archivage, photo.
// Une fiche = un objet physique. Vingt-cinq tournevis identiques font vingt-cinq fiches,
// d'où la duplication.

import { LIMITS } from '../../shared/types.ts';
import type { AdminToolDTO, Id } from '../../shared/types.ts';
import { AppError } from '../context.ts';
import type { Ctx } from '../context.ts';
import { alertLocationChanged, alertStatusChanged } from './alerts.ts';
import { defaultStatusId } from './catalog.ts';
import { ACTIVE_STATES_SQL, activeLocationExists, addEvent, bumpRev, categoriesByTool, newCode, toolDto } from './core.ts';
import type { ToolRow } from './core.ts';

export function getToolRow(ctx: Ctx, id: Id): ToolRow {
  const row = ctx.db.get<ToolRow>('SELECT * FROM tools WHERE id = ?', id);
  if (!row) throw new AppError('not_found');
  return row;
}

function categoryIdsOf(ctx: Ctx, toolId: Id): Id[] {
  return ctx.db.all<{ category_id: Id }>('SELECT category_id FROM tool_categories WHERE tool_id = ?', toolId).map((r) => r.category_id);
}

export function getAdminTool(ctx: Ctx, id: Id): AdminToolDTO {
  return toolDto(getToolRow(ctx, id), categoryIdsOf(ctx, id));
}

export function listAdminTools(ctx: Ctx): AdminToolDTO[] {
  const categories = categoriesByTool(ctx);
  return ctx.db
    .all<ToolRow>('SELECT * FROM tools ORDER BY name COLLATE NOCASE, code')
    .map((row) => toolDto(row, categories.get(row.id) ?? []));
}

function setCategories(ctx: Ctx, toolId: Id, categoryIds: Id[]): void {
  ctx.db.run('DELETE FROM tool_categories WHERE tool_id = ?', toolId);
  for (const categoryId of new Set(categoryIds)) {
    if (!ctx.db.get('SELECT 1 AS x FROM categories WHERE id = ?', categoryId)) throw new AppError('not_found', 'category');
    ctx.db.run('INSERT INTO tool_categories (tool_id, category_id) VALUES (?, ?)', toolId, categoryId);
  }
}

function requireStatus(ctx: Ctx, id: Id): void {
  if (!ctx.db.get('SELECT 1 AS x FROM statuses WHERE id = ? AND archived_at IS NULL', id)) throw new AppError('not_found', 'status');
}

export interface ToolInput {
  name: string;
  description?: string;
  locationId: Id;
  statusId?: Id;
  categoryIds?: Id[];
}

function insertTool(ctx: Ctx, actorId: Id, input: ToolInput, photo: { photo: string | null; thumb: string | null }): Id {
  if (!activeLocationExists(ctx, input.locationId)) throw new AppError('not_found', 'location');
  const statusId = input.statusId ?? defaultStatusId(ctx);
  requireStatus(ctx, statusId);
  const id = ctx.uuid();
  const now = ctx.now();
  ctx.db.run(
    `INSERT INTO tools (id, code, name, description, photo, thumb, status_id, status_since, location_id, location_since,
                        holder_id, holder_since, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)`,
    id,
    newCode(ctx),
    input.name.trim(),
    input.description?.trim() ?? '',
    photo.photo,
    photo.thumb,
    statusId,
    now,
    input.locationId,
    now,
    now,
    now,
    now,
  );
  setCategories(ctx, id, input.categoryIds ?? []);
  addEvent(ctx, { toolId: id, type: 'created', actorId, occurredAt: now, payload: { toLocationId: input.locationId } });
  return id;
}

export function createTool(ctx: Ctx, actorId: Id, input: ToolInput): AdminToolDTO {
  return ctx.db.tx(() => {
    const id = insertTool(ctx, actorId, input, { photo: null, thumb: null });
    bumpRev(ctx);
    return getAdminTool(ctx, id);
  });
}

/** Crée `count` fiches identiques (même nom, lieu, catégories et photo), chacune avec son propre code. */
export function duplicateTool(ctx: Ctx, actorId: Id, id: Id, count: number): AdminToolDTO[] {
  if (!Number.isInteger(count) || count < 1 || count > LIMITS.duplicates) throw new AppError('invalid');
  return ctx.db.tx(() => {
    const source = getToolRow(ctx, id);
    const categoryIds = categoryIdsOf(ctx, id);
    const created: Id[] = [];
    for (let i = 0; i < count; i++) {
      created.push(
        insertTool(
          ctx,
          actorId,
          { name: source.name, description: source.description, locationId: source.location_id, categoryIds },
          { photo: source.photo, thumb: source.thumb },
        ),
      );
    }
    bumpRev(ctx);
    return created.map((toolId) => getAdminTool(ctx, toolId));
  });
}

export function updateTool(
  ctx: Ctx,
  actorId: Id,
  id: Id,
  patch: { name?: string; description?: string; locationId?: Id; statusId?: Id; categoryIds?: Id[] },
): AdminToolDTO {
  return ctx.db.tx(() => {
    const before = getToolRow(ctx, id);
    const now = ctx.now();
    const by = ctx.db.get<{ name: string }>('SELECT name FROM users WHERE id = ?', actorId)?.name ?? '?';
    const locationId = patch.locationId ?? before.location_id;

    if (patch.locationId !== undefined && patch.locationId !== before.location_id) {
      if (!activeLocationExists(ctx, patch.locationId)) throw new AppError('not_found', 'location');
      ctx.db.run('UPDATE tools SET location_id = ?, location_since = ? WHERE id = ?', patch.locationId, now, id);
      addEvent(ctx, {
        toolId: id,
        type: 'location_set',
        actorId,
        occurredAt: now,
        payload: { fromLocationId: before.location_id, toLocationId: patch.locationId },
      });
      alertLocationChanged(ctx, before, before.location_id, patch.locationId, by);
    }

    if (patch.statusId !== undefined && patch.statusId !== before.status_id) {
      requireStatus(ctx, patch.statusId);
      ctx.db.run('UPDATE tools SET status_id = ?, status_since = ? WHERE id = ?', patch.statusId, now, id);
      addEvent(ctx, {
        toolId: id,
        type: 'status_changed',
        actorId,
        occurredAt: now,
        payload: { fromStatusId: before.status_id, toStatusId: patch.statusId },
      });
      alertStatusChanged(ctx, { name: before.name, code: before.code, locationId }, before.status_id, patch.statusId, by);
    }

    ctx.db.run(
      'UPDATE tools SET name = ?, description = ?, updated_at = ? WHERE id = ?',
      patch.name?.trim() ?? before.name,
      patch.description?.trim() ?? before.description,
      now,
      id,
    );
    if (patch.categoryIds !== undefined) setCategories(ctx, id, patch.categoryIds);
    bumpRev(ctx);
    return getAdminTool(ctx, id);
  });
}

/** « Supprimer » une fiche l'archive : elle disparaît des téléphones mais garde son historique. */
export function archiveTool(ctx: Ctx, actorId: Id, id: Id): void {
  ctx.db.tx(() => {
    const row = getToolRow(ctx, id);
    if (row.archived_at !== null) return;
    const now = ctx.now();
    ctx.db.run('UPDATE tools SET archived_at = ?, holder_id = NULL, holder_since = ?, updated_at = ? WHERE id = ?', now, now, now, id);
    const active = ctx.db.all<{ id: Id }>(`SELECT id FROM transfers WHERE tool_id = ? AND state IN ${ACTIVE_STATES_SQL}`, id);
    for (const transfer of active) {
      ctx.db.run("UPDATE transfers SET state = 'cancelled', handled_by = ?, updated_at = ? WHERE id = ?", actorId, now, transfer.id);
      addEvent(ctx, { toolId: id, type: 'transfer_cancelled', actorId, occurredAt: now, payload: { transferId: transfer.id } });
    }
    addEvent(ctx, { toolId: id, type: 'archived', actorId, occurredAt: now, payload: { fromHolderId: row.holder_id } });
    bumpRev(ctx);
  });
}

export function restoreTool(ctx: Ctx, actorId: Id, id: Id): AdminToolDTO {
  return ctx.db.tx(() => {
    const row = getToolRow(ctx, id);
    if (row.archived_at === null) return getAdminTool(ctx, id);
    // Si le lieu ou le statut a été archivé entre-temps, il faut d'abord corriger la fiche.
    if (!activeLocationExists(ctx, row.location_id)) throw new AppError('in_use', 'location');
    requireStatus(ctx, row.status_id);
    const now = ctx.now();
    ctx.db.run('UPDATE tools SET archived_at = NULL, updated_at = ? WHERE id = ?', now, id);
    addEvent(ctx, { toolId: id, type: 'restored', actorId, occurredAt: now });
    bumpRev(ctx);
    return getAdminTool(ctx, id);
  });
}

/**
 * Enregistre (ou retire) la photo d'une fiche. Renvoie les fichiers que plus aucune fiche
 * n'utilise, pour que l'appelant les efface du disque : des fiches dupliquées partagent la même photo.
 */
export function setToolPhoto(ctx: Ctx, id: Id, files: { photo: string; thumb: string } | null): { tool: AdminToolDTO; orphans: string[] } {
  return ctx.db.tx(() => {
    const before = getToolRow(ctx, id);
    ctx.db.run('UPDATE tools SET photo = ?, thumb = ?, updated_at = ? WHERE id = ?', files?.photo ?? null, files?.thumb ?? null, ctx.now(), id);
    const orphans: string[] = [];
    for (const file of [before.photo, before.thumb]) {
      if (file && !ctx.db.get('SELECT 1 AS x FROM tools WHERE photo = ? OR thumb = ?', file, file)) orphans.push(file);
    }
    bumpRev(ctx);
    return { tool: getAdminTool(ctx, id), orphans };
  });
}
