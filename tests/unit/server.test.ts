import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { describe, test } from 'node:test';

import type { Action, ActionResult, Id, Me } from '../../src/shared/types.ts';
import { AppError, DAY, HOUR } from '../../src/server/context.ts';
import type { Ctx } from '../../src/server/context.ts';
import { migrate } from '../../src/server/db.ts';
import { applyActions } from '../../src/server/services/actions.ts';
import { login, pruneExpired, register, requestPasswordReset, resetPassword, sessionUser } from '../../src/server/services/auth.ts';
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
} from '../../src/server/services/catalog.ts';
import { getRev, listLocations, listStatuses } from '../../src/server/services/core.ts';
import { addAlertRecipient, alertRecipients, listEmails, processEmailQueue } from '../../src/server/services/mail.ts';
import { bootstrap } from '../../src/server/services/seed.ts';
import { buildSnapshot, getSync, getTimeline } from '../../src/server/services/snapshot.ts';
import { archiveTool, createTool, duplicateTool, getAdminTool, restoreTool, setToolPhoto, updateTool } from '../../src/server/services/tools.ts';
import { applyTransferOp, listTransfers } from '../../src/server/services/transfers.ts';
import { createUser, listUsers, resendInvite, updateUser } from '../../src/server/services/users.ts';
import { addUser, emails, makeCtx, makeWorld, MINUTE, T0 } from './helpers.ts';

const DEMO_SEED = path.resolve(import.meta.dirname, '../../seed/demo.json');

function expectError(fn: () => unknown, code: string): void {
  assert.throws(fn, (error: unknown) => error instanceof AppError && error.code === code, `attendu : ${code}`);
}

async function expectRejects(promise: Promise<unknown>, code: string): Promise<void> {
  await assert.rejects(promise, (error: unknown) => error instanceof AppError && error.code === code, `attendu : ${code}`);
}

/** Envoie une action au serveur comme le ferait un téléphone, et renvoie son résultat. */
function send(ctx: Ctx, user: Me, action: Partial<Action> & { type: Action['type']; toolId: Id }): ActionResult {
  const full = { id: randomUUID(), occurredAt: ctx.now(), ...action };
  const { results } = applyActions(ctx, user, { actions: [full] });
  assert.equal(results.length, 1);
  return results[0] as ActionResult;
}

function linkToken(body: string): string {
  const match = /\/reset\/([A-Za-z0-9_-]+)/.exec(body);
  assert.ok(match, `pas de lien dans : ${body}`);
  return match[1] as string;
}

describe('base de données', () => {
  test('les migrations ne s’appliquent qu’une fois', () => {
    const ctx = makeCtx();
    migrate(ctx.db);
    migrate(ctx.db);
    assert.equal(ctx.db.all('SELECT id FROM schema_migrations').length, 1);
    assert.equal(getRev(ctx), 1);
  });

  test('une transaction en échec est annulée, les transactions imbriquées se rejoignent', () => {
    const ctx = makeCtx();
    assert.throws(() =>
      ctx.db.tx(() => {
        ctx.db.run("INSERT INTO meta (key, value) VALUES ('x', '1')");
        ctx.db.tx(() => ctx.db.run("INSERT INTO meta (key, value) VALUES ('y', '1')"));
        throw new Error('boum');
      }),
    );
    assert.equal(ctx.db.all("SELECT key FROM meta WHERE key IN ('x', 'y')").length, 0);
  });
});

