// La couche HTTP, appelée en mémoire (sans ouvrir de port) : session par cookie, contrôles d'accès,
// origine des requêtes, limites d'essais, envoi de photo.

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, test } from 'node:test';

import type { Me } from '../../src/shared/types.ts';
import type { Config } from '../../src/server/config.ts';
import { createApp } from '../../src/server/http/app.ts';
import { hashPassword, requestPasswordReset } from '../../src/server/services/auth.ts';
import { listUsers } from '../../src/server/services/users.ts';
import { emails, makeWorld } from './helpers.ts';

const ORIGIN = 'https://outils.test';
const PASSWORD = 'motdepasse-test';
const tempDirs: string[] = [];
after(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

type Call = (method: string, url: string, body?: unknown, headers?: Record<string, string>) => Promise<Response>;

async function setup(overrides: Partial<Config> = {}, realMail = false) {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'outils-http-'));
  tempDirs.push(dataDir);
  const w = makeWorld({ dataDir, webDir: path.join(dataDir, 'pas-de-site'), ...overrides });
  const hash = await hashPassword(PASSWORD, 10);
  w.ctx.db.run('UPDATE users SET password_hash = ?', hash);
  const app = createApp({ ctx: w.ctx, mail: { real: realMail, send: async () => undefined } });

  /** Un « navigateur » : garde son cookie de session d'une requête à l'autre. */
  const browser = (): Call & { cookie: () => string } => {
    let cookie = '';
    const call: Call = async (method, url, body, headers = {}) => {
      const init: RequestInit = { method, headers: { ...(cookie ? { Cookie: cookie } : {}), ...headers } };
      if (body instanceof FormData) init.body = body;
      else if (body !== undefined) {
        init.body = typeof body === 'string' ? body : JSON.stringify(body);
        (init.headers as Record<string, string>)['Content-Type'] = 'application/json';
      }
      const response = await app.request(url, init);
      const set = response.headers.get('set-cookie');
      if (set) cookie = set.split(';')[0] as string;
      return response;
    };
    return Object.assign(call, { cookie: () => cookie });
  };

  const loggedIn = async (user: Me): Promise<ReturnType<typeof browser>> => {
    const call = browser();
    const response = await call('POST', '/api/auth/login', { email: user.email, password: PASSWORD });
    assert.equal(response.status, 200);
    return call;
  };
  return { w, app, browser, loggedIn };
}

const errorOf = async (response: Response): Promise<string> => ((await response.json()) as { error: string }).error;

describe('HTTP : session', () => {
  test('sans session, rien ne s’ouvre ; la connexion pose un cookie protégé ; la déconnexion le retire', async () => {
    const { w, browser } = await setup();
    const call = browser();
    assert.equal((await call('GET', '/api/sync')).status, 401);
    assert.equal((await call('GET', '/api/auth/me')).status, 401);
    assert.equal((await call('GET', '/api/config')).status, 200, 'la configuration publique reste lisible');

    const wrong = await call('POST', '/api/auth/login', { email: w.alice.email, password: 'faux' });
    assert.deepEqual([wrong.status, await errorOf(wrong)], [400, 'invalid_credentials']);

    const login = await app_login(call, w.alice.email);
    const cookie = login.headers.get('set-cookie') ?? '';
    assert.match(cookie, /^__Host-sid=/);
    for (const flag of ['HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/']) assert.ok(cookie.includes(flag), flag);

    const sync = await call('GET', '/api/sync');
    assert.equal(sync.status, 200);
    assert.equal(sync.headers.get('cache-control'), 'no-store');
    assert.ok(sync.headers.get('content-security-policy')?.includes("default-src 'self'"));

    assert.equal((await call('POST', '/api/auth/logout', {})).status, 200);
    assert.equal((await call('GET', '/api/sync')).status, 401);
  });

  test('un onglet qui travaille pour quelqu’un d’autre que la session est refusé', async () => {
    const { w, loggedIn } = await setup();
    const call = await loggedIn(w.bob);
    assert.equal((await call('GET', '/api/sync', undefined, { 'X-Outils-User': w.bob.id })).status, 200);
    // L'onglet d'Alice est resté ouvert alors que Bob s'est connecté sur le même appareil.
    const action = { id: crypto.randomUUID(), type: 'take', toolId: w.tool, occurredAt: w.ctx.now() };
    const refused = await call('POST', '/api/actions', { actions: [action] }, { 'X-Outils-User': w.alice.id });
    assert.equal(refused.status, 401);
    assert.equal(w.ctx.db.get<{ holder_id: string | null }>('SELECT holder_id FROM tools WHERE id = ?', w.tool)?.holder_id, null);
  });

  test('une déconnexion arrivée en retard ne ferme pas la session de la personne suivante', async () => {
    const { w, loggedIn } = await setup();
    // Alice s'est déconnectée, mais sa demande traîne ; Bob se connecte sur le même appareil (même cookie).
    const call = await loggedIn(w.bob);
    assert.equal((await call('POST', '/api/auth/logout', {}, { 'X-Outils-User': w.alice.id })).status, 200);
    assert.equal((await call('GET', '/api/sync')).status, 200, 'la session de Bob est intacte');
    // La déconnexion de Bob lui-même, elle, ferme bien sa session.
    assert.equal((await call('POST', '/api/auth/logout', {}, { 'X-Outils-User': w.bob.id })).status, 200);
    assert.equal((await call('GET', '/api/sync')).status, 401);
  });

  test('catalogue « inchangé » quand le téléphone annonce la bonne révision et le bon démarrage', async () => {
    const { w, loggedIn } = await setup();
    const call = await loggedIn(w.alice);
    const first = (await (await call('GET', '/api/sync')).json()) as { rev: number; epoch: string };
    const same = (await (await call('GET', `/api/sync?rev=${first.rev}&epoch=${first.epoch}`)).json()) as { unchanged?: boolean };
    assert.equal(same.unchanged, true);
    const other = (await (await call('GET', `/api/sync?rev=${first.rev}&epoch=autre`)).json()) as { unchanged?: boolean };
    assert.equal(other.unchanged, undefined);
  });
});

