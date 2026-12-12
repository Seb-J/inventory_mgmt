// Référentiels gérés par les admins : lieux (hiérarchie), catégories (hiérarchie), statuts.

import { buildTree, rootOf, wouldCycle } from '../../shared/tree.ts';
import type { CategoryDTO, Id, LocationDTO, StatusDTO } from '../../shared/types.ts';
import { AppError } from '../context.ts';
import type { Ctx } from '../context.ts';
import { ACTIVE_STATES_SQL, bumpRev, listLocations, listStatuses, newCode } from './core.ts';

// --- Lieux ---

function nextSortOrder(ctx: Ctx, table: 'locations' | 'categories', parentId: Id | null): number {
  const row = ctx.db.get<{ n: number | null }>(`SELECT MAX(sort_order) AS n FROM ${table} WHERE parent_id IS ?`, parentId);
  return (row?.n ?? -1) + 1;
}

function requireLocation(ctx: Ctx, id: Id): LocationDTO {
  const found = listLocations(ctx).find((l) => l.id === id);
  if (!found) throw new AppError('not_found');
  return found;
}

export function createLocation(ctx: Ctx, input: { parentId: Id | null; name: string }): LocationDTO {
  return ctx.db.tx(() => {
    if (input.parentId !== null) requireLocation(ctx, input.parentId);
    const id = ctx.uuid();
    ctx.db.run(
      'INSERT INTO locations (id, parent_id, name, code, sort_order) VALUES (?, ?, ?, ?, ?)',
      id,
      input.parentId,
      input.name.trim(),
      newCode(ctx),
      nextSortOrder(ctx, 'locations', input.parentId),
    );
    bumpRev(ctx);
    return requireLocation(ctx, id);
  });
}

export function updateLocation(
  ctx: Ctx,
  id: Id,
  patch: { name?: string; parentId?: Id | null; sortOrder?: number },
): LocationDTO {
  return ctx.db.tx(() => {
    const all = listLocations(ctx);
    const before = all.find((l) => l.id === id);
    if (!before) throw new AppError('not_found');
    const parentId = patch.parentId === undefined ? before.parentId : patch.parentId;
    if (parentId !== before.parentId) {
      if (parentId !== null && !all.some((l) => l.id === parentId)) throw new AppError('not_found');
      const tree = buildTree(all);
      if (wouldCycle(tree, id, parentId)) throw new AppError('cycle');
      if (before.parentId === null && parentId !== null) {
        // Ce lieu était un site et devient une partie d'un autre : les alertes se règlent par site,
        // donc ses destinataires suivent vers le site qui l'accueille au lieu de ne plus rien recevoir.
        moveAlertRecipients(ctx, id, rootOf(tree, parentId)?.id ?? parentId);
      }
    }
    ctx.db.run(
      'UPDATE locations SET name = ?, parent_id = ?, sort_order = ? WHERE id = ?',
      patch.name?.trim() ?? before.name,
      parentId,
      patch.sortOrder ?? before.sortOrder,
      id,
    );
    bumpRev(ctx);
    return requireLocation(ctx, id);
  });
}

function moveAlertRecipients(ctx: Ctx, fromSiteId: Id, toSiteId: Id): void {
  const rows = ctx.db.all<{ id: Id; alert_type: string; email: string }>(
    'SELECT id, alert_type, email FROM alert_recipients WHERE site_id = ?',
    fromSiteId,
  );
  for (const row of rows) {
    const already = ctx.db.get(
      'SELECT 1 AS x FROM alert_recipients WHERE alert_type = ? AND email = ? AND (site_id = ? OR site_id IS NULL)',
      row.alert_type,
      row.email,
      toSiteId,
    );
    if (already) ctx.db.run('DELETE FROM alert_recipients WHERE id = ?', row.id);
    else ctx.db.run('UPDATE alert_recipients SET site_id = ? WHERE id = ?', toSiteId, row.id);
  }
}

/** Un lieu n'est jamais supprimé (l'historique y fait référence) : il est archivé une fois vide. */
export function archiveLocation(ctx: Ctx, id: Id): void {
  ctx.db.tx(() => {
    requireLocation(ctx, id);
    if (ctx.db.get('SELECT 1 AS x FROM locations WHERE parent_id = ? AND archived_at IS NULL', id)) throw new AppError('has_children');
    const used =
      ctx.db.get('SELECT 1 AS x FROM tools WHERE location_id = ? AND archived_at IS NULL', id) ??
      ctx.db.get(`SELECT 1 AS x FROM transfers WHERE to_location_id = ? AND state IN ${ACTIVE_STATES_SQL}`, id);
    if (used) throw new AppError('in_use');
    ctx.db.run('UPDATE locations SET archived_at = ? WHERE id = ?', ctx.now(), id);
    ctx.db.run('DELETE FROM alert_recipients WHERE site_id = ?', id);
    bumpRev(ctx);
  });
}

// --- Catégories ---

interface CategoryRow {
  id: Id;
  parent_id: Id | null;
  name: string;
  sort_order: number;
}

export function listCategories(ctx: Ctx): CategoryDTO[] {
  return ctx.db
    .all<CategoryRow>('SELECT id, parent_id, name, sort_order FROM categories ORDER BY sort_order, name')
    .map((r) => ({ id: r.id, parentId: r.parent_id, name: r.name, sortOrder: r.sort_order }));
}

