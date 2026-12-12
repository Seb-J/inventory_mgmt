// Comptes et sessions : mot de passe (scrypt), session longue en cookie, création de compte
// soumise à validation, mot de passe oublié par lien mail.

import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

import type { Id, Locale, Me, Role, UserStatus } from '../../shared/types.ts';
import { AppError, DAY, HOUR } from '../context.ts';
import type { Ctx } from '../context.ts';
import { queueEmail } from './mail.ts';

export interface UserRow {
  id: Id;
  email: string;
  name: string;
  password_hash: string | null;
  role: Role;
  status: UserStatus;
  locale: Locale;
  created_at: number;
  updated_at: number;
}

export function toMe(row: UserRow): Me {
  return { id: row.id, email: row.email, name: row.name, role: row.role, locale: row.locale };
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

// --- Mots de passe ---

const SCRYPT_R = 8;
const SCRYPT_P = 3;
const KEY_LENGTH = 32;

function scryptAsync(password: string, salt: Buffer, logN: number): Promise<Buffer> {
  const N = 2 ** logN;
  return new Promise((resolve, reject) => {
    scrypt(password.normalize('NFKC'), salt, KEY_LENGTH, { N, r: SCRYPT_R, p: SCRYPT_P, maxmem: 256 * N * SCRYPT_R }, (error, key) =>
      error ? reject(error) : resolve(key),
    );
  });
}

export async function hashPassword(password: string, logN: number): Promise<string> {
  const salt = randomBytes(16);
  const key = await scryptAsync(password, salt, logN);
  return `scrypt$${logN}$${salt.toString('base64')}$${key.toString('base64')}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, logN, salt, key] = stored.split('$');
  if (scheme !== 'scrypt' || !logN || !salt || !key) return false;
  const n = Number(logN);
  if (!Number.isInteger(n) || n < 10 || n > 20) return false;
  const expected = Buffer.from(key, 'base64');
  const actual = await scryptAsync(password, Buffer.from(salt, 'base64'), n);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

// --- Jetons : seul leur hachage est stocké ---

function newToken(): string {
  return randomBytes(32).toString('base64url');
}

function tokenId(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

// --- Sessions ---

export function createSession(ctx: Ctx, userId: Id): string {
  const token = newToken();
  const now = ctx.now();
  ctx.db.run(
    'INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at) VALUES (?, ?, ?, ?, ?)',
    tokenId(token),
    userId,
    now,
    now,
    now + ctx.config.sessionDays * DAY,
  );
  return token;
}

/**
 * Retrouve l'utilisateur d'une session. La session se prolonge d'elle-même à l'usage :
 * tant que le téléphone sert, personne n'a à se reconnecter.
 */
export function sessionUser(ctx: Ctx, token: string | undefined): { user: Me; refreshed: boolean } | null {
  if (!token || token.length > 200) return null;
  const id = tokenId(token);
  const row = ctx.db.get<UserRow & { expires_at: number; last_seen_at: number }>(
    `SELECT u.*, s.expires_at, s.last_seen_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ?`,
    id,
  );
  const now = ctx.now();
  if (!row || row.expires_at <= now || row.status !== 'active') return null;
  let refreshed = false;
  if (now - row.last_seen_at > HOUR) {
    ctx.db.run('UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE id = ?', now, now + ctx.config.sessionDays * DAY, id);
    refreshed = true;
  }
  return { user: toMe(row), refreshed };
}

export function destroySession(ctx: Ctx, token: string | undefined): void {
  if (token) ctx.db.run('DELETE FROM sessions WHERE id = ?', tokenId(token));
}

export function destroyUserSessions(ctx: Ctx, userId: Id): void {
  ctx.db.run('DELETE FROM sessions WHERE user_id = ?', userId);
}

// --- Connexion ---

// Haché factice : une adresse inconnue coûte le même temps de calcul qu'une adresse connue.
let dummyHash: Promise<string> | null = null;

export async function login(ctx: Ctx, emailInput: string, password: string): Promise<{ token: string; user: Me }> {
  const email = normalizeEmail(emailInput);
  const row = ctx.db.get<UserRow>('SELECT * FROM users WHERE email = ?', email);
  if (!row?.password_hash) {
    dummyHash ??= hashPassword('mot-de-passe-factice', ctx.config.scryptLogN);
    await verifyPassword(password, await dummyHash);
    throw new AppError('invalid_credentials');
  }
  if (!(await verifyPassword(password, row.password_hash))) throw new AppError('invalid_credentials');
  // L'état du compte n'est révélé qu'à quelqu'un qui connaît le mot de passe.
  if (row.status === 'pending') throw new AppError('account_pending');
  if (row.status !== 'active') throw new AppError('account_disabled');
  return { token: createSession(ctx, row.id), user: toMe(row) };
}

// --- Création de compte par la personne elle-même (validée ensuite par un admin) ---

const MAX_PENDING = 100;

/**
 * Demande de compte. Aucun mot de passe à ce stade : une fois la demande validée par un admin, la
 * personne reçoit à cette adresse un lien pour le choisir. Seul le vrai titulaire de l'adresse
 * peut donc activer le compte ; personne ne peut en ouvrir un au nom d'un collègue.
 */
export function register(ctx: Ctx, input: { name: string; email: string; locale: Locale }): void {
  if (ctx.config.registration === 'closed') throw new AppError('registration_closed');
  const email = normalizeEmail(input.email);

  ctx.db.tx(() => {
    // Le plafond est vérifié d'abord, pour que la réponse soit la même que l'adresse soit connue ou non.
    const pending = ctx.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM users WHERE status = 'pending'");
    if ((pending?.n ?? 0) >= MAX_PENDING) throw new AppError('too_many_requests');
    // Adresse déjà connue : on répond pareil, sans rien changer, pour ne pas révéler qui a un compte.
    if (ctx.db.get('SELECT 1 AS x FROM users WHERE email = ?', email)) return;

    const now = ctx.now();
    ctx.db.run(
      "INSERT INTO users (id, email, name, password_hash, role, status, locale, created_at, updated_at) VALUES (?, ?, ?, NULL, 'tech', 'pending', ?, ?, ?)",
      ctx.uuid(),
      email,
      input.name.trim(),
      input.locale,
      now,
      now,
    );
    const admins = ctx.db.all<UserRow>("SELECT * FROM users WHERE role = 'admin' AND status = 'active'");
    for (const admin of admins) {
      queueEmail(ctx, 'account_pending', admin.locale, admin.email, {
        name: input.name.trim(),
        email,
        link: `${ctx.config.publicUrl}/admin/users`,
      });
    }
  });
}

// --- Liens de choix de mot de passe (invitation, oubli) ---

export function createAuthToken(ctx: Ctx, userId: Id, kind: 'reset' | 'invite'): string {
  const token = newToken();
  const now = ctx.now();
  // Un seul lien valable à la fois par personne et par usage.
  ctx.db.run('DELETE FROM auth_tokens WHERE user_id = ? AND kind = ?', userId, kind);
  ctx.db.run(
    'INSERT INTO auth_tokens (id, user_id, kind, created_at, expires_at) VALUES (?, ?, ?, ?, ?)',
    tokenId(token),
    userId,
    kind,
    now,
    now + (kind === 'invite' ? 7 * DAY : HOUR),
  );
  return token;
}

/** Délai pendant lequel une nouvelle demande ne remplace pas le lien déjà envoyé. */
const RESET_COOLDOWN = 5 * 60 * 1000;

export function requestPasswordReset(ctx: Ctx, emailInput: string): void {
  const row = ctx.db.get<UserRow>('SELECT * FROM users WHERE email = ?', normalizeEmail(emailInput));
  // Silencieux pour une adresse inconnue ou un compte inactif : la réponse est toujours la même.
  if (!row || row.status !== 'active') return;
  ctx.db.tx(() => {
    // Un lien vient d'être envoyé : on le laisse valable. Sinon, n'importe qui pourrait, en répétant la
    // demande, annuler le lien de quelqu'un d'autre et noyer sa boîte mail.
    const recent = ctx.db.get(
      "SELECT 1 AS x FROM auth_tokens WHERE user_id = ? AND kind = 'reset' AND used_at IS NULL AND created_at > ?",
      row.id,
      ctx.now() - RESET_COOLDOWN,
    );
    if (recent) return;
    const token = createAuthToken(ctx, row.id, 'reset');
    queueEmail(ctx, 'reset', row.locale, row.email, { name: row.name, link: `${ctx.config.publicUrl}/reset/${token}` });
  });
}

export async function resetPassword(ctx: Ctx, token: string, password: string): Promise<void> {
  const id = tokenId(token);
  const find = (): { user_id: Id; status: UserStatus } | undefined =>
    ctx.db.get<{ user_id: Id; status: UserStatus }>(
      `SELECT t.user_id, u.status FROM auth_tokens t JOIN users u ON u.id = t.user_id
       WHERE t.id = ? AND t.used_at IS NULL AND t.expires_at > ?`,
      id,
      ctx.now(),
    );
  const before = find();
  if (!before || before.status === 'disabled') throw new AppError('invalid_token');
  const hash = await hashPassword(password, ctx.config.scryptLogN);

  ctx.db.tx(() => {
    // Revérifié dans la transaction : le lien ne sert qu'une fois, même en cas de double envoi.
    const row = find();
    if (!row || row.status === 'disabled') throw new AppError('invalid_token');
    const now = ctx.now();
    ctx.db.run('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?', hash, now, row.user_id);
    ctx.db.run('UPDATE auth_tokens SET used_at = ? WHERE id = ?', now, id);
    ctx.db.run('DELETE FROM auth_tokens WHERE user_id = ? AND used_at IS NULL', row.user_id);
    // Changer de mot de passe déconnecte tous les appareils.
    destroyUserSessions(ctx, row.user_id);
  });
}

// --- Ménage périodique ---

export function pruneExpired(ctx: Ctx): void {
  const now = ctx.now();
  ctx.db.run('DELETE FROM sessions WHERE expires_at <= ?', now);
  ctx.db.run('DELETE FROM auth_tokens WHERE expires_at <= ?', now - 7 * DAY);
  ctx.db.run('DELETE FROM processed_actions WHERE created_at <= ?', now - 90 * DAY);
  ctx.db.run('DELETE FROM emails WHERE sent_at IS NOT NULL AND sent_at <= ?', now - 90 * DAY);
}