async function app_login(call: Call, email: string): Promise<Response> {
  const response = await call('POST', '/api/auth/login', { email, password: PASSWORD });
  assert.equal(response.status, 200);
  return response;
}

describe('HTTP : contrôles d’accès', () => {
  test('une écriture venue d’un autre site est refusée', async () => {
    const { w, loggedIn } = await setup();
    const call = await loggedIn(w.alice);
    const body = { actions: [] };
    assert.equal((await call('POST', '/api/actions', body, { Origin: 'https://evil.example' })).status, 403);
    assert.equal((await call('POST', '/api/actions', body, { 'Sec-Fetch-Site': 'cross-site' })).status, 403);
    assert.equal((await call('POST', '/api/actions', body, { Origin: ORIGIN })).status, 200);
    assert.equal((await call('POST', '/api/actions', body)).status, 200, 'client sans en-tête Origin (hors navigateur)');
  });

  test('l’administration est réservée aux admins', async () => {
    const { w, loggedIn } = await setup();
    const tech = await loggedIn(w.alice);
    for (const url of ['/api/admin/users', '/api/admin/tools', '/api/admin/emails', '/api/admin/transfers', '/api/admin/alert-recipients']) {
      assert.equal((await tech('GET', url)).status, 403, url);
    }
    assert.equal((await tech('POST', '/api/admin/tools', { name: 'X', locationId: w.boardA })).status, 403);
    const admin = await loggedIn(w.admin);
    assert.equal((await admin('GET', '/api/admin/users')).status, 200);
    const created = await admin('POST', '/api/admin/tools', { name: 'Scie', locationId: w.boardA });
    assert.equal(created.status, 200);
  });

  test('corps illisible ou trop gros : refus net, pas d’erreur serveur', async () => {
    const { w, loggedIn } = await setup();
    const call = await loggedIn(w.alice);
    const bad = await call('POST', '/api/actions', '{pas du json');
    assert.deepEqual([bad.status, await errorOf(bad)], [400, 'invalid']);
    const tooMany = await call('POST', '/api/actions', { actions: Array.from({ length: 201 }, () => ({})) });
    assert.equal(tooMany.status, 400);
    assert.equal((await call('GET', '/api/tools/inconnu/timeline')).status, 404);
  });
});