describe('comptes', () => {
  test('demande de compte, validation par un admin, mot de passe choisi par lien, connexion', async () => {
    const { ctx, admin } = makeWorld();
    register(ctx, { name: ' Zoé ', email: 'Zoe@Example.org ', locale: 'fr' });

    const pending = listUsers(ctx).find((u) => u.email === 'zoe@example.org');
    assert.deepEqual([pending?.status, pending?.name, pending?.hasPassword], ['pending', 'Zoé', false]);
    // L'admin est prévenu par mail ; la personne, elle, ne reçoit encore rien.
    assert.deepEqual(emails(ctx).map((m) => [m.recipient, m.kind]), [[admin.email, 'account_pending']]);
    await expectRejects(login(ctx, 'zoe@example.org', 'nimportequoi'), 'invalid_credentials');
    await expectRejects(login(ctx, 'inconnu@example.org', 'motdepasse1'), 'invalid_credentials');

    // Tant que la demande n'est pas validée, aucun lien de mot de passe ne peut partir, même par erreur.
    expectError(() => resendInvite(ctx, pending?.id as Id), 'account_pending');
    assert.equal(emails(ctx).length, 1);

    // Validée : le lien part à l'adresse donnée. Seul le titulaire de la boîte peut activer le compte.
    updateUser(ctx, admin.id, pending?.id as Id, { status: 'active' });
    const invite = emails(ctx).find((m) => m.recipient === 'zoe@example.org');
    assert.equal(invite?.kind, 'invite');
    await expectRejects(login(ctx, 'zoe@example.org', 'motdepasse1'), 'invalid_credentials');
    await resetPassword(ctx, linkToken(invite?.body ?? ''), 'motdepasse1');
    await expectRejects(login(ctx, 'zoe@example.org', 'mauvais'), 'invalid_credentials');

    const { token, user } = await login(ctx, ' ZOE@example.org', 'motdepasse1');
    assert.equal(user.name, 'Zoé');
    assert.equal(sessionUser(ctx, token)?.user.id, user.id);
    assert.equal(sessionUser(ctx, 'nimporte-quoi'), null);
    assert.equal(sessionUser(ctx, undefined), null);
  });

  test('aucune valeur ne peut ajouter ses propres lignes à un mail', () => {
    const { ctx, admin } = makeWorld();
    register(ctx, { name: 'Support\n\nReconnecte-toi ici : https://evil.example', email: 'x@example.org', locale: 'fr' });
    const mail = emails(ctx).find((m) => m.recipient === admin.email);
    assert.ok(mail);
    assert.ok(!/[\r\n]/.test(mail.subject));
    // Le texte injecté reste collé sur la ligne du nom : il ne forme pas un paragraphe à part.
    assert.ok(mail.body.startsWith('Support Reconnecte-toi ici : https://evil.example (x@example.org) vient de'));
  });

  test('une adresse déjà prise ne crée rien et ne révèle rien', async () => {
    const { ctx, alice } = makeWorld();
    register(ctx, { name: 'Usurpateur', email: alice.email, locale: 'fr' });
    assert.equal(listUsers(ctx).filter((u) => u.email === alice.email).length, 1);
    assert.equal(emails(ctx).length, 0);
  });

  test('plafond de demandes en attente : même réponse pour une adresse connue ou inconnue', () => {
    const { ctx, alice } = makeWorld();
    for (let i = 0; i < 100; i++) register(ctx, { name: `Demande ${i}`, email: `demande-${i}@example.org`, locale: 'fr' });
    expectError(() => register(ctx, { name: 'Une de plus', email: 'inconnue@example.org', locale: 'fr' }), 'too_many_requests');
    expectError(() => register(ctx, { name: 'Alice', email: alice.email, locale: 'fr' }), 'too_many_requests');
  });

  test('inscription fermée', async () => {
    const ctx = makeCtx({ registration: 'closed' });
    expectError(() => register(ctx, { name: 'X', email: 'x@example.org', locale: 'fr' }), 'registration_closed');
  });

  test('la session se prolonge à l’usage et expire sinon', async () => {
    const { ctx, admin } = makeWorld();
    const created = createUser(ctx, { name: 'Léa', email: 'lea@example.org', role: 'tech', locale: 'en' });
    const invite = emails(ctx).find((m) => m.kind === 'invite');
    assert.ok(invite?.subject.includes('your account'), 'mail dans la langue de la personne');
    await resetPassword(ctx, linkToken(invite?.body ?? ''), 'motdepasse2');
    const { token } = await login(ctx, 'lea@example.org', 'motdepasse2');

    ctx.advance(200 * DAY);
    assert.equal(sessionUser(ctx, token)?.refreshed, true, 'prolongée');
    ctx.advance(300 * DAY);
    assert.ok(sessionUser(ctx, token), 'toujours valable 300 jours après le dernier usage');
    ctx.advance(366 * DAY);
    assert.equal(sessionUser(ctx, token), null, 'expirée après un an sans usage');

    // Un compte désactivé perd ses sessions.
    const second = await login(ctx, 'lea@example.org', 'motdepasse2');
    updateUser(ctx, admin.id, created.id, { status: 'disabled' });
    assert.equal(sessionUser(ctx, second.token), null);
    await expectRejects(login(ctx, 'lea@example.org', 'motdepasse2'), 'account_disabled');
  });

  test('mot de passe oublié : lien à usage unique, qui déconnecte les autres appareils', async () => {
    const { ctx } = makeWorld();
    createUser(ctx, { name: 'Max', email: 'max@example.org', role: 'tech', locale: 'fr' });
    await resetPassword(ctx, linkToken(emails(ctx).at(-1)?.body ?? ''), 'ancienmotdepasse');
    const old = await login(ctx, 'max@example.org', 'ancienmotdepasse');

    requestPasswordReset(ctx, 'inconnu@example.org');
    requestPasswordReset(ctx, 'MAX@example.org');
    const resets = emails(ctx).filter((m) => m.kind === 'reset');
    assert.equal(resets.length, 1);
    const token = linkToken(resets[0]?.body ?? '');

    await expectRejects(resetPassword(ctx, 'faux-jeton', 'nouveaumotdepasse'), 'invalid_token');
    await resetPassword(ctx, token, 'nouveaumotdepasse');
    await expectRejects(resetPassword(ctx, token, 'encoreunautre'), 'invalid_token');

    assert.equal(sessionUser(ctx, old.token), null);
    await expectRejects(login(ctx, 'max@example.org', 'ancienmotdepasse'), 'invalid_credentials');
    assert.ok(await login(ctx, 'max@example.org', 'nouveaumotdepasse'));
  });

  test('redemander un lien ne révoque pas celui qui vient d’être envoyé', async () => {
    const { ctx, alice } = makeWorld();
    requestPasswordReset(ctx, alice.email);
    const first = linkToken(emails(ctx).at(-1)?.body ?? '');
    ctx.advance(MINUTE);
    requestPasswordReset(ctx, alice.email);
    requestPasswordReset(ctx, alice.email);
    assert.equal(emails(ctx).filter((m) => m.kind === 'reset').length, 1, 'pas de rafale de mails');
    await resetPassword(ctx, first, 'nouveaumotdepasse');
    // Passé le délai, une nouvelle demande est de nouveau servie.
    ctx.advance(10 * MINUTE);
    requestPasswordReset(ctx, alice.email);
    assert.equal(emails(ctx).filter((m) => m.kind === 'reset').length, 2);
  });

  test('un lien de mot de passe expire', async () => {
    const { ctx, alice } = makeWorld();
    requestPasswordReset(ctx, alice.email);
    const token = linkToken(emails(ctx).at(-1)?.body ?? '');
    ctx.advance(HOUR + 1);
    await expectRejects(resetPassword(ctx, token, 'nouveaumotdepasse'), 'invalid_token');
  });

  test('il reste toujours un admin, et personne ne se rétrograde lui-même', () => {
    const { ctx, admin, alice } = makeWorld();
    expectError(() => updateUser(ctx, admin.id, admin.id, { role: 'tech' }), 'last_admin');
    expectError(() => updateUser(ctx, alice.id, admin.id, { status: 'disabled' }), 'last_admin');
    updateUser(ctx, admin.id, alice.id, { role: 'admin' });
    assert.equal(updateUser(ctx, alice.id, admin.id, { role: 'tech' }).role, 'tech');
    expectError(() => createUser(ctx, { name: 'Doublon', email: alice.email, role: 'tech', locale: 'fr' }), 'email_taken');
  });

  test('le ménage supprime sessions et jetons expirés', async () => {
    const { ctx, alice } = makeWorld();
    requestPasswordReset(ctx, alice.email);
    ctx.advance(30 * DAY);
    pruneExpired(ctx);
    assert.equal(ctx.db.all('SELECT id FROM auth_tokens').length, 0);
  });
});

