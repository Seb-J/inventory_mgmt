// Couche HTTP : routes, session par cookie, contrôles d'accès. Toute la logique métier est dans
// les services ; ici on valide l'entrée, on appelle le service, on renvoie du JSON.

import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { getConnInfo } from '@hono/node-server/conninfo';
import { Hono } from 'hono';
import type { Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { createMiddleware } from 'hono/factory';
import { secureHeaders } from 'hono/secure-headers';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { z } from 'zod';

import { LIMITS } from '../../shared/types.ts';
import type { Me, PublicConfig } from '../../shared/types.ts';
import { AppError, HOUR } from '../context.ts';
import type { Ctx } from '../context.ts';
import { isMediaName, loadStaticSite, mediaType, sniffImage } from '../files.ts';
import type { StaticFile } from '../files.ts';
import { addressKey, RateLimiter } from '../ratelimit.ts';
import { applyActions } from '../services/actions.ts';
import { destroySession, login, register, requestPasswordReset, resetPassword, sessionUser } from '../services/auth.ts';
import {
  archiveLocation,
  archiveStatus,
  createCategory,
  createLocation,
  createStatus,
  deleteCategory,
  updateCategory,
  updateLocation,
  updateStatus,
} from '../services/catalog.ts';
import { addAlertRecipient, listAlertRecipients, listEmails, removeAlertRecipient } from '../services/mail.ts';
import type { MailTransport } from '../services/mail.ts';
import { getSync, getTimeline } from '../services/snapshot.ts';
import {
  archiveTool,
  createTool,
  duplicateTool,
  getToolRow,
  listAdminTools,
  restoreTool,
  setToolPhoto,
  updateTool,
} from '../services/tools.ts';
import { applyTransferOp, listTransfers } from '../services/transfers.ts';
import { createUser, listUsers, resendInvite, updateMe, updateUser } from '../services/users.ts';
import { parse, schemas } from './schemas.ts';

type Env = { Variables: { user: Me } };

const MINUTE = 60_000;

export function createApp(deps: { ctx: Ctx; mail: MailTransport }): Hono<Env> {
  const { ctx, mail } = deps;
  const { config } = ctx;
  const app = new Hono<Env>();

  const site = loadStaticSite(config.webDir);
  const mediaDir = path.join(config.dataDir, 'media');
  mkdirSync(mediaDir, { recursive: true });

  // Le préfixe __Host- interdit au navigateur d'accepter ce cookie hors HTTPS ou pour un autre domaine.
  const cookieName = config.cookieSecure ? '__Host-sid' : 'sid';
  const allowedOrigins = new Set([config.publicUrl, ...config.extraOrigins]);

  const limits = {
    loginIp: new RateLimiter(30, 15 * MINUTE),
    loginEmail: new RateLimiter(10, 15 * MINUTE),
    // Plafond par compte, quelle que soit l'adresse d'origine : il borne les essais de quelqu'un qui
    // change d'adresse à chaque fois. Seuls les échecs comptent, et il est assez haut pour qu'on ne
    // puisse pas, à peu de frais, empêcher une personne de se connecter.
    loginAccount: new RateLimiter(100, HOUR),
    // Une équipe entière peut faire ses demandes depuis le même Wi-Fi (une seule adresse vue du
    // serveur) : la limite par adresse reste donc au-dessus de la taille d'une équipe. L'abus est
    // borné par le plafond toutes origines confondues (chaque demande envoie un mail à chaque admin)
    // et par le nombre maximal de demandes en attente.
    registerIp: new RateLimiter(40, HOUR),
    registerAll: new RateLimiter(60, HOUR),
    forgotIp: new RateLimiter(40, HOUR),
    forgotEmail: new RateLimiter(3, HOUR),
    resetIp: new RateLimiter(20, HOUR),
  };

  let proxyWarned = false;

  function clientIp(c: Context): string {
    // Seul un en-tête posé par le proxy de confiance est cru (voir Config.trustProxy) : le début de
    // X-Forwarded-For, lui, est écrit par le visiteur.
    const fromProxy =
      config.trustProxy === 'cloudflare'
        ? c.req.header('cf-connecting-ip')
        : config.trustProxy === 'forwarded'
          ? c.req.header('x-forwarded-for')?.split(',').at(-1)
          : undefined;
    if (fromProxy?.trim()) return addressKey(fromProxy);
    if (config.trustProxy === 'none' && !proxyWarned && (c.req.header('x-forwarded-for') || c.req.header('cf-connecting-ip'))) {
      proxyWarned = true;
      console.warn(
        'Un proxy semble placé devant le serveur, mais TRUST_PROXY n’est pas réglé : tous les visiteurs partagent ' +
          'les mêmes limites d’essais de connexion. Régler TRUST_PROXY=cloudflare ou TRUST_PROXY=forwarded.',
      );
    }
    try {
      return addressKey(getConnInfo(c).remote.address ?? 'unknown');
    } catch {
      return 'unknown';
    }
  }

  /** Compte la requête, et la refuse au-delà de la limite. */
  function throttle(limiter: RateLimiter, key: string): void {
    if (config.rateLimit && !limiter.hit(key)) throw new AppError('too_many_requests');
  }

  /**
   * Refuse si trop d'ÉCHECS ont déjà été comptés pour cette clé (voir `failed`). Les réussites ne
   * comptent pas : toute une équipe peut se connecter ou choisir son mot de passe depuis le même
   * Wi-Fi, vu du serveur comme une seule adresse, sans que les derniers soient bloqués.
   */
  function guard(limiter: RateLimiter, key: string): void {
    if (config.rateLimit && !limiter.allowed(key)) throw new AppError('too_many_requests');
  }

  function failed(limiter: RateLimiter, key: string): void {
    if (config.rateLimit) limiter.hit(key);
  }

  async function body<S extends z.ZodTypeAny>(c: Context, schema: S): Promise<z.infer<S>> {
    let data: unknown;
    try {
      data = await c.req.json();
    } catch {
      throw new AppError('invalid', 'json');
    }
    return parse(schema, data);
  }

  function setSession(c: Context, token: string): void {
    setCookie(c, cookieName, token, {
      httpOnly: true,
      secure: config.cookieSecure,
      sameSite: 'Lax',
      path: '/',
      // Les navigateurs plafonnent la durée d'un cookie à 400 jours ; il est reposé à chaque prolongation.
      maxAge: Math.min(config.sessionDays, 400) * 24 * 60 * 60,
    });
  }

  function currentSession(c: Context): { user: Me } | null {
    const token = getCookie(c, cookieName);
    const session = sessionUser(ctx, token);
    if (!session) return null;
    if (session.refreshed && token) setSession(c, token);
    return session;
  }

  // --- Garde-fous communs ---

  app.use(
    '*',
    secureHeaders({
      contentSecurityPolicy: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        // La bibliothèque d'interface pose des styles en ligne.
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:', 'blob:'],
        // Le calendrier embarque sa police d'icônes (flèches) directement dans sa feuille de style.
        fontSrc: ["'self'", 'data:'],
        mediaSrc: ["'self'", 'blob:'],
        // Le décodeur de QR de secours tourne dans un worker créé à la volée.
        workerSrc: ["'self'", 'blob:'],
        connectSrc: ["'self'"],
        manifestSrc: ["'self'"],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
      },
      referrerPolicy: 'same-origin',
    }),
  );

  app.onError((error, c) => {
    if (error instanceof AppError) return c.json({ error: error.code }, error.status as ContentfulStatusCode);
    console.error(error);
    return c.json({ error: 'server_error' }, 500);
  });
  app.notFound((c) => c.json({ error: 'not_found' }, 404));

  app.use('/api/*', async (c, next) => {
    // Une écriture ne peut venir que de l'application elle-même, jamais d'une page tierce.
    if (!['GET', 'HEAD', 'OPTIONS'].includes(c.req.method)) {
      const origin = c.req.header('origin');
      if (origin !== undefined) {
        let sameHost = false;
        try {
          sameHost = new URL(origin).host === c.req.header('host');
        } catch {
          sameHost = false;
        }
        if (!sameHost && !allowedOrigins.has(origin)) throw new AppError('forbidden', 'origin');
      } else {
        const fetchSite = c.req.header('sec-fetch-site');
        if (fetchSite !== undefined && fetchSite !== 'same-origin' && fetchSite !== 'none') throw new AppError('forbidden', 'origin');
      }
    }
    await next();
    c.header('Cache-Control', 'no-store');
  });

  app.use('/api/*', bodyLimit({ maxSize: 1024 * 1024, onError: (c) => c.json({ error: 'too_large' }, 413) }));

  // --- Routes publiques ---

  app.get('/api/config', (c) => {
    const publicConfig: PublicConfig = {
      appName: config.appName,
      publicUrl: config.publicUrl,
      registrationOpen: config.registration === 'approval',
      qrUppercase: config.qrUppercase,
      smtpConfigured: mail.real,
    };
    return c.json(publicConfig);
  });

  app.get('/api/auth/me', (c) => {
    const session = currentSession(c);
    if (!session) throw new AppError('unauthorized');
    return c.json({ user: session.user });
  });

  app.post('/api/auth/login', async (c) => {
    const input = await body(c, schemas.login);
    const ip = clientIp(c);
    // Les essais sont comptés par adresse d'origine : un tiers ne peut pas, en se trompant exprès,
    // empêcher quelqu'un d'autre de se connecter.
    const attempts = `${ip}|${input.email}`;
    guard(limits.loginIp, ip);
    guard(limits.loginEmail, attempts);
    guard(limits.loginAccount, input.email);
    let session: Awaited<ReturnType<typeof login>>;
    try {
      session = await login(ctx, input.email, input.password);
    } catch (error) {
      if (error instanceof AppError && error.code === 'invalid_credentials') {
        failed(limits.loginIp, ip);
        failed(limits.loginEmail, attempts);
        failed(limits.loginAccount, input.email);
      }
      throw error;
    }
    const { token, user } = session;
    limits.loginEmail.reset(attempts);
    limits.loginAccount.reset(input.email);
    // La session que portait encore le cookie (quelqu'un d'autre, sur un appareil partagé, dont la
    // déconnexion n'aurait pas atteint le serveur) est fermée : le nouveau cookie la remplace vraiment.
    destroySession(ctx, getCookie(c, cookieName));
    setSession(c, token);
    return c.json({ user });
  });

  app.post('/api/auth/logout', (c) => {
    const token = getCookie(c, cookieName);
    // La déconnexion est nominative. Arrivée en retard, alors qu'une autre personne s'est connectée
    // sur le même appareil, elle ne doit pas fermer la session de cette autre personne.
    const announced = c.req.header('x-outils-user');
    const session = sessionUser(ctx, token);
    if (announced !== undefined && session && session.user.id !== announced) return c.json({ ok: true });
    destroySession(ctx, token);
    deleteCookie(c, cookieName, { path: '/', secure: config.cookieSecure });
    return c.json({ ok: true });
  });

  app.post('/api/auth/register', async (c) => {
    const input = await body(c, schemas.register);
    throttle(limits.registerIp, clientIp(c));
    throttle(limits.registerAll, 'toutes origines');
    register(ctx, { ...input, locale: input.locale ?? 'fr' });
    return c.json({ ok: true });
  });

  app.post('/api/auth/forgot', async (c) => {
    const input = await body(c, schemas.forgot);
    const ip = clientIp(c);
    throttle(limits.forgotIp, ip);
    throttle(limits.forgotEmail, `${ip}|${input.email}`);
    requestPasswordReset(ctx, input.email);
    return c.json({ ok: true });
  });

  app.post('/api/auth/reset', async (c) => {
    const input = await body(c, schemas.reset);
    const ip = clientIp(c);
    guard(limits.resetIp, ip);
    try {
      await resetPassword(ctx, input.token, input.password);
    } catch (error) {
      if (error instanceof AppError && error.code === 'invalid_token') failed(limits.resetIp, ip);
      throw error;
    }
    return c.json({ ok: true });
  });

  // --- Routes réservées aux personnes connectées ---

  const requireUser = createMiddleware<Env>(async (c, next) => {
    const session = currentSession(c);
    if (!session) throw new AppError('unauthorized');
    // L'interface annonce pour qui elle travaille. Si quelqu'un d'autre s'est connecté entre-temps dans
    // un autre onglet du même appareil, on refuse plutôt que d'enregistrer des gestes sous le mauvais nom.
    const announced = c.req.header('x-outils-user');
    if (announced !== undefined && announced !== session.user.id) throw new AppError('unauthorized', 'autre utilisateur');
    c.set('user', session.user);
    await next();
  });
  const requireAdmin = createMiddleware<Env>(async (c, next) => {
    if (c.get('user').role !== 'admin') throw new AppError('forbidden');
    await next();
  });

  app.use('/api/*', requireUser);
  app.use('/media/*', requireUser);
  app.use('/api/admin/*', requireAdmin);

  app.patch('/api/auth/me', async (c) => c.json({ user: updateMe(ctx, c.get('user').id, await body(c, schemas.mePatch)) }));

  app.get('/api/sync', (c) => {
    const rev = c.req.query('rev');
    const epoch = c.req.query('epoch');
    const known = rev !== undefined && /^\d{1,15}$/.test(rev) && epoch ? { rev: Number(rev), epoch } : null;
    return c.json(getSync(ctx, known));
  });

  app.post('/api/actions', async (c) => c.json(applyActions(ctx, c.get('user'), await body(c, schemas.actions))));

  app.get('/api/tools/:id/timeline', (c) => c.json(getTimeline(ctx, c.req.param('id'))));

  app.get('/media/:file', (c) => {
    const file = c.req.param('file');
    const full = path.join(mediaDir, file);
    if (!isMediaName(file) || !existsSync(full)) throw new AppError('not_found');
    return c.body(new Uint8Array(readFileSync(full)), 200, {
      'Content-Type': mediaType(file),
      'Cache-Control': 'private, max-age=31536000, immutable',
    });
  });

  // --- Administration : outils ---

  app.get('/api/admin/tools', (c) => c.json(listAdminTools(ctx)));
  app.post('/api/admin/tools', async (c) => c.json(createTool(ctx, c.get('user').id, await body(c, schemas.toolCreate))));
  app.patch('/api/admin/tools/:id', async (c) =>
    c.json(updateTool(ctx, c.get('user').id, c.req.param('id'), await body(c, schemas.toolPatch))),
  );
  app.post('/api/admin/tools/:id/duplicate', async (c) => {
    const { count } = await body(c, schemas.duplicate);
    return c.json(duplicateTool(ctx, c.get('user').id, c.req.param('id'), count));
  });
  app.post('/api/admin/tools/:id/archive', (c) => {
    archiveTool(ctx, c.get('user').id, c.req.param('id'));
    return c.json({ ok: true });
  });
  app.post('/api/admin/tools/:id/restore', (c) => c.json(restoreTool(ctx, c.get('user').id, c.req.param('id'))));

  function removeMedia(files: string[]): void {
    for (const file of files) {
      if (!isMediaName(file)) continue;
      try {
        unlinkSync(path.join(mediaDir, file));
      } catch {
        // Déjà absent : rien à faire.
      }
    }
  }

  app.put('/api/admin/tools/:id/photo', async (c) => {
    const id = c.req.param('id');
    getToolRow(ctx, id);
    const form = await c.req.parseBody();
    const { photo, thumb } = form;
    if (!(photo instanceof File) || !(thumb instanceof File)) throw new AppError('invalid', 'fichiers');
    if (photo.size > LIMITS.photoBytes || thumb.size > LIMITS.thumbBytes) throw new AppError('too_large');
    const photoBytes = new Uint8Array(await photo.arrayBuffer());
    const thumbBytes = new Uint8Array(await thumb.arrayBuffer());
    const photoKind = sniffImage(photoBytes);
    const thumbKind = sniffImage(thumbBytes);
    if (!photoKind || !thumbKind) throw new AppError('invalid', 'image');

    const base = ctx.uuid();
    const files = { photo: `${base}.${photoKind}`, thumb: `${base}-t.${thumbKind}` };
    writeFileSync(path.join(mediaDir, files.photo), photoBytes);
    writeFileSync(path.join(mediaDir, files.thumb), thumbBytes);
    try {
      const { tool, orphans } = setToolPhoto(ctx, id, files);
      removeMedia(orphans);
      return c.json(tool);
    } catch (error) {
      removeMedia([files.photo, files.thumb]);
      throw error;
    }
  });

  app.delete('/api/admin/tools/:id/photo', (c) => {
    const { tool, orphans } = setToolPhoto(ctx, c.req.param('id'), null);
    removeMedia(orphans);
    return c.json(tool);
  });

  // --- Administration : utilisateurs ---

  app.get('/api/admin/users', (c) => c.json(listUsers(ctx)));
  app.post('/api/admin/users', async (c) => {
    const input = await body(c, schemas.userCreate);
    return c.json(createUser(ctx, { ...input, locale: input.locale ?? 'fr' }));
  });
  app.patch('/api/admin/users/:id', async (c) =>
    c.json(updateUser(ctx, c.get('user').id, c.req.param('id'), await body(c, schemas.userPatch))),
  );
  app.post('/api/admin/users/:id/invite', (c) => {
    resendInvite(ctx, c.req.param('id'));
    return c.json({ ok: true });
  });

  // --- Administration : lieux, catégories, statuts ---

  app.post('/api/admin/locations', async (c) => c.json(createLocation(ctx, await body(c, schemas.nodeCreate))));
  app.patch('/api/admin/locations/:id', async (c) => c.json(updateLocation(ctx, c.req.param('id'), await body(c, schemas.nodePatch))));
  app.delete('/api/admin/locations/:id', (c) => {
    archiveLocation(ctx, c.req.param('id'));
    return c.json({ ok: true });
  });

  app.post('/api/admin/categories', async (c) => c.json(createCategory(ctx, await body(c, schemas.nodeCreate))));
  app.patch('/api/admin/categories/:id', async (c) => c.json(updateCategory(ctx, c.req.param('id'), await body(c, schemas.nodePatch))));
  app.delete('/api/admin/categories/:id', (c) => {
    deleteCategory(ctx, c.req.param('id'));
    return c.json({ ok: true });
  });

  app.post('/api/admin/statuses', async (c) => {
    const input = await body(c, schemas.statusCreate);
    return c.json(createStatus(ctx, { ...input, emailAlert: input.emailAlert ?? false }));
  });
  app.patch('/api/admin/statuses/:id', async (c) => c.json(updateStatus(ctx, c.req.param('id'), await body(c, schemas.statusPatch))));
  app.delete('/api/admin/statuses/:id', (c) => {
    archiveStatus(ctx, c.req.param('id'));
    return c.json({ ok: true });
  });

  // --- Administration : transferts, alertes, mails ---

  app.get('/api/admin/transfers', (c) => c.json(listTransfers(ctx, { from: c.req.query('from'), to: c.req.query('to') })));
  app.post('/api/admin/transfers/op', async (c) => {
    const { ids, op } = await body(c, schemas.transferOp);
    return c.json(applyTransferOp(ctx, c.get('user'), ids, op));
  });

  app.get('/api/admin/alert-recipients', (c) => c.json(listAlertRecipients(ctx)));
  app.post('/api/admin/alert-recipients', async (c) => c.json(addAlertRecipient(ctx, await body(c, schemas.recipient))));
  app.delete('/api/admin/alert-recipients/:id', (c) => {
    removeAlertRecipient(ctx, c.req.param('id'));
    return c.json({ ok: true });
  });

  app.get('/api/admin/emails', (c) => c.json(listEmails(ctx, 100, mail.real)));

  // --- Interface compilée ---

  function serve(c: Context, file: StaticFile): Response {
    return c.body(new Uint8Array(file.body), 200, {
      'Content-Type': file.type,
      'Cache-Control': file.immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
    });
  }

  app.get('*', (c) => {
    const urlPath = c.req.path;
    if (urlPath.startsWith('/api/') || urlPath.startsWith('/media/')) throw new AppError('not_found');
    const file = site.get(urlPath === '/' ? '/index.html' : urlPath);
    if (file) return serve(c, file);
    // Un fichier manquant reste une vraie 404 ; toute autre adresse (/t/CODE, /admin/…) est une page de l'application.
    if (/\.[a-z0-9]+$/i.test(urlPath) || !site.index) throw new AppError('not_found');
    return serve(c, site.index);
  });

  return app;
}
