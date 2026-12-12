import { randomUUID } from 'node:crypto';

import type { Id, Me, Role } from '../../src/shared/types.ts';
import { loadConfig } from '../../src/server/config.ts';
import type { Config } from '../../src/server/config.ts';
import type { Ctx } from '../../src/server/context.ts';
import { openDb } from '../../src/server/db.ts';
import { createLocation } from '../../src/server/services/catalog.ts';
import { ensureStatuses } from '../../src/server/services/seed.ts';
import { createTool } from '../../src/server/services/tools.ts';

export const T0 = Date.UTC(2026, 11, 11, 8, 0, 0);
export const MINUTE = 60_000;

export interface TestCtx extends Ctx {
  advance(ms: number): void;
  setTime(t: number): void;
}

/** Base en mémoire, horloge pilotée à la main, hachage de mot de passe allégé. */
export function makeCtx(overrides: Partial<Config> = {}): TestCtx {
  const config = { ...loadConfig({ PUBLIC_URL: 'https://outils.test', SCRYPT_LOG_N: '10' }), ...overrides };
  let t = T0;
  return {
    db: openDb(':memory:'),
    config,
    now: () => t,
    uuid: () => randomUUID(),
    epoch: 'demarrage-de-test',
    advance: (ms) => {
      t += ms;
    },
    setTime: (value) => {
      t = value;
    },
  };
}

export function addUser(ctx: Ctx, name: string, role: Role = 'tech'): Me {
  const id = ctx.uuid();
  const email = `${name.toLowerCase().replace(/\s+/g, '.')}@example.org`;
  ctx.db.run(
    "INSERT INTO users (id, email, name, password_hash, role, status, locale, created_at, updated_at) VALUES (?, ?, ?, NULL, ?, 'active', 'fr', ?, ?)",
    id,
    email,
    name,
    role,
    ctx.now(),
    ctx.now(),
  );
  return { id, email, name, role, locale: 'fr' };
}

export interface World {
  ctx: TestCtx;
  admin: Me;
  alice: Me;
  bob: Me;
  /** Deux sites, chacun avec un tableau d'outils. */
  siteA: Id;
  boardA: Id;
  siteB: Id;
  boardB: Id;
  /** Une pince rangée au tableau du site A. */
  tool: Id;
  statusId: (name: string) => Id;
}

export function makeWorld(overrides: Partial<Config> = {}): World {
  const ctx = makeCtx(overrides);
  ensureStatuses(ctx);
  const admin = addUser(ctx, 'Ada Admin', 'admin');
  const alice = addUser(ctx, 'Alice');
  const bob = addUser(ctx, 'Bob');
  const siteA = createLocation(ctx, { parentId: null, name: 'Site A' }).id;
  const boardA = createLocation(ctx, { parentId: siteA, name: 'Tableau 1' }).id;
  const siteB = createLocation(ctx, { parentId: null, name: 'Site B' }).id;
  const boardB = createLocation(ctx, { parentId: siteB, name: 'Tableau 1' }).id;
  const tool = createTool(ctx, admin.id, { name: 'Pince', locationId: boardA }).id;
  const statusId = (name: string): Id => {
    const row = ctx.db.get<{ id: Id }>('SELECT id FROM statuses WHERE name = ?', name);
    if (!row) throw new Error(`statut inconnu : ${name}`);
    return row.id;
  };
  return { ctx, admin, alice, bob, siteA, boardA, siteB, boardB, tool, statusId };
}

export function emails(ctx: Ctx): Array<{ recipient: string; kind: string; subject: string; body: string }> {
  return ctx.db.all('SELECT recipient, kind, subject, body FROM emails ORDER BY created_at, recipient');
}