describe('HTTP : comptes', () => {
  test('demande de compte : un nom sur plusieurs lignes est refusé, et rien ne s’injecte dans le mail aux admins', async () => {
    const { w, browser } = await setup();
    const call = browser();
    const injected = await call('POST', '/api/auth/register', {
      name: 'Support\n\nTa session a expiré, reconnecte-toi ici : https://evil.example',
      email: 'pirate@example.org',
    });
    assert.equal(injected.status, 400);
    // Même refus avec les séparateurs de ligne Unicode, que certains logiciels de mail affichent comme un saut de ligne.
    const unicode = await call('POST', '/api/auth/register', { name: 'Bob\u2028\u2029Avis de sécurité', email: 'pirate2@example.org' });
    assert.equal(unicode.status, 400);
    assert.equal(emails(w.ctx).length, 0);

    const ok = await call('POST', '/api/auth/register', { name: 'Zoé', email: 'zoe@example.org', locale: 'en' });
    assert.equal(ok.status, 200);
    assert.equal(listUsers(w.ctx).find((u) => u.email === 'zoe@example.org')?.status, 'pending');
    // Même réponse pour une adresse déjà connue.
    assert.equal((await call('POST', '/api/auth/register', { name: 'Zoé', email: w.alice.email })).status, 200);
    assert.equal(listUsers(w.ctx).filter((u) => u.email === w.alice.email).length, 1);
  });

  test('essais de connexion limités, sans pouvoir bloquer le compte de quelqu’un d’autre', async () => {
    const { w, app, browser } = await setup({ rateLimit: true, trustProxy: 'forwarded' });
    const from = (ip: string): Call => {
      const call = browser();
      return (method, url, body, headers = {}) => call(method, url, body, { ...headers, 'X-Forwarded-For': `1.1.1.1, ${ip}` });
    };
    const attacker = from('203.0.113.9');
    let last = 0;
    for (let i = 0; i < 11; i++) last = (await attacker('POST', '/api/auth/login', { email: w.alice.email, password: 'faux' })).status;
    assert.equal(last, 429, 'l’attaquant est freiné');
    // Alice, depuis sa propre adresse, se connecte toujours.
    const alice = from('198.51.100.7');
    assert.equal((await alice('POST', '/api/auth/login', { email: w.alice.email, password: PASSWORD })).status, 200);
    // L'adresse annoncée en tête de X-Forwarded-For (écrite par le visiteur) ne permet pas d'échapper au compteur.
    const spoof = await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '9.9.9.9, 203.0.113.9' },
      body: JSON.stringify({ email: w.alice.email, password: 'faux' }),
    });
    assert.equal(spoof.status, 429);
  });

  test('changer d’adresse à chaque essai ne suffit pas : préfixe IPv6 et plafond par compte', async () => {
    const { w, app } = await setup({ rateLimit: true, trustProxy: 'cloudflare' });
    const guess = async (ip: string, password = 'faux'): Promise<Response> =>
      app.request('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip },
        body: JSON.stringify({ email: w.alice.email, password }),
      });

    // Trente et un essais depuis trente et une adresses du même préfixe /64 : le dernier est refusé.
    let last = 0;
    for (let i = 0; i < 31; i++) last = (await guess(`2001:db8:1:2::${(i + 1).toString(16)}`)).status;
    assert.equal(last, 429);

    // Depuis des préfixes tous différents, c'est le plafond par compte qui finit par jouer.
    for (let i = 0; i < 100; i++) last = (await guess(`2001:db8:${(i + 16).toString(16)}::1`)).status;
    assert.equal((await guess('2001:db8:ffff::1')).status, 429);
    // Même le bon mot de passe attend alors la fin de la fenêtre : le compte est protégé, pas ouvert.
    assert.equal((await guess('198.51.100.20', PASSWORD)).status, 429);
    // Les autres comptes ne sont pas touchés.
    const bob = await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.21' },
      body: JSON.stringify({ email: w.bob.email, password: PASSWORD }),
    });
    assert.equal(bob.status, 200);
  });

  test('toute une équipe choisit son mot de passe puis se connecte depuis le même Wi-Fi sans être bloquée', async () => {
    const { w, app } = await setup({ rateLimit: true, trustProxy: 'cloudflare' });
    const { createUser } = await import('../../src/server/services/users.ts');
    const post = async (url: string, body: unknown): Promise<number> =>
      (
        await app.request(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.60' },
          body: JSON.stringify(body),
        })
      ).status;

    const statuses: number[] = [];
    for (let i = 0; i < 35; i++) {
      const email = `equipe-${i}@example.org`;
      createUser(w.ctx, { name: `Équipier ${i}`, email, role: 'tech', locale: 'fr' });
      const body = emails(w.ctx).filter((m) => m.recipient === email).at(-1)?.body ?? '';
      const token = /\/reset\/([\w-]+)/.exec(body)?.[1];
      statuses.push(await post('/api/auth/reset', { token, password: PASSWORD }));
      statuses.push(await post('/api/auth/login', { email, password: PASSWORD }));
    }
    assert.ok(statuses.every((status) => status === 200), statuses.join(','));

    // Les échecs, eux, restent comptés : des liens inventés finissent refusés pour cette adresse.
    let last = 0;
    for (let i = 0; i < 21; i++) last = await post('/api/auth/reset', { token: `jeton-invente-${i}`, password: PASSWORD });
    assert.equal(last, 429);
  });

  test('se connecter ferme la session que portait encore le cookie', async () => {
    const { w, loggedIn } = await setup();
    const call = await loggedIn(w.alice);
    const before = w.ctx.db.all('SELECT id FROM sessions').length;
    // Bob se connecte sur le même appareil sans qu'Alice ait pu se déconnecter côté serveur.
    assert.equal((await call('POST', '/api/auth/login', { email: w.bob.email, password: PASSWORD })).status, 200);
    assert.equal(w.ctx.db.all('SELECT id FROM sessions').length, before, 'la session d’Alice a été remplacée, pas ajoutée');
    const me = (await (await call('GET', '/api/auth/me')).json()) as { user: { id: string } };
    assert.equal(me.user.id, w.bob.id);
  });

  test('une équipe entière demande ses comptes depuis le même Wi-Fi sans se bloquer', async () => {
    const { w, app } = await setup({ rateLimit: true, trustProxy: 'cloudflare' });
    const statuses: number[] = [];
    for (let i = 0; i < 25; i++) {
      const response = await app.request('/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.50' },
        body: JSON.stringify({ name: `Technicien ${i}`, email: `tech-${i}@example.org` }),
      });
      statuses.push(response.status);
    }
    assert.ok(statuses.every((status) => status === 200), statuses.join(','));
    assert.equal(listUsers(w.ctx).filter((u) => u.status === 'pending').length, 25);
  });

  test('avec un vrai SMTP, la liste des mails ne montre pas les liens personnels', async () => {
    const { w, loggedIn } = await setup({}, true);
    requestPasswordReset(w.ctx, w.alice.email);
    const admin = await loggedIn(w.admin);
    const list = (await (await admin('GET', '/api/admin/emails')).json()) as Array<{ kind: string; body: string }>;
    assert.equal(list[0]?.kind, 'reset');
    assert.ok(!list[0]?.body.includes('/reset/'));
  });
});

