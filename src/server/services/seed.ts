// Premier démarrage : statuts par défaut, compte admin initial, et (sur demande) données de démo.

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { ALERT_TYPES } from '../../shared/types.ts';
import type { AlertType, Id, Role } from '../../shared/types.ts';
import type { Ctx } from '../context.ts';
import { hashPassword, normalizeEmail } from './auth.ts';
import { createCategory, createLocation, createStatus } from './catalog.ts';
import { bumpRev } from './core.ts';
import { addAlertRecipient } from './mail.ts';
import { createTool } from './tools.ts';

interface SeedNode {
  name: string;
  children?: SeedNode[];
}

interface SeedTool {
  name: string;
  description?: string;
  categories?: string[];
}

export interface SeedData {
  locations: SeedNode[];
  categories: SeedNode[];
  /** Contenu d'un tableau d'outils, répété à chaque emplacement de `kitLocations`. */
  kit: SeedTool[];
  kitLocations: string[];
  /** Outils uniques (mutualisés), chacun à son emplacement. */
  tools: Array<SeedTool & { location: string }>;
  users: Array<{ name: string; email: string; role: Role }>;
  alertRecipients: Array<{ alertType: AlertType; site: string | null; email: string }>;
}

const DEFAULT_STATUSES = [
  { name: 'Bon état', color: 'green', emailAlert: false },
  { name: 'Révision non urgente', color: 'yellow', emailAlert: false },
  { name: 'En révision', color: 'orange', emailAlert: true },
  { name: 'Hors service', color: 'red', emailAlert: true },
];

export function ensureStatuses(ctx: Ctx): void {
  if (ctx.db.get('SELECT 1 AS x FROM statuses')) return;
  // Le premier statut créé devient le statut par défaut.
  for (const status of DEFAULT_STATUSES) createStatus(ctx, status);
}

async function insertUser(ctx: Ctx, input: { name: string; email: string; role: Role; password: string }): Promise<Id | null> {
  const email = normalizeEmail(input.email);
  if (ctx.db.get('SELECT 1 AS x FROM users WHERE email = ?', email)) return null;
  const hash = await hashPassword(input.password, ctx.config.scryptLogN);
  const id = ctx.uuid();
  const now = ctx.now();
  ctx.db.run(
    "INSERT INTO users (id, email, name, password_hash, role, status, locale, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'active', 'fr', ?, ?)",
    id,
    email,
    input.name,
    hash,
    input.role,
    now,
    now,
  );
  bumpRev(ctx);
  return id;
}

export function loadSeedFile(ctx: Ctx): SeedData {
  const root = path.resolve(import.meta.dirname, '../../../seed');
  const candidates = [ctx.config.seedFile, path.join(root, 'local.json'), path.join(root, 'demo.json')];
  const file = candidates.find((f): f is string => typeof f === 'string' && existsSync(f));
  if (!file) throw new Error('Aucun fichier de données de démo trouvé');
  return JSON.parse(readFileSync(file, 'utf8')) as SeedData;
}

function seedTree(
  nodes: SeedNode[],
  create: (parentId: Id | null, name: string) => Id,
  parentId: Id | null = null,
  prefix = '',
  byPath: Map<string, Id> = new Map(),
): Map<string, Id> {
  for (const node of nodes) {
    const id = create(parentId, node.name);
    const full = prefix ? `${prefix}/${node.name}` : node.name;
    byPath.set(full, id);
    // Les catégories sont aussi retrouvées par leur seul nom, plus pratique dans le fichier de démo.
    if (!byPath.has(node.name)) byPath.set(node.name, id);
    seedTree(node.children ?? [], create, id, full, byPath);
  }
  return byPath;
}

export function seedDemo(ctx: Ctx, data: SeedData, actorId: Id): void {
  ctx.db.tx(() => {
    const locations = seedTree(data.locations, (parentId, name) => createLocation(ctx, { parentId, name }).id);
    const categories = seedTree(data.categories, (parentId, name) => createCategory(ctx, { parentId, name }).id);

    const need = (map: Map<string, Id>, key: string, what: string): Id => {
      const id = map.get(key);
      if (!id) throw new Error(`Données de démo : ${what} inconnu « ${key} »`);
      return id;
    };
    const add = (tool: SeedTool, location: string): void => {
      createTool(ctx, actorId, {
        name: tool.name,
        description: tool.description ?? '',
        locationId: need(locations, location, 'lieu'),
        categoryIds: (tool.categories ?? []).map((c) => need(categories, c, 'catégorie')),
      });
    };

    for (const location of data.kitLocations) for (const tool of data.kit) add(tool, location);
    for (const tool of data.tools) add(tool, tool.location);

    for (const r of data.alertRecipients) {
      if (!ALERT_TYPES.includes(r.alertType)) throw new Error(`Données de démo : type d'alerte inconnu « ${r.alertType} »`);
      addAlertRecipient(ctx, { alertType: r.alertType, siteId: r.site === null ? null : need(locations, r.site, 'site'), email: r.email });
    }
  });
}

/** À lancer à chaque démarrage : ne fait quelque chose que sur une base vide. */
export async function bootstrap(ctx: Ctx): Promise<void> {
  ensureStatuses(ctx);

  const admin = ctx.config.bootstrapAdmin;
  let adminId: Id | null = null;
  // Tant qu'aucun compte admin n'existe, ADMIN_EMAIL / ADMIN_PASSWORD en créent un. La condition porte
  // sur l'absence d'admin, pas sur une base vide : une demande de compte arrivée avant que ces variables
  // soient réglées ne doit pas bloquer l'installation.
  if (admin && !ctx.db.get("SELECT 1 AS x FROM users WHERE role = 'admin'")) {
    adminId = await insertUser(ctx, { ...admin, role: 'admin' });
    if (!adminId) {
      // L'adresse est déjà celle d'un compte (une demande en attente, par exemple) : il devient l'admin.
      const hash = await hashPassword(admin.password, ctx.config.scryptLogN);
      ctx.db.run(
        "UPDATE users SET role = 'admin', status = 'active', password_hash = ?, updated_at = ? WHERE email = ?",
        hash,
        ctx.now(),
        admin.email,
      );
      adminId = ctx.db.get<{ id: Id }>('SELECT id FROM users WHERE email = ?', admin.email)?.id ?? null;
      bumpRev(ctx);
    }
    console.log(`Compte admin initial créé : ${admin.email}`);
  }
  if (!ctx.db.get("SELECT 1 AS x FROM users WHERE role = 'admin' AND status = 'active'")) {
    console.warn('Aucun compte admin actif : définir ADMIN_EMAIL et ADMIN_PASSWORD, puis redémarrer.');
  }

  if (!ctx.config.seedDemo || ctx.db.get('SELECT 1 AS x FROM tools') || ctx.db.get('SELECT 1 AS x FROM locations')) return;
  adminId ??= ctx.db.get<{ id: Id }>("SELECT id FROM users WHERE role = 'admin' AND status = 'active' LIMIT 1")?.id ?? null;
  if (!adminId) {
    console.warn('SEED_DEMO ignoré : aucun compte admin (définir ADMIN_EMAIL et ADMIN_PASSWORD).');
    return;
  }

  const data = loadSeedFile(ctx);
  seedDemo(ctx, data, adminId);
  // Les comptes de démo ne sont créés que si un mot de passe est fourni explicitement.
  if (ctx.config.demoPassword) {
    for (const user of data.users) await insertUser(ctx, { ...user, password: ctx.config.demoPassword });
  }
  console.log('Données de démo chargées.');
}