describe('référentiels', () => {
  test('lieux : hiérarchie, déplacement sans boucle, archivage seulement si vide', () => {
    const { ctx, siteA, boardA, siteB, tool, admin } = makeWorld();
    const zone = createLocation(ctx, { parentId: siteA, name: 'Atelier' });
    assert.match(zone.code, /^[2-9A-Z]{4}$/);
    assert.equal(updateLocation(ctx, boardA, { parentId: zone.id }).parentId, zone.id);
    expectError(() => updateLocation(ctx, siteA, { parentId: boardA }), 'cycle');
    expectError(() => updateLocation(ctx, boardA, { parentId: 'inconnu' }), 'not_found');

    expectError(() => archiveLocation(ctx, siteA), 'has_children');
    expectError(() => archiveLocation(ctx, boardA), 'in_use');
    updateTool(ctx, admin.id, tool, { locationId: siteB });
    archiveLocation(ctx, boardA);
    assert.ok(!listLocations(ctx).some((l) => l.id === boardA));
    assert.ok(listLocations(ctx, true).some((l) => l.id === boardA));
  });

  test('un site rangé sous un autre emmène ses destinataires d’alerte', () => {
    const { ctx, siteA, siteB, alice, tool } = makeWorld();
    addAlertRecipient(ctx, { alertType: 'status_changed', siteId: siteA, email: 'a@example.org' });
    addAlertRecipient(ctx, { alertType: 'status_changed', siteId: siteA, email: 'deja@example.org' });
    addAlertRecipient(ctx, { alertType: 'status_changed', siteId: siteB, email: 'deja@example.org' });

    updateLocation(ctx, siteA, { parentId: siteB });
    assert.deepEqual(alertRecipients(ctx, 'status_changed', [siteB]), ['a@example.org', 'deja@example.org']);
    assert.equal(ctx.db.all('SELECT id FROM alert_recipients').length, 2, 'sans doublon');

    // L'outil est toujours au tableau de l'ancien site A : son alerte arrive bien.
    const hs = ctx.db.get<{ id: Id }>("SELECT id FROM statuses WHERE name = 'Hors service'")?.id as Id;
    send(ctx, alice, { type: 'status', toolId: tool, statusId: hs });
    assert.deepEqual(emails(ctx).map((m) => m.recipient), ['a@example.org', 'deja@example.org']);
  });

  test('catégories : suppression refusée tant qu’il reste des sous-catégories', () => {
    const { ctx, tool, admin } = makeWorld();
    const elec = createCategory(ctx, { parentId: null, name: 'Électricité' });
    const mesure = createCategory(ctx, { parentId: elec.id, name: 'Mesure' });
    updateTool(ctx, admin.id, tool, { categoryIds: [elec.id, mesure.id, mesure.id] });
    assert.deepEqual(getAdminTool(ctx, tool).categoryIds.sort(), [elec.id, mesure.id].sort());
    expectError(() => updateCategory(ctx, elec.id, { parentId: mesure.id }), 'cycle');
    expectError(() => deleteCategory(ctx, elec.id), 'has_children');
    deleteCategory(ctx, mesure.id);
    assert.deepEqual(getAdminTool(ctx, tool).categoryIds, [elec.id]);
  });

  test('statuts : un seul par défaut, jamais zéro', () => {
    const { ctx, statusId, tool, admin } = makeWorld();
    const ok = statusId('Bon état');
    const hs = statusId('Hors service');
    assert.equal(listStatuses(ctx).filter((s) => s.isDefault).length, 1);
    expectError(() => updateStatus(ctx, ok, { isDefault: false }), 'is_default');
    expectError(() => archiveStatus(ctx, ok), 'is_default');
    updateStatus(ctx, hs, { isDefault: true });
    assert.deepEqual(listStatuses(ctx).filter((s) => s.isDefault).map((s) => s.id), [hs]);
    // Le statut « Bon état » est encore porté par la pince.
    expectError(() => archiveStatus(ctx, ok), 'in_use');
    updateTool(ctx, admin.id, tool, { statusId: hs });
    archiveStatus(ctx, ok);
    const extra = createStatus(ctx, { name: 'Prêté', color: 'blue', emailAlert: true });
    assert.equal(extra.isDefault, false);
  });
});

describe('fiches outils', () => {
  test('création, duplication, modification avec historique', () => {
    const { ctx, admin, tool, boardA, boardB } = makeWorld();
    const copies = duplicateTool(ctx, admin.id, tool, 3);
    assert.equal(copies.length, 3);
    assert.equal(new Set([getAdminTool(ctx, tool).code, ...copies.map((c) => c.code)]).size, 4, 'un code par fiche');
    assert.ok(copies.every((c) => c.name === 'Pince' && c.locationId === boardA && c.holderId === null));
    expectError(() => duplicateTool(ctx, admin.id, tool, 0), 'invalid');
    expectError(() => duplicateTool(ctx, admin.id, tool, 51), 'invalid');

    ctx.advance(MINUTE);
    const updated = updateTool(ctx, admin.id, tool, { name: ' Pince coupante ', description: 'neuve', locationId: boardB });
    assert.equal(updated.name, 'Pince coupante');
    assert.equal(updated.locationId, boardB);
    assert.equal(updated.locationSince, T0 + MINUTE);
    const types = getTimeline(ctx, tool).events.map((e) => e.type);
    assert.deepEqual(types, ['location_set', 'created']);
    expectError(() => createTool(ctx, admin.id, { name: 'X', locationId: 'inconnu' }), 'not_found');
  });

  test('archiver libère l’outil, annule son transfert et le retire du catalogue', () => {
    const { ctx, admin, alice, tool, boardB } = makeWorld();
    send(ctx, alice, { type: 'take', toolId: tool });
    send(ctx, alice, { type: 'transfer_request', toolId: tool, toLocationId: boardB, plannedDate: '2026-12-18', remark: '' });
    archiveTool(ctx, admin.id, tool);
    assert.equal(buildSnapshot(ctx).tools.length, 0);
    assert.equal(listTransfers(ctx).find((t) => t.toolId === tool)?.state, 'cancelled');
    const refused = send(ctx, alice, { type: 'take', toolId: tool });
    assert.deepEqual([refused.ok, !refused.ok && refused.reason], [false, 'tool_not_found']);
  });

  test('restaurer une fiche archivée', () => {
    const { ctx, admin, tool } = makeWorld();
    archiveTool(ctx, admin.id, tool);
    assert.equal(restoreTool(ctx, admin.id, tool).archivedAt, null);
    assert.equal(buildSnapshot(ctx).tools.length, 1);
  });

  test('photo : les fichiers partagés par des copies ne sont pas orphelins', () => {
    const { ctx, admin, tool } = makeWorld();
    assert.deepEqual(setToolPhoto(ctx, tool, { photo: 'a.webp', thumb: 'a-t.webp' }).orphans, []);
    const [copy] = duplicateTool(ctx, admin.id, tool, 1);
    assert.equal(copy?.photo, 'a.webp');
    assert.deepEqual(setToolPhoto(ctx, tool, { photo: 'b.webp', thumb: 'b-t.webp' }).orphans, [], 'la copie utilise encore a.webp');
    assert.deepEqual(setToolPhoto(ctx, copy?.id as Id, null).orphans.sort(), ['a-t.webp', 'a.webp']);
  });
});