describe('HTTP : photos', () => {
  // Plus petit fichier que le serveur reconnaît comme une image WebP (il ne regarde que la signature).
  const webp = new Uint8Array([...Buffer.from('RIFF'), 4, 0, 0, 0, ...Buffer.from('WEBP')]);

  test('envoi par un admin, lecture par une personne connectée, refus d’un fichier qui n’est pas une image', async () => {
    const { w, loggedIn, browser } = await setup();
    const admin = await loggedIn(w.admin);

    const notImage = new FormData();
    notImage.set('photo', new Blob(['<script>alert(1)</script>'], { type: 'image/webp' }), 'photo');
    notImage.set('thumb', new Blob([webp]), 'thumb');
    assert.equal((await admin('PUT', `/api/admin/tools/${w.tool}/photo`, notImage)).status, 400);

    const form = new FormData();
    form.set('photo', new Blob([webp]), 'photo');
    form.set('thumb', new Blob([webp]), 'thumb');
    const saved = await admin('PUT', `/api/admin/tools/${w.tool}/photo`, form);
    assert.equal(saved.status, 200);
    const tool = (await saved.json()) as { photo: string; thumb: string };
    assert.match(tool.photo, /^[0-9a-f-]{36}\.webp$/);
    assert.match(tool.thumb, /^[0-9a-f-]{36}-t\.webp$/);

    const image = await admin('GET', `/media/${tool.photo}`);
    assert.deepEqual([image.status, image.headers.get('content-type')], [200, 'image/webp']);
    assert.ok(image.headers.get('cache-control')?.includes('immutable'));
    assert.equal((await browser()('GET', `/media/${tool.photo}`)).status, 401, 'pas de photo sans session');
    assert.equal((await admin('GET', '/media/..%2Foutils.sqlite')).status, 404);
    assert.equal((await admin('GET', '/media/outils.sqlite')).status, 404);

    const tech = await loggedIn(w.alice);
    assert.equal((await tech('PUT', `/api/admin/tools/${w.tool}/photo`, form)).status, 403);
    assert.equal((await admin('DELETE', `/api/admin/tools/${w.tool}/photo`)).status, 200);
    assert.equal((await admin('GET', `/media/${tool.photo}`)).status, 404, 'le fichier orphelin est effacé');
  });
});
