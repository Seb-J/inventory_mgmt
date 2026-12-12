// Gestion des utilisateurs par les admins, et réglages personnels.

import type { AdminUser, Id, Locale, Me, Role, UserStatus } from '../../shared/types.ts';
import { AppError } from '../context.ts';
import type { Ctx } from '../context.ts';
import { createAuthToken, destroyUserSessions, normalizeEmail, toMe } from './auth.ts';
import type { UserRow } from './auth.ts';
import { bumpRev } from './core.ts';
import { queueEmail } from './mail.ts';

function toAdminUser(row: UserRow): AdminUser {
  return { ...toMe(row), status: row.status, hasPassword: row.password_hash !== null, createdAt: row.created_at };
}

function getUser(ctx: Ctx, id: Id): UserRow {
  const row = ctx.db.get<UserRow>('SELECT * FROM users WHERE id = ?', id);
  if (!row) throw new AppError('not_found');
  return row;
}

export function listUsers(ctx: Ctx): AdminUser[] {
  return ctx.db.all<UserRow>('SELECT * FROM users ORDER BY name COLLATE NOCASE').map(toAdminUser);
}

function sendPasswordLink(ctx: Ctx, user: UserRow): void {
  const token = createAuthToken(ctx, user.id, 'invite');
  queueEmail(ctx, 'invite', user.locale, user.email, {
    name: user.name,
    link: `${ctx.config.publicUrl}/reset/${token}?invite=1`,
  });
}

/** Un admin crée le compte ; la personne reçoit un lien pour choisir son mot de passe. */
export function createUser(ctx: Ctx, input: { name: string; email: string; role: Role; locale: Locale }): AdminUser {
  const email = normalizeEmail(input.email);
  return ctx.db.tx(() => {
    if (ctx.db.get('SELECT 1 AS x FROM users WHERE email = ?', email)) throw new AppError('email_taken');
    const now = ctx.now();
    const id = ctx.uuid();
    ctx.db.run(
      "INSERT INTO users (id, email, name, password_hash, role, status, locale, created_at, updated_at) VALUES (?, ?, ?, NULL, ?, 'active', ?, ?, ?)",
      id,
      email,
      input.name.trim(),
      input.role,
      input.locale,
      now,
      now,
    );
    const row = getUser(ctx, id);
    sendPasswordLink(ctx, row);
    bumpRev(ctx);
    return toAdminUser(row);
  });
}

export function resendInvite(ctx: Ctx, id: Id): void {
  ctx.db.tx(() => {
    const row = getUser(ctx, id);
    if (row.status === 'disabled') throw new AppError('account_disabled');
    // Une demande pas encore validée ne reçoit pas de lien : c'est la validation qui l'envoie.
    if (row.status === 'pending') throw new AppError('account_pending');
    sendPasswordLink(ctx, row);
  });
}

export function updateUser(
  ctx: Ctx,
  actorId: Id,
  id: Id,
  patch: { name?: string; role?: Role; status?: UserStatus; locale?: Locale },
): AdminUser {
  return ctx.db.tx(() => {
    const before = getUser(ctx, id);
    const next = {
      name: patch.name?.trim() ?? before.name,
      role: patch.role ?? before.role,
      status: patch.status ?? before.status,
      locale: patch.locale ?? before.locale,
    };
    // Un compte ne redevient pas « en attente » : il est actif ou désactivé.
    if (next.status === 'pending' && before.status !== 'pending') throw new AppError('invalid');

    const losesAdmin = before.role === 'admin' && before.status === 'active' && (next.role !== 'admin' || next.status !== 'active');
    if (losesAdmin) {
      // Personne ne se retire lui-même ses droits par mégarde, et il reste toujours un admin.
      if (id === actorId) throw new AppError('last_admin');
      const others = ctx.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND status = 'active' AND id <> ?", id);
      if ((others?.n ?? 0) === 0) throw new AppError('last_admin');
    }

    ctx.db.run(
      'UPDATE users SET name = ?, role = ?, status = ?, locale = ?, updated_at = ? WHERE id = ?',
      next.name,
      next.role,
      next.status,
      next.locale,
      ctx.now(),
      id,
    );

    if (next.status !== 'active' && before.status === 'active') destroyUserSessions(ctx, id);
    const after = getUser(ctx, id);
    // Demande validée : la personne reçoit, à l'adresse qu'elle a donnée, le lien pour choisir son mot de passe.
    if (next.status === 'active' && before.status === 'pending') sendPasswordLink(ctx, after);
    bumpRev(ctx);
    return toAdminUser(after);
  });
}

export function updateMe(ctx: Ctx, userId: Id, patch: { name?: string; locale?: Locale }): Me {
  return ctx.db.tx(() => {
    const before = getUser(ctx, userId);
    const name = patch.name?.trim() || before.name;
    ctx.db.run('UPDATE users SET name = ?, locale = ?, updated_at = ? WHERE id = ?', name, patch.locale ?? before.locale, ctx.now(), userId);
    if (name !== before.name) bumpRev(ctx);
    return toMe(getUser(ctx, userId));
  });
}