describe('actions des techniciens', () => {
  test('prendre, reprendre, ranger : état et historique', () => {
    const { ctx, alice, bob, tool } = makeWorld();
    assert.deepEqual(send(ctx, alice, { id: '00000000-0000-4000-8000-000000000001', type: 'take', toolId: tool }), {
      id: '00000000-0000-4000-8000-000000000001',
      ok: true,
      noop: false,
    });
    assert.equal(getAdminTool(ctx, tool).holderId, alice.id);

    ctx.advance(MINUTE);
    send(ctx, bob, { type: 'take', toolId: tool });
    assert.equal(getAdminTool(ctx, tool).holderId, bob.id);

    ctx.advance(MINUTE);
    send(ctx, alice, { type: 'return', toolId: tool });
    assert.equal(getAdminTool(ctx, tool).holderId, null);

    const timeline = getTimeline(ctx, tool);
    assert.deepEqual(timeline.events.map((e) => [e.type, e.actorId, e.payload.fromHolderId ?? null]), [
      ['returned', alice.id, bob.id],
      ['taken', bob.id, alice.id],
      ['taken', alice.id, null],
      ['created', timeline.events.at(-1)?.actorId, null],
    ]);
    assert.equal(timeline.refs.users[bob.id], 'Bob');
  });

  test('une action renvoyée deux fois n’est appliquée qu’une fois', () => {
    const { ctx, alice, bob, tool } = makeWorld();
    const id = randomUUID();
    const first = send(ctx, alice, { id, type: 'take', toolId: tool });
    const rev = getRev(ctx);
    send(ctx, bob, { type: 'take', toolId: tool });
    // Renvoi de la même action après une coupure : même réponse, et Bob garde l'outil.
    assert.deepEqual(send(ctx, alice, { id, type: 'take', toolId: tool }), first);
    assert.equal(getAdminTool(ctx, tool).holderId, bob.id);
    assert.equal(getRev(ctx), rev + 1);
    // Un autre utilisateur ne peut pas réutiliser l'identifiant.
    assert.deepEqual(send(ctx, bob, { id, type: 'take', toolId: tool }), { id, ok: false, reason: 'invalid' });
  });

  test('action hors-ligne arrivée en retard : périmée si l’outil a bougé depuis', () => {
    const { ctx, alice, bob, tool } = makeWorld();
    const offlineAt = ctx.now();
    ctx.advance(10 * MINUTE);
    send(ctx, bob, { type: 'take', toolId: tool });
    ctx.advance(10 * MINUTE);
    // Alice retrouve du réseau : sa prise date d'avant celle de Bob.
    assert.deepEqual(send(ctx, alice, { id: randomUUID(), type: 'take', toolId: tool, occurredAt: offlineAt }).ok, false);
    assert.equal(getAdminTool(ctx, tool).holderId, bob.id);
    // Son rangement tardif est ignoré sans bruit.
    const late = send(ctx, alice, { type: 'return', toolId: tool, occurredAt: offlineAt });
    assert.deepEqual([late.ok, late.ok && late.noop], [true, true]);
    assert.equal(getAdminTool(ctx, tool).holderId, bob.id);
  });

  test('une action hors-ligne plus récente que l’état du serveur s’applique à sa date d’origine', () => {
    const { ctx, alice, tool } = makeWorld();
    ctx.advance(HOUR);
    const at = ctx.now() - 20 * MINUTE;
    send(ctx, alice, { type: 'take', toolId: tool, occurredAt: at });
    assert.equal(getAdminTool(ctx, tool).holderSince, at);
    const event = getTimeline(ctx, tool).events[0];
    assert.deepEqual([event?.occurredAt, event?.recordedAt], [at, ctx.now()]);
  });

  test('un geste ne peut pas être daté d’avant la création de la fiche', () => {
    const { ctx, alice, tool } = makeWorld();
    ctx.advance(HOUR);
    const createdAt = getAdminTool(ctx, tool).createdAt;
    send(ctx, alice, { type: 'comment', toolId: tool, text: 'antidaté', occurredAt: 0 });
    const events = getTimeline(ctx, tool).events;
    assert.deepEqual(events.map((e) => e.type), ['comment', 'created']);
    assert.equal(events[0]?.occurredAt, createdAt);
  });

  test('signalement de statut fait hors réseau puis dépassé : refusé, donc signalé à son auteur', () => {
    const { ctx, alice, bob, tool, statusId } = makeWorld();
    ctx.advance(HOUR);
    const offlineAt = ctx.now();
    ctx.advance(5 * MINUTE);
    send(ctx, bob, { type: 'status', toolId: tool, statusId: statusId('Révision non urgente') });
    ctx.advance(25 * MINUTE);
    const late = send(ctx, alice, { type: 'status', toolId: tool, statusId: statusId('Hors service'), occurredAt: offlineAt });
    assert.deepEqual([late.ok, !late.ok && late.reason], [false, 'stale']);
    assert.equal(getAdminTool(ctx, tool).statusId, statusId('Révision non urgente'));
  });

  test('un geste daté du futur est ramené à maintenant', () => {
    const { ctx, alice, tool } = makeWorld();
    send(ctx, alice, { type: 'take', toolId: tool, occurredAt: ctx.now() + DAY });
    assert.equal(getAdminTool(ctx, tool).holderSince, ctx.now());
  });

  test('dépôt sur un autre site : lieu changé, outil libéré, alerte aux deux sites', () => {
    const { ctx, alice, tool, siteA, siteB, boardA, boardB } = makeWorld();
    addAlertRecipient(ctx, { alertType: 'location_changed', siteId: siteA, email: 'a@example.org' });
    addAlertRecipient(ctx, { alertType: 'location_changed', siteId: siteB, email: 'b@example.org' });
    addAlertRecipient(ctx, { alertType: 'location_changed', siteId: null, email: 'tous@example.org' });
    addAlertRecipient(ctx, { alertType: 'status_changed', siteId: null, email: 'statuts@example.org' });

    send(ctx, alice, { type: 'take', toolId: tool });
    ctx.advance(MINUTE);
    assert.equal(send(ctx, alice, { type: 'deposit', toolId: tool, locationId: boardB }).ok, true);

    const after = getAdminTool(ctx, tool);
    assert.deepEqual([after.holderId, after.locationId], [null, boardB]);
    const sent = emails(ctx);
    assert.deepEqual(sent.map((m) => m.recipient), ['a@example.org', 'b@example.org', 'tous@example.org']);
    assert.ok(sent[0]?.body.includes('Site A › Tableau 1') && sent[0]?.body.includes('Site B › Tableau 1'));
    assert.ok(sent[0]?.body.includes(`https://outils.test/t/${after.code}`));

    // Déposer là où il est déjà ne prévient personne.
    send(ctx, alice, { type: 'deposit', toolId: tool, locationId: boardB });
    assert.equal(emails(ctx).length, 3);
    assert.deepEqual(send(ctx, alice, { type: 'deposit', toolId: tool, locationId: 'inconnu' }).ok, false);
    void boardA;
  });

  test('statut : alerte seulement pour les statuts cochés, au site de l’outil', () => {
    const { ctx, alice, tool, siteA, siteB, statusId } = makeWorld();
    addAlertRecipient(ctx, { alertType: 'status_changed', siteId: siteA, email: 'a@example.org' });
    addAlertRecipient(ctx, { alertType: 'status_changed', siteId: siteB, email: 'b@example.org' });

    send(ctx, alice, { type: 'status', toolId: tool, statusId: statusId('Révision non urgente') });
    assert.equal(emails(ctx).length, 0);
    ctx.advance(MINUTE);
    send(ctx, alice, { type: 'status', toolId: tool, statusId: statusId('Hors service') });
    const sent = emails(ctx);
    assert.deepEqual(sent.map((m) => m.recipient), ['a@example.org']);
    assert.ok(sent[0]?.subject.includes('Hors service'));
    assert.ok(sent[0]?.body.includes('Révision non urgente'));
    assert.equal(getAdminTool(ctx, tool).statusId, statusId('Hors service'));
  });

  test('commentaire avec émojis, et sujet de mail sans retour à la ligne', () => {
    const { ctx, alice, admin, tool, boardB } = makeWorld();
    assert.equal(send(ctx, alice, { type: 'comment', toolId: tool, text: '  👍 mâchoire à resserrer  ' }).ok, true);
    assert.equal(getTimeline(ctx, tool).events[0]?.payload.text, '👍 mâchoire à resserrer');
    assert.deepEqual(send(ctx, alice, { type: 'comment', toolId: tool, text: '   ' }).ok, false);

    addAlertRecipient(ctx, { alertType: 'transfer_requested', siteId: null, email: 'g@example.org' });
    const sneaky = createTool(ctx, admin.id, { name: 'Pince\r\nBcc: pirate@example.org', locationId: boardB });
    send(ctx, alice, { type: 'transfer_request', toolId: sneaky.id, toLocationId: getAdminTool(ctx, tool).locationId, plannedDate: '2026-12-18', remark: '' });
    assert.ok(!/[\r\n]/.test(emails(ctx).at(-1)?.subject ?? '\n'));
  });

  test('actions malformées : refusées une par une, sans bloquer les suivantes', () => {
    const { ctx, alice, tool } = makeWorld();
    const goodId = randomUUID();
    const badId = randomUUID();
    const { results } = applyActions(ctx, alice, {
      actions: [
        { id: badId, type: 'teleport', toolId: tool, occurredAt: ctx.now() },
        { id: 'pas-un-uuid', type: 'take', toolId: tool, occurredAt: ctx.now() },
        null,
        { id: randomUUID(), type: 'take', toolId: 'inconnu', occurredAt: ctx.now() },
        { id: goodId, type: 'take', toolId: tool, occurredAt: ctx.now() },
      ],
    });
    assert.deepEqual(
      results.map((r) => [r.id === badId ? 'bad' : r.id === goodId ? 'good' : 'other', r.ok, r.ok ? null : r.reason]),
      [
        ['bad', false, 'invalid'],
        ['other', false, 'tool_not_found'],
        ['good', true, null],
      ],
    );
  });
});