function requireCategory(ctx: Ctx, id: Id): CategoryDTO {
  const found = listCategories(ctx).find((c) => c.id === id);
  if (!found) throw new AppError('not_found');
  return found;
}

export function createCategory(ctx: Ctx, input: { parentId: Id | null; name: string }): CategoryDTO {
  return ctx.db.tx(() => {
    if (input.parentId !== null) requireCategory(ctx, input.parentId);
    const id = ctx.uuid();
    ctx.db.run(
      'INSERT INTO categories (id, parent_id, name, sort_order) VALUES (?, ?, ?, ?)',
      id,
      input.parentId,
      input.name.trim(),
      nextSortOrder(ctx, 'categories', input.parentId),
    );
    bumpRev(ctx);
    return requireCategory(ctx, id);
  });
}

export function updateCategory(
  ctx: Ctx,
  id: Id,
  patch: { name?: string; parentId?: Id | null; sortOrder?: number },
): CategoryDTO {
  return ctx.db.tx(() => {
    const all = listCategories(ctx);
    const before = all.find((c) => c.id === id);
    if (!before) throw new AppError('not_found');
    const parentId = patch.parentId === undefined ? before.parentId : patch.parentId;
    if (parentId !== before.parentId) {
      if (parentId !== null && !all.some((c) => c.id === parentId)) throw new AppError('not_found');
      if (wouldCycle(buildTree(all), id, parentId)) throw new AppError('cycle');
    }
    ctx.db.run(
      'UPDATE categories SET name = ?, parent_id = ?, sort_order = ? WHERE id = ?',
      patch.name?.trim() ?? before.name,
      parentId,
      patch.sortOrder ?? before.sortOrder,
      id,
    );
    bumpRev(ctx);
    return requireCategory(ctx, id);
  });
}

/** Supprimer une catégorie la retire simplement des outils qui la portaient. */
export function deleteCategory(ctx: Ctx, id: Id): void {
  ctx.db.tx(() => {
    requireCategory(ctx, id);
    if (ctx.db.get('SELECT 1 AS x FROM categories WHERE parent_id = ?', id)) throw new AppError('has_children');
    ctx.db.run('DELETE FROM categories WHERE id = ?', id);
    bumpRev(ctx);
  });
}

// --- Statuts ---

function requireStatus(ctx: Ctx, id: Id): StatusDTO {
  const found = listStatuses(ctx).find((s) => s.id === id);
  if (!found) throw new AppError('not_found');
  return found;
}

export function createStatus(ctx: Ctx, input: { name: string; color: string; emailAlert: boolean }): StatusDTO {
  return ctx.db.tx(() => {
    const id = ctx.uuid();
    const order = ctx.db.get<{ n: number | null }>('SELECT MAX(sort_order) AS n FROM statuses');
    const first = listStatuses(ctx).length === 0;
    ctx.db.run(
      'INSERT INTO statuses (id, name, color, email_alert, is_default, sort_order) VALUES (?, ?, ?, ?, ?, ?)',
      id,
      input.name.trim(),
      input.color,
      input.emailAlert ? 1 : 0,
      first ? 1 : 0,
      (order?.n ?? -1) + 1,
    );
    bumpRev(ctx);
    return requireStatus(ctx, id);
  });
}

export function updateStatus(
  ctx: Ctx,
  id: Id,
  patch: { name?: string; color?: string; emailAlert?: boolean; isDefault?: boolean; sortOrder?: number },
): StatusDTO {
  return ctx.db.tx(() => {
    const before = requireStatus(ctx, id);
    // Il faut toujours un statut par défaut : on ne le retire qu'en en désignant un autre.
    if (patch.isDefault === false && before.isDefault) throw new AppError('is_default');
    if (patch.isDefault === true && !before.isDefault) ctx.db.run('UPDATE statuses SET is_default = 0');
    ctx.db.run(
      'UPDATE statuses SET name = ?, color = ?, email_alert = ?, is_default = ?, sort_order = ? WHERE id = ?',
      patch.name?.trim() ?? before.name,
      patch.color ?? before.color,
      (patch.emailAlert ?? before.emailAlert) ? 1 : 0,
      (patch.isDefault ?? before.isDefault) ? 1 : 0,
      patch.sortOrder ?? before.sortOrder,
      id,
    );
    bumpRev(ctx);
    return requireStatus(ctx, id);
  });
}

export function archiveStatus(ctx: Ctx, id: Id): void {
  ctx.db.tx(() => {
    const status = requireStatus(ctx, id);
    if (status.isDefault) throw new AppError('is_default');
    if (ctx.db.get('SELECT 1 AS x FROM tools WHERE status_id = ? AND archived_at IS NULL', id)) throw new AppError('in_use');
    ctx.db.run('UPDATE statuses SET archived_at = ? WHERE id = ?', ctx.now(), id);
    bumpRev(ctx);
  });
}

export function defaultStatusId(ctx: Ctx): Id {
  const row = ctx.db.get<{ id: Id }>('SELECT id FROM statuses WHERE archived_at IS NULL ORDER BY is_default DESC, sort_order LIMIT 1');
  if (!row) throw new AppError('invalid', 'aucun statut défini');
  return row.id;
}