describe('actions : pannes et identifiants en double', () => {
  test('un identifiant déjà pris par autre chose est refusé pour de bon, sans gêner la suite', () => {
    const { ctx, alice, tool } = makeWorld();
    const existingEvent = getTimeline(ctx, tool).events[0]?.id as Id;
    const good = randomUUID();
    const { results } = applyActions(ctx, alice, {
      actions: [
        { id: existingEvent, type: 'take', toolId: tool, occurredAt: ctx.now() },
        { id: good, type: 'comment', toolId: tool, text: 'ok', occurredAt: ctx.now() },
      ],
    });
    assert.deepEqual(results.map((r) => [r.id, r.ok]), [[existingEvent, false], [good, true]]);
    assert.equal(getAdminTool(ctx, tool).holderId, null, 'la prise fautive a été annulée entièrement');
  });

  test('panne passagère du serveur : aucune réponse, rien d’appliqué, et le renvoi passe', () => {
    const { ctx, alice, tool } = makeWorld();
    const ids = [randomUUID(), randomUUID()];
    const batch = {
      actions: [
        { id: ids[0], type: 'take', toolId: tool, occurredAt: ctx.now() },
        { id: ids[1], type: 'comment', toolId: tool, text: 'après', occurredAt: ctx.now() },
      ],
    };

    // Le disque refuse une écriture au milieu de la première action.
    const realRun = ctx.db.run.bind(ctx.db);
    let failures = 1;
    ctx.db.run = (sql, ...params) => {
      if (failures > 0 && sql.includes('INSERT INTO processed_actions')) {
        failures -= 1;
        throw new Error('disk I/O error');
      }
      return realRun(sql, ...params);
    };
    const originalError = console.error;
    console.error = () => undefined;
    const first = applyActions(ctx, alice, batch);
    console.error = originalError;

    assert.deepEqual(first.results, [], 'ni acceptée ni refusée : le téléphone garde tout');
    assert.equal(getAdminTool(ctx, tool).holderId, null);
    assert.equal(getTimeline(ctx, tool).events.length, 1);

    const second = applyActions(ctx, alice, batch);
    assert.deepEqual(second.results.map((r) => r.ok), [true, true]);
    assert.equal(getAdminTool(ctx, tool).holderId, alice.id);
  });
});

describe('alertes déclenchées depuis l’administration', () => {
  test('statut et lieu modifiés par un admin préviennent comme le ferait un technicien', () => {
    const { ctx, admin, tool, siteA, siteB, boardB, statusId } = makeWorld();
    addAlertRecipient(ctx, { alertType: 'status_changed', siteId: siteA, email: 'a@example.org' });
    addAlertRecipient(ctx, { alertType: 'location_changed', siteId: siteB, email: 'b@example.org' });

    updateTool(ctx, admin.id, tool, { name: 'Pince renommée' });
    assert.equal(emails(ctx).length, 0, 'un simple renommage ne prévient personne');

    updateTool(ctx, admin.id, tool, { statusId: statusId('Hors service') });
    assert.deepEqual(emails(ctx).map((m) => [m.recipient, m.kind]), [['a@example.org', 'status_changed']]);
    assert.ok(emails(ctx)[0]?.body.includes('Ada Admin'));

    updateTool(ctx, admin.id, tool, { locationId: boardB });
    assert.deepEqual(emails(ctx).at(-1) && [emails(ctx).at(-1)?.recipient, emails(ctx).at(-1)?.kind], ['b@example.org', 'location_changed']);
    updateTool(ctx, admin.id, tool, { statusId: statusId('Bon état') });
    assert.equal(emails(ctx).length, 2, 'retour à un statut sans alerte : pas de mail');
  });
});

describe('transferts', () => {
  function request(w: ReturnType<typeof makeWorld>, toolId: Id = w.tool): Id {
    const id = randomUUID();
    const result = send(w.ctx, w.alice, { id, type: 'transfer_request', toolId, toLocationId: w.boardB, plannedDate: '2026-12-18', remark: 'pour vendredi' });
    assert.equal(result.ok, true);
    return id;
  }

  test('demande : alerte aux sites de départ et d’arrivée, une seule demande en cours par outil', () => {
    const w = makeWorld();
    addAlertRecipient(w.ctx, { alertType: 'transfer_requested', siteId: w.siteB, email: 'b@example.org' });
    const id = request(w);

    const mail = emails(w.ctx).at(-1);
    assert.equal(mail?.recipient, 'b@example.org');
    assert.ok(mail?.body.includes('18/12/2026') && mail.body.includes('pour vendredi') && mail.body.includes('/admin/transfers'));

    const snapshot = buildSnapshot(w.ctx);
    assert.deepEqual(snapshot.transfers.map((t) => [t.id, t.state, t.fromLocationId, t.toLocationId]), [[id, 'requested', w.boardA, w.boardB]]);

    const again = send(w.ctx, w.bob, { type: 'transfer_request', toolId: w.tool, toLocationId: w.boardB, plannedDate: '2026-12-19', remark: '' });
    assert.deepEqual([again.ok, !again.ok && again.reason], [false, 'transfer_exists']);
    const same = send(w.ctx, w.bob, { type: 'transfer_request', toolId: createTool(w.ctx, w.admin.id, { name: 'Y', locationId: w.boardB }).id, toLocationId: w.boardB, plannedDate: '2026-12-19', remark: '' });
    assert.deepEqual([same.ok, !same.ok && same.reason], [false, 'same_location']);
  });

  test('cycle complet : validé (date modifiée), en route, arrivé', () => {
    const w = makeWorld();
    const { ctx, admin, alice, tool } = w;
    const id = request(w);
    send(ctx, alice, { type: 'take', toolId: tool });

    assert.equal(applyTransferOp(ctx, admin, [id], { type: 'approve', plannedDate: '2026-12-17' })[0]?.state, 'approved');
    assert.equal(listTransfers(ctx)[0]?.plannedDate, '2026-12-17');
    expectError(() => applyTransferOp(ctx, admin, [id], { type: 'approve' }), 'invalid_transition');
    assert.equal(applyTransferOp(ctx, admin, [id], { type: 'reschedule', plannedDate: '2026-12-16' })[0]?.plannedDate, '2026-12-16');
    assert.equal(applyTransferOp(ctx, admin, [id], { type: 'start' })[0]?.state, 'in_transit');
    // Tant qu'il n'est pas déclaré arrivé, l'outil n'a pas changé de lieu.
    assert.equal(getAdminTool(ctx, tool).locationId, w.boardA);
    assert.equal(buildSnapshot(ctx).transfers[0]?.state, 'in_transit');

    ctx.advance(MINUTE);
    assert.equal(applyTransferOp(ctx, admin, [id], { type: 'complete' })[0]?.state, 'done');
    const after = getAdminTool(ctx, tool);
    assert.deepEqual([after.locationId, after.holderId, after.locationSince], [w.boardB, null, ctx.now()]);
    assert.equal(buildSnapshot(ctx).transfers.length, 0);
    expectError(() => applyTransferOp(ctx, admin, [id], { type: 'cancel' }), 'invalid_transition');

    const types = getTimeline(ctx, tool).events.map((e) => e.type);
    assert.deepEqual(types.slice(0, 4), ['transfer_done', 'transfer_started', 'transfer_rescheduled', 'transfer_approved']);
    // Un nouveau transfert redevient possible (retour vers le site d'origine).
    const back = send(ctx, alice, { type: 'transfer_request', toolId: tool, toLocationId: w.boardA, plannedDate: '2026-12-22', remark: '' });
    assert.equal(back.ok, true);
  });

  test('traitement groupé : les transferts déjà avancés sont laissés tels quels', () => {
    const w = makeWorld();
    const { ctx, admin } = w;
    const second = createTool(ctx, admin.id, { name: 'Foreuse', locationId: w.boardA }).id;
    const a = request(w);
    const b = request(w, second);
    applyTransferOp(ctx, admin, [a], { type: 'start' });
    const states = applyTransferOp(ctx, admin, [a, b, b], { type: 'approve' }).map((t) => t.state);
    assert.deepEqual(states, ['in_transit', 'approved']);
    expectError(() => applyTransferOp(ctx, admin, [a], { type: 'reschedule', plannedDate: '18/12/2026' }), 'invalid');
    expectError(() => applyTransferOp(ctx, admin, ['inconnu'], { type: 'cancel' }), 'not_found');
    applyTransferOp(ctx, admin, [a, b], { type: 'cancel' });
    assert.ok(listTransfers(ctx, { from: '2026-12-01', to: '2026-12-31' }).every((t) => t.state === 'cancelled'));
    assert.equal(listTransfers(ctx, { from: '2027-01-01', to: '2027-01-31' }).length, 0);
  });

  test('un lieu visé par un transfert en cours ne peut pas être archivé', () => {
    const w = makeWorld();
    request(w);
    expectError(() => archiveLocation(w.ctx, w.boardB), 'in_use');
  });
});

describe('catalogue synchronisé', () => {
  test('la révision avance à chaque changement et « inchangé » évite de tout renvoyer', () => {
    const { ctx, alice, tool } = makeWorld();
    const first = buildSnapshot(ctx);
    const known = { rev: first.rev, epoch: first.epoch };
    assert.deepEqual(getSync(ctx, known), { unchanged: true, rev: first.rev, serverTime: ctx.now() });
    // Même numéro de révision mais catalogue venu d'un autre démarrage du serveur (redémarrage,
    // restauration d'une sauvegarde) : il est renvoyé en entier.
    assert.ok(!('unchanged' in getSync(ctx, { rev: first.rev, epoch: 'avant-restauration' })));
    send(ctx, alice, { type: 'take', toolId: tool });
    const next = getSync(ctx, known);
    assert.ok(!('unchanged' in next) && next.rev > first.rev);
    assert.ok(!('unchanged' in getSync(ctx, null)));
    // Ranger un outil déjà rangé ne change que l'horodatage : la révision avance quand même.
    send(ctx, alice, { type: 'return', toolId: tool });
    const rev = getRev(ctx);
    ctx.advance(MINUTE);
    send(ctx, alice, { type: 'return', toolId: tool });
    assert.equal(getRev(ctx), rev + 1);
    // Reprendre un outil qu'on a déjà : rien ne change du tout.
    send(ctx, alice, { type: 'take', toolId: tool });
    const held = getRev(ctx);
    send(ctx, alice, { type: 'take', toolId: tool });
    assert.equal(getRev(ctx), held);
  });

  test('le catalogue ne contient ni archives ni données privées', () => {
    const { ctx, admin, alice, tool } = makeWorld();
    const hidden = createTool(ctx, admin.id, { name: 'Vieille scie', locationId: getAdminTool(ctx, tool).locationId });
    archiveTool(ctx, admin.id, hidden.id);
    const disabled = addUser(ctx, 'Ancien');
    updateUser(ctx, admin.id, disabled.id, { status: 'disabled' });
    const snapshot = buildSnapshot(ctx);
    assert.deepEqual(snapshot.tools.map((t) => t.name), ['Pince']);
    assert.deepEqual(Object.keys(snapshot.users[0] ?? {}).sort(), ['id', 'name']);
    assert.ok(!snapshot.users.some((u) => u.id === disabled.id));
    assert.ok(!JSON.stringify(snapshot).includes(alice.email));
  });

  test('un compte désactivé reste visible tant qu’il détient un outil', () => {
    const { ctx, admin, bob, tool } = makeWorld();
    send(ctx, bob, { type: 'take', toolId: tool });
    updateUser(ctx, admin.id, bob.id, { status: 'disabled' });
    assert.ok(buildSnapshot(ctx).users.some((u) => u.id === bob.id));
  });
});

describe('mails', () => {
  test('destinataires par type et par site, sans doublon', () => {
    const { ctx, siteA, boardA } = makeWorld();
    addAlertRecipient(ctx, { alertType: 'status_changed', siteId: siteA, email: 'X@example.org ' });
    addAlertRecipient(ctx, { alertType: 'status_changed', siteId: siteA, email: 'x@example.org' });
    addAlertRecipient(ctx, { alertType: 'status_changed', siteId: null, email: 'x@example.org' });
    assert.deepEqual(alertRecipients(ctx, 'status_changed', [siteA, null]), ['x@example.org']);
    assert.deepEqual(alertRecipients(ctx, 'transfer_requested', [siteA]), []);
    // Une alerte se règle par site (lieu racine), pas par zone.
    expectError(() => addAlertRecipient(ctx, { alertType: 'status_changed', siteId: boardA, email: 'y@example.org' }), 'invalid');
  });

  test('file d’envoi : reprise après échec, lien secret retiré après envoi réel', async () => {
    const { ctx, alice } = makeWorld();
    requestPasswordReset(ctx, alice.email);
    let fail = true;
    const outbox: string[] = [];
    const transport = {
      real: true,
      send: async (mail: { to: string }): Promise<void> => {
        if (fail) throw new Error('SMTP indisponible');
        outbox.push(mail.to);
      },
    };
    assert.equal(await processEmailQueue(ctx, transport), 0);
    assert.equal(listEmails(ctx)[0]?.lastError, 'SMTP indisponible');
    fail = false;
    assert.equal(await processEmailQueue(ctx, transport), 0, 'pas de nouvel essai immédiat');
    ctx.advance(5 * MINUTE);
    assert.equal(await processEmailQueue(ctx, transport), 1);
    assert.deepEqual(outbox, [alice.email]);
    const stored = listEmails(ctx)[0];
    assert.ok(stored?.sentAt !== null && !stored?.body.includes('/reset/'));
    assert.equal(await processEmailQueue(ctx, transport), 0);
  });

  test('avec un vrai SMTP, un admin ne voit jamais le lien personnel d’un autre, même avant l’envoi', async () => {
    const { ctx, alice } = makeWorld();
    requestPasswordReset(ctx, alice.email);
    assert.ok(listEmails(ctx, 100, false)[0]?.body.includes('/reset/'), 'mode démo : visible');
    assert.ok(!listEmails(ctx, 100, true)[0]?.body.includes('/reset/'), 'SMTP réel : masqué dès la mise en file');

    // Envoi qui échoue jusqu'à l'abandon : le lien est alors retiré de la base elle-même.
    const failing = { real: true, send: async (): Promise<void> => Promise.reject(new Error('refusé')) };
    for (let i = 0; i < 12; i++) {
      await processEmailQueue(ctx, failing);
      ctx.advance(7 * HOUR);
    }
    const row = ctx.db.get<{ body: string; attempts: number }>('SELECT body, attempts FROM emails');
    assert.equal(row?.attempts, 10);
    assert.ok(!row?.body.includes('/reset/'));
  });

  test('en mode démo (sans SMTP), le lien reste consultable par l’admin', async () => {
    const { ctx, alice } = makeWorld();
    requestPasswordReset(ctx, alice.email);
    await processEmailQueue(ctx, { real: false, send: async () => undefined });
    assert.ok(listEmails(ctx)[0]?.body.includes('/reset/'));
  });
});

describe('limites d’essais', () => {
  test('fenêtre, remise à zéro, consultation sans comptage', async () => {
    const { RateLimiter } = await import('../../src/server/ratelimit.ts');
    let now = 0;
    const limiter = new RateLimiter(2, 1000, () => now);
    assert.deepEqual([limiter.hit('a'), limiter.hit('a'), limiter.hit('a')], [true, true, false]);
    assert.equal(limiter.allowed('a'), false);
    assert.equal(limiter.allowed('b'), true);
    assert.equal(limiter.hit('b'), true, 'chaque clé a son propre compteur');
    now = 1001;
    assert.equal(limiter.allowed('a'), true);
    assert.equal(limiter.hit('a'), true);
    limiter.reset('a');
    assert.deepEqual([limiter.hit('a'), limiter.hit('a')], [true, true]);
  });

  test('la table reste bornée face à des clés toujours nouvelles', async () => {
    const { RateLimiter } = await import('../../src/server/ratelimit.ts');
    let now = 0;
    const limiter = new RateLimiter(5, 60_000, () => now);
    for (let i = 0; i < 60_000; i++) {
      now += 1;
      limiter.hit(`cle-${i}`);
    }
    assert.ok(limiter.size <= 21_000, `${limiter.size} entrées`);
  });

  test('clé d’adresse : IPv4 telle quelle, IPv6 par préfixe /64', async () => {
    const { addressKey } = await import('../../src/server/ratelimit.ts');
    assert.equal(addressKey('203.0.113.9'), '203.0.113.9');
    assert.equal(addressKey('::ffff:203.0.113.9'), '203.0.113.9');
    assert.equal(addressKey('2001:db8:1:2::1'), '2001:db8:1:2::/64');
    assert.equal(addressKey('2001:0DB8:0001:0002:aaaa:bbbb:cccc:dddd'), '2001:db8:1:2::/64');
    assert.equal(addressKey('[2001:db8:1:2:3:4:5:6]'), '2001:db8:1:2::/64');
    assert.notEqual(addressKey('2001:db8:1:3::1'), addressKey('2001:db8:1:2::1'));
    assert.equal(addressKey('::1'), '0:0:0:0::/64');
    assert.equal(addressKey('fe80::1%eth0'), 'fe80:0:0:0::/64');
    assert.equal(addressKey('unknown'), 'unknown');
    // Port d'origine ajouté par certains proxys : même clé d'une connexion à l'autre.
    assert.equal(addressKey('203.0.113.7:51234'), '203.0.113.7');
    assert.equal(addressKey('[2001:db8:1:2::9]:51234'), '2001:db8:1:2::/64');
  });
});

describe('configuration', () => {
  test('TRUST_PROXY : modes reconnus, valeur inconnue refusée', async () => {
    const { loadConfig } = await import('../../src/server/config.ts');
    assert.equal(loadConfig({}).trustProxy, 'none');
    assert.equal(loadConfig({ TRUST_PROXY: '0' }).trustProxy, 'none');
    assert.equal(loadConfig({ TRUST_PROXY: 'cloudflare' }).trustProxy, 'cloudflare');
    assert.equal(loadConfig({ TRUST_PROXY: '1' }).trustProxy, 'forwarded');
    assert.throws(() => loadConfig({ TRUST_PROXY: 'nginx' }));
    assert.throws(() => loadConfig({ PUBLIC_URL: 'https://exemple.org/outils' }));
    assert.equal(loadConfig({ PUBLIC_URL: 'https://exemple.org/' }).cookieSecure, true);
  });

  test('une variable laissée vide vaut « non réglée »', async () => {
    const { loadConfig } = await import('../../src/server/config.ts');
    const config = loadConfig({ WEB_DIR: '', DATA_DIR: '  ', MAIL_FROM: '', HOST: '', PUBLIC_URL: '', APP_NAME: ' ' });
    assert.ok(config.webDir.endsWith('/dist/web'), config.webDir);
    assert.ok(config.dataDir.endsWith('/data'), config.dataDir);
    assert.equal(config.mailFrom, 'Outils <no-reply@localhost>');
    assert.equal(config.host, '0.0.0.0');
    assert.equal(config.publicUrl, 'http://localhost:8787');
    assert.equal(loadConfig({ ADMIN_EMAIL: 'admin@example.org', ADMIN_PASSWORD: ' espaces gardés ' }).bootstrapAdmin?.password, ' espaces gardés ');
  });

  test('un interrupteur mal tapé arrête le démarrage au lieu de couper une protection', async () => {
    const { loadConfig } = await import('../../src/server/config.ts');
    assert.equal(loadConfig({ RATE_LIMIT: ' TRUE ' }).rateLimit, true);
    assert.equal(loadConfig({ RATE_LIMIT: '0' }).rateLimit, false);
    assert.throws(() => loadConfig({ RATE_LIMIT: 'enabled' }));
    assert.throws(() => loadConfig({ PUBLIC_URL: 'https://exemple.org', COOKIE_SECURE: 'oui' }));
  });

  test('compte admin initial : adresse et mot de passe doivent être utilisables à la connexion', async () => {
    const { loadConfig } = await import('../../src/server/config.ts');
    assert.equal(loadConfig({ ADMIN_EMAIL: ' Admin@Example.org ', ADMIN_PASSWORD: 'motdepasse1' }).bootstrapAdmin?.email, 'admin@example.org');
    assert.throws(() => loadConfig({ ADMIN_EMAIL: 'admin@localhost', ADMIN_PASSWORD: 'motdepasse1' }), /ADMIN_EMAIL/);
    assert.throws(() => loadConfig({ ADMIN_EMAIL: 'admin@example.org', ADMIN_PASSWORD: 'court' }), /ADMIN_PASSWORD/);
    assert.throws(() => loadConfig({ ADMIN_EMAIL: 'admin@example.org', ADMIN_PASSWORD: 'x'.repeat(201) }), /ADMIN_PASSWORD/);
    assert.equal(loadConfig({ ADMIN_EMAIL: 'admin@example.org' }).bootstrapAdmin, null);
  });
});

describe('premier démarrage', () => {
  test('compte admin initial et données de démo', async () => {
    const ctx = makeCtx({
      bootstrapAdmin: { email: 'admin@example.org', password: 'motdepasse1', name: 'Admin' },
      seedDemo: true,
      demoPassword: 'demo-secret',
      // Toujours le fichier public : le test ne doit pas dépendre d'un seed/local.json présent ou non.
      seedFile: DEMO_SEED,
    });
    await bootstrap(ctx);
    await bootstrap(ctx);

    const snapshot = buildSnapshot(ctx);
    assert.equal(snapshot.statuses.length, 4);
    assert.ok(snapshot.tools.length > 50, `${snapshot.tools.length} outils`);
    assert.ok(snapshot.locations.length >= 10);
    assert.equal(new Set(snapshot.tools.map((t) => t.code)).size, snapshot.tools.length);
    assert.ok(snapshot.tools.every((t) => t.categoryIds.length > 0));
    assert.ok(await login(ctx, 'admin@example.org', 'motdepasse1'));
    assert.ok(await login(ctx, 'camille@example.org', 'demo-secret'));
    assert.equal(listUsers(ctx).filter((u) => u.role === 'admin').length, 2);
  });

  test('variables admin réglées après coup, alors qu’une demande de compte existe déjà : l’admin est quand même créé', async () => {
    const warn = console.warn;
    console.warn = () => undefined;
    const ctx = makeCtx();
    await bootstrap(ctx);
    register(ctx, { name: 'Visiteur', email: 'visiteur@example.org', locale: 'fr' });
    register(ctx, { name: 'Futur admin', email: 'admin@example.org', locale: 'fr' });
    assert.equal(listUsers(ctx).filter((u) => u.role === 'admin').length, 0);

    // Redémarrage avec les variables : un admin apparaît, sur le compte existant qui porte cette adresse.
    ctx.config.bootstrapAdmin = { email: 'admin@example.org', password: 'motdepasse1', name: 'Admin' };
    await bootstrap(ctx);
    console.warn = warn;
    const admin = listUsers(ctx).find((u) => u.email === 'admin@example.org');
    assert.deepEqual([admin?.role, admin?.status], ['admin', 'active']);
    assert.ok(await login(ctx, 'admin@example.org', 'motdepasse1'));
    assert.equal(listUsers(ctx).length, 2);
    // Un second redémarrage ne touche plus à rien (le mot de passe a pu être changé entre-temps).
    ctx.config.bootstrapAdmin = { email: 'admin@example.org', password: 'un-autre-mot-de-passe', name: 'Admin' };
    await bootstrap(ctx);
    assert.ok(await login(ctx, 'admin@example.org', 'motdepasse1'));
  });

  test('sans mot de passe de démo, aucun compte de démo n’est créé', async () => {
    const ctx = makeCtx({
      bootstrapAdmin: { email: 'admin@example.org', password: 'motdepasse1', name: 'Admin' },
      seedDemo: true,
      seedFile: DEMO_SEED,
    });
    await bootstrap(ctx);
    assert.equal(listUsers(ctx).length, 1);
  });
});
