// Le moteur de synchro du téléphone, branché sur les vrais services du serveur (sans HTTP) :
// on y vérifie le comportement hors-ligne de bout en bout.

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describe, test } from 'node:test';

import type { Me } from '../../src/shared/types.ts';
import { applyActions } from '../../src/server/services/actions.ts';
import { getSync, getTimeline } from '../../src/server/services/snapshot.ts';
import { getAdminTool } from '../../src/server/services/tools.ts';
import { AuthError, NetworkError, SyncEngine } from '../../src/web/sync/engine.ts';
import type { Persisted, Store, Transport } from '../../src/web/sync/engine.ts';
import { makeWorld, MINUTE } from './helpers.ts';
import type { World } from './helpers.ts';

interface Net {
  online: boolean;
  auth: boolean;
  /** Le serveur traite l'envoi mais la réponse se perd en route. */
  dropPushResponse: boolean;
  failPull: boolean;
  pushes: number;
  duringPull: (() => void) | null;
}

interface MemoryStore extends Store {
  data: Persisted | null;
  /** Simule un stockage qui ne répond plus du tout (ni succès ni erreur). */
  hang: boolean;
  /** Simule un stockage qui ne répond pas (lecture) ou qui est plein (écriture). */
  failLoads: number;
  failWrites: boolean;
}

function memoryStore(): MemoryStore {
  const never = new Promise<never>(() => undefined);
  const store: MemoryStore = {
    data: null,
    hang: false,
    failLoads: 0,
    failWrites: false,
    async load() {
      if (store.hang) return never;
      if (store.failLoads > 0) {
        store.failLoads -= 1;
        throw new Error('stockage illisible');
      }
      return store.data ? structuredClone(store.data) : null;
    },
    async update(merge) {
      if (store.hang) return never;
      if (store.failWrites) throw new Error('stockage plein');
      store.data = structuredClone(merge(store.data ? structuredClone(store.data) : null));
    },
  };
  return store;
}

function phone(w: World, me: Me, options: { store?: MemoryStore; skew?: number | (() => number); storageTimeoutMs?: number } = {}) {
  const net: Net = { online: true, auth: true, dropPushResponse: false, failPull: false, pushes: 0, duringPull: null };
  const transport: Transport = {
    async pull(known) {
      if (!net.online || net.failPull) throw new NetworkError('hors réseau');
      if (!net.auth) throw new AuthError('session expirée');
      net.duringPull?.();
      return structuredClone(getSync(w.ctx, known));
    },
    async push(batch) {
      if (!net.online) throw new NetworkError('hors réseau');
      if (!net.auth) throw new AuthError('session expirée');
      net.pushes += 1;
      const response = applyActions(w.ctx, me, structuredClone(batch));
      if (net.dropPushResponse) {
        net.dropPushResponse = false;
        throw new NetworkError('réponse perdue');
      }
      return response;
    },
  };
  const store = options.store ?? memoryStore();
  const engine = new SyncEngine({
    transport,
    store,
    userId: me.id,
    now: () => w.ctx.now() + (typeof options.skew === 'function' ? options.skew() : (options.skew ?? 0)),
    uuid: () => randomUUID(),
    storageTimeoutMs: options.storageTimeoutMs,
  });
  return { engine, net, store };
}

async function ready(w: World, me: Me, options: Parameters<typeof phone>[2] = {}) {
  const p = phone(w, me, options);
  await p.engine.init();
  await p.engine.sync();
  return p;
}

const holder = (p: { engine: SyncEngine }, toolId: string): string | null | undefined =>
  p.engine.getState().view?.toolsById.get(toolId)?.holderId;

describe('moteur de synchro', () => {
  test('premier chargement, puis redémarrage sans réseau : le catalogue reste consultable', async () => {
    const w = makeWorld();
    const first = await ready(w, w.alice);
    assert.equal(first.engine.getState().status, 'idle');
    assert.equal(first.engine.getState().view?.tools.length, 1);
    await first.engine.flushed();

    const second = phone(w, w.alice, { store: first.store });
    second.net.online = false;
    await second.engine.init();
    assert.equal(second.engine.getState().view?.tools[0]?.name, 'Pince');
    await second.engine.sync();
    assert.equal(second.engine.getState().status, 'offline');
    assert.equal(second.engine.getState().view?.tools.length, 1);
  });

  test('en ligne : le geste s’affiche tout de suite puis est confirmé', async () => {
    const w = makeWorld();
    const p = await ready(w, w.alice);
    let notified = 0;
    const unsubscribe = p.engine.subscribe(() => {
      notified += 1;
    });

    p.engine.enqueue({ type: 'take', toolId: w.tool });
    assert.equal(holder(p, w.tool), w.alice.id, 'affichage immédiat');
    assert.ok(p.engine.getState().view?.pendingToolIds.has(w.tool));

    await p.engine.sync();
    unsubscribe();
    assert.ok(notified > 0);
    assert.equal(getAdminTool(w.ctx, w.tool).holderId, w.alice.id);
    assert.equal(p.engine.getState().outbox.length, 0);
    assert.equal(holder(p, w.tool), w.alice.id);
    assert.equal(p.engine.getState().view?.pendingToolIds.size, 0);
  });

  test('hors réseau : la file survit à un redémarrage et part dans l’ordre, aux heures d’origine', async () => {
    const w = makeWorld();
    const p = await ready(w, w.alice);
    p.net.online = false;

    const takenAt = w.ctx.now();
    p.engine.enqueue({ type: 'take', toolId: w.tool });
    w.ctx.advance(30 * MINUTE);
    p.engine.enqueue({ type: 'deposit', toolId: w.tool, locationId: w.boardB });
    p.engine.enqueue({ type: 'comment', toolId: w.tool, text: 'laissé sur l’étagère 🔧' });
    await p.engine.sync();

    assert.equal(p.engine.getState().status, 'offline');
    assert.equal(p.engine.pendingCount(), 3);
    assert.equal(p.engine.getState().view?.toolsById.get(w.tool)?.locationId, w.boardB);
    assert.equal(getAdminTool(w.ctx, w.tool).holderId, null, 'le serveur ne sait encore rien');
    await p.engine.flushed();

    // L'application est fermée puis rouverte, toujours hors réseau.
    const reopened = phone(w, w.alice, { store: p.store });
    reopened.net.online = false;
    await reopened.engine.init();
    assert.equal(reopened.engine.pendingCount(), 3);
    assert.equal(reopened.engine.getState().view?.toolsById.get(w.tool)?.locationId, w.boardB);

    w.ctx.advance(2 * 60 * MINUTE);
    reopened.net.online = true;
    await reopened.engine.sync();

    assert.equal(reopened.engine.pendingCount(), 0);
    assert.equal(reopened.engine.getState().issues.length, 0);
    const tool = getAdminTool(w.ctx, w.tool);
    assert.deepEqual([tool.holderId, tool.locationId], [null, w.boardB]);
    const events = getTimeline(w.ctx, w.tool).events.filter((e) => e.type !== 'created');
    assert.deepEqual(events.map((e) => e.type), ['comment', 'deposited', 'taken']);
    assert.equal(events.at(-1)?.occurredAt, takenAt, 'la prise garde son heure réelle');
    assert.ok((events.at(-1)?.recordedAt ?? 0) > takenAt + 2 * 60 * MINUTE - 1);
  });

  test('conflit : une prise hors-ligne dépassée par un collègue est signalée, pas appliquée', async () => {
    const w = makeWorld();
    const alice = await ready(w, w.alice);
    const bob = await ready(w, w.bob);

    alice.net.online = false;
    alice.engine.enqueue({ type: 'take', toolId: w.tool });
    await alice.engine.sync();
    assert.equal(holder(alice, w.tool), w.alice.id);

    w.ctx.advance(10 * MINUTE);
    bob.engine.enqueue({ type: 'take', toolId: w.tool });
    await bob.engine.sync();

    w.ctx.advance(10 * MINUTE);
    alice.net.online = true;
    await alice.engine.sync();

    assert.equal(holder(alice, w.tool), w.bob.id, 'l’écran d’Alice montre la réalité');
    const issues = alice.engine.getState().issues;
    assert.deepEqual(issues.map((i) => [i.action.type, i.reason]), [['take', 'stale']]);
    alice.engine.dismissIssue(issues[0]?.action.id ?? '');
    assert.equal(alice.engine.getState().issues.length, 0);
  });

  test('réponse perdue après traitement : le renvoi ne rejoue pas l’action', async () => {
    const w = makeWorld();
    const p = await ready(w, w.alice);
    p.net.dropPushResponse = true;
    p.engine.enqueue({ type: 'take', toolId: w.tool });
    // Laisse la première tentative (lancée par enqueue) aller au bout : elle échoue côté téléphone.
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(p.engine.getState().status, 'offline');
    assert.equal(p.engine.pendingCount(), 1);
    assert.equal(getAdminTool(w.ctx, w.tool).holderId, w.alice.id, 'le serveur l’a pourtant traitée');

    await p.engine.sync();
    assert.equal(p.engine.getState().status, 'idle');
    assert.equal(p.engine.pendingCount(), 0);
    assert.equal(p.net.pushes, 2);
    assert.equal(getTimeline(w.ctx, w.tool).events.filter((e) => e.type === 'taken').length, 1);
  });

  test('une synchro redemandée pendant un échec est retentée (le réseau vient de revenir)', async () => {
    const w = makeWorld();
    const p = await ready(w, w.alice);
    p.net.online = false;
    p.engine.enqueue({ type: 'take', toolId: w.tool });
    // La tentative lancée par enqueue est encore en cours quand le réseau revient.
    p.net.online = true;
    await p.engine.sync();
    assert.equal(p.engine.pendingCount(), 0);
    assert.equal(getAdminTool(w.ctx, w.tool).holderId, w.alice.id);
  });

  test('entre la confirmation et le nouveau catalogue, l’écran ne revient pas en arrière', async () => {
    const w = makeWorld();
    const p = await ready(w, w.alice);
    p.net.failPull = true;
    p.engine.enqueue({ type: 'take', toolId: w.tool });
    await p.engine.sync();

    assert.equal(p.engine.pendingCount(), 0, 'confirmée par le serveur');
    assert.equal(p.engine.getState().outbox.length, 1, 'mais gardée en attendant le catalogue');
    assert.equal(holder(p, w.tool), w.alice.id);

    p.net.failPull = false;
    await p.engine.sync();
    assert.equal(p.engine.getState().outbox.length, 0);
    assert.equal(p.net.pushes, 1, 'pas de second envoi');
    assert.equal(holder(p, w.tool), w.alice.id);
  });

  test('un geste fait pendant la synchro part dans la foulée', async () => {
    const w = makeWorld();
    const p = await ready(w, w.alice);
    let injected = false;
    p.net.duringPull = () => {
      if (injected) return;
      injected = true;
      p.engine.enqueue({ type: 'return', toolId: w.tool });
    };
    p.engine.enqueue({ type: 'take', toolId: w.tool });
    await p.engine.sync();
    assert.equal(p.engine.pendingCount(), 0);
    assert.equal(getAdminTool(w.ctx, w.tool).holderId, null);
    assert.equal(holder(p, w.tool), null);
  });

  test('session expirée : la file est conservée', async () => {
    const w = makeWorld();
    const p = await ready(w, w.alice);
    p.net.auth = false;
    p.engine.enqueue({ type: 'take', toolId: w.tool });
    await p.engine.sync();
    assert.equal(p.engine.getState().status, 'auth');
    assert.equal(p.engine.pendingCount(), 1);
    p.net.auth = true;
    await p.engine.sync();
    assert.equal(getAdminTool(w.ctx, w.tool).holderId, w.alice.id);
  });

  test('horloge du téléphone déréglée : les gestes sont ramenés à l’heure du serveur', async () => {
    const w = makeWorld();
    const hourBehind = -60 * MINUTE;
    const p = await ready(w, w.alice, { skew: hourBehind });
    assert.equal(p.engine.getState().clock?.offset, -hourBehind);

    w.ctx.advance(MINUTE);
    const serverNow = w.ctx.now();
    p.engine.enqueue({ type: 'take', toolId: w.tool });
    const again = p.engine.enqueue({ type: 'return', toolId: w.tool });
    await p.engine.sync();

    const events = getTimeline(w.ctx, w.tool).events;
    assert.deepEqual(events.slice(0, 2).map((e) => e.type), ['returned', 'taken']);
    assert.equal(events[1]?.occurredAt, serverNow);
    assert.equal(again.occurredAt, serverNow + 1, 'deux gestes dans la même milliseconde restent ordonnés');
    assert.equal(getAdminTool(w.ctx, w.tool).holderId, null);
  });

  test('demande de transfert hors-ligne : visible localement, créée une seule fois côté serveur', async () => {
    const w = makeWorld();
    const p = await ready(w, w.alice);
    p.net.online = false;
    const request = p.engine.enqueue({ type: 'transfer_request', toolId: w.tool, toLocationId: w.boardB, plannedDate: '2026-12-18', remark: '' });
    assert.equal(p.engine.getState().view?.transferByTool.get(w.tool)?.state, 'requested');
    p.net.online = true;
    await p.engine.sync();
    const transfer = p.engine.getState().view?.transferByTool.get(w.tool);
    assert.deepEqual([transfer?.id, transfer?.state], [request.id, 'requested']);
    assert.equal(p.engine.getState().snapshot?.transfers.length, 1);
  });

  test('deux onglets ouverts : aucun n’efface les gestes de l’autre', async () => {
    const w = makeWorld();
    const second = (await import('../../src/server/services/tools.ts')).createTool(w.ctx, w.admin.id, { name: 'Foreuse', locationId: w.boardA }).id;
    const tab1 = await ready(w, w.alice);
    await tab1.engine.flushed();
    const tab2 = await ready(w, w.alice, { store: tab1.store });

    tab1.net.online = false;
    tab2.net.online = false;
    tab1.engine.enqueue({ type: 'take', toolId: w.tool });
    tab2.engine.enqueue({ type: 'take', toolId: second });
    await tab1.engine.sync();
    await tab2.engine.sync();
    await tab1.engine.flushed();
    await tab2.engine.flushed();
    assert.equal(tab1.store.data?.outbox.length, 2, 'les deux gestes sont sur l’appareil');

    // Le second onglet est fermé avant d'avoir pu envoyer : le premier reprend son geste.
    tab1.net.online = true;
    await tab1.engine.sync();
    await tab1.engine.flushed();
    assert.equal(getAdminTool(w.ctx, w.tool).holderId, w.alice.id);
    assert.equal(getAdminTool(w.ctx, second).holderId, w.alice.id);
    assert.equal(tab1.store.data?.outbox.length, 0);

    // Le second onglet, s'il est rouvert, ne ressuscite rien de durable : un renvoi est sans effet.
    tab2.net.online = true;
    await tab2.engine.sync();
    await tab2.engine.flushed();
    assert.equal(tab2.engine.pendingCount(), 0);
    assert.equal(tab1.store.data?.outbox.length, 0);
    assert.equal(getTimeline(w.ctx, second).events.filter((e) => e.type === 'taken').length, 1);
  });

  test('stockage illisible au démarrage : la file enregistrée n’est ni perdue ni écrasée', async () => {
    const w = makeWorld();
    const before = await ready(w, w.alice);
    before.net.online = false;
    before.engine.enqueue({ type: 'take', toolId: w.tool });
    await before.engine.sync();
    await before.engine.flushed();
    assert.equal(before.store.data?.outbox.length, 1);

    // Réouverture : le stockage ne répond pas pendant un moment (trois lectures de suite échouent).
    before.store.failLoads = 3;
    const reopened = phone(w, w.alice, { store: before.store });
    reopened.net.online = false;
    await reopened.engine.init();
    assert.equal(reopened.engine.getState().storageError, true);
    assert.equal(reopened.engine.pendingCount(), 0, 'la file n’a pas pu être lue');
    assert.equal(before.store.data?.outbox.length, 1, 'mais elle n’a pas été écrasée');

    // Un geste fait pendant la panne n'existe qu'en mémoire, et c'est signalé.
    reopened.engine.enqueue({ type: 'comment', toolId: w.tool, text: 'fait pendant la panne' });
    await reopened.engine.sync();
    await reopened.engine.flushed();
    assert.equal(before.store.failLoads, 0, 'les trois lectures en échec ont bien eu lieu');
    assert.equal(reopened.engine.getState().storageError, true);
    assert.equal(before.store.data?.outbox.length, 1, 'rien n’est écrit tant que la lecture n’a pas réussi');
    // Le stockage répond de nouveau, toujours hors réseau : le geste y est inscrit, à côté de l'ancien.
    await reopened.engine.sync();
    await reopened.engine.flushed();
    assert.equal(reopened.engine.getState().storageError, false);
    assert.deepEqual(before.store.data?.outbox.map((a) => a.type), ['take', 'comment']);

    // Au retour du réseau, tout part dans l'ordre.
    reopened.net.online = true;
    await reopened.engine.sync();
    await reopened.engine.flushed();
    assert.equal(reopened.engine.getState().storageError, false);
    assert.equal(getAdminTool(w.ctx, w.tool).holderId, w.alice.id);
    assert.equal(before.store.data?.outbox.length, 0);
  });

  test('écriture impossible : c’est signalé, et le geste part quand même si le réseau est là', async () => {
    const w = makeWorld();
    const p = await ready(w, w.alice);
    p.store.failWrites = true;
    p.net.online = false;
    p.engine.enqueue({ type: 'take', toolId: w.tool });
    await p.engine.flushed();
    assert.equal(p.engine.getState().storageError, true);

    p.net.online = true;
    await p.engine.sync();
    assert.equal(getAdminTool(w.ctx, w.tool).holderId, w.alice.id);
    p.store.failWrites = false;
    await p.engine.sync();
    await p.engine.flushed();
    assert.equal(p.engine.getState().storageError, false);
  });

  test('horloge du téléphone corrigée en cours de route : la mesure est refaite', async () => {
    const w = makeWorld();
    let skew = 12_000;
    const p = await ready(w, w.alice, { skew: () => skew });
    assert.equal(p.engine.getState().clock?.offset, -12_000);

    // Le téléphone se remet à l'heure : la nouvelle mesure contredit l'ancienne et la remplace.
    skew = 0;
    w.ctx.advance(MINUTE);
    await p.engine.sync();
    assert.equal(p.engine.getState().clock?.offset, 0);
    assert.equal(p.engine.serverNow(), w.ctx.now());
  });

  test('les gestes restent datés dans l’ordre même une fois la file vidée', async () => {
    const w = makeWorld();
    let skew = 0;
    const p = await ready(w, w.alice, { skew: () => skew });
    const first = p.engine.enqueue({ type: 'take', toolId: w.tool });
    await p.engine.sync();
    assert.equal(p.engine.getState().outbox.length, 0);
    // L'horloge recule de 3 s juste après : le geste suivant ne doit pas être daté avant le premier.
    skew = -3000;
    const next = p.engine.enqueue({ type: 'return', toolId: w.tool });
    assert.ok(next.occurredAt > first.occurredAt);
    await p.engine.sync();
    assert.equal(getAdminTool(w.ctx, w.tool).holderId, null);
  });

  test('réponse partielle du serveur (panne passagère) : les gestes sans réponse sont gardés et renvoyés', async () => {
    const w = makeWorld();
    const p = await ready(w, w.alice);
    p.net.online = false;
    p.engine.enqueue({ type: 'take', toolId: w.tool });
    p.engine.enqueue({ type: 'comment', toolId: w.tool, text: 'pris pour le chantier' });
    await p.engine.sync();

    // Le serveur traite le premier geste, puis tombe en panne avant le second.
    const realRun = w.ctx.db.run.bind(w.ctx.db);
    let seen = 0;
    w.ctx.db.run = (sql, ...params) => {
      if (sql.includes('INSERT INTO processed_actions') && ++seen === 2) throw new Error('disk I/O error');
      return realRun(sql, ...params);
    };
    const originalError = console.error;
    console.error = () => undefined;
    p.net.online = true;
    await p.engine.sync();
    console.error = originalError;

    assert.equal(p.engine.getState().status, 'error');
    assert.equal(p.engine.pendingCount(), 1, 'le commentaire attend toujours');
    assert.equal(p.engine.getState().issues.length, 0, 'et il n’est pas compté comme refusé');

    await p.engine.sync();
    assert.equal(p.engine.pendingCount(), 0);
    assert.deepEqual(getTimeline(w.ctx, w.tool).events.slice(0, 2).map((e) => e.type), ['comment', 'taken']);
  });

  test('base du serveur restaurée depuis une sauvegarde : le téléphone adopte le catalogue restauré', async () => {
    const w = makeWorld();
    const p = await ready(w, w.alice);
    p.engine.enqueue({ type: 'take', toolId: w.tool });
    await p.engine.sync();
    await p.engine.flushed();
    const before = p.engine.getState().snapshot;
    assert.equal(before?.tools[0]?.holderId, w.alice.id);

    // Restauration : la révision recule, l'outil est de nouveau libre, et le serveur a redémarré.
    w.ctx.db.run("UPDATE meta SET value = '2' WHERE key = 'rev'");
    w.ctx.db.run('UPDATE tools SET holder_id = NULL WHERE id = ?', w.tool);
    w.ctx.epoch = 'apres-restauration';
    w.ctx.advance(MINUTE);
    await p.engine.sync();
    await p.engine.flushed();

    assert.ok((p.engine.getState().snapshot?.rev ?? 99) < (before?.rev ?? 0));
    assert.equal(holder(p, w.tool), null);
    assert.equal(p.store.data?.snapshot?.epoch, 'apres-restauration', 'et c’est bien lui qui est gardé sur l’appareil');

    const reopened = phone(w, w.alice, { store: p.store });
    reopened.net.online = false;
    await reopened.engine.init();
    assert.equal(holder(reopened, w.tool), null);
  });

  test('après l’arrêt (déconnexion), plus rien n’est écrit sur l’appareil', async () => {
    const w = makeWorld();
    const p = await ready(w, w.alice);
    await p.engine.flushed();
    p.engine.stop();
    p.store.data = null;
    p.engine.enqueue({ type: 'take', toolId: w.tool });
    await p.engine.sync();
    await p.engine.flushed();
    assert.equal(p.store.data, null);
    assert.equal(getAdminTool(w.ctx, w.tool).holderId, null);
  });

  test('deux onglets et un geste refusé : signalé une seule fois, et écarté pour de bon', async () => {
    const w = makeWorld();
    const tabA = await ready(w, w.alice);
    await tabA.engine.flushed();
    const tabB = await ready(w, w.alice, { store: tabA.store });

    // Hors réseau, l'onglet A met une prise en file ; l'onglet B (ouvert par un QR) la reprend du stockage.
    tabA.net.online = false;
    tabB.net.online = false;
    tabA.engine.enqueue({ type: 'take', toolId: w.tool });
    await tabA.engine.sync();
    await tabA.engine.flushed();
    await tabB.engine.sync();
    assert.equal(tabB.engine.pendingCount(), 1);

    // Entre-temps un collègue prend réellement l'outil ; au retour du réseau les deux onglets synchronisent.
    w.ctx.advance(10 * MINUTE);
    const bob = await ready(w, w.bob);
    bob.engine.enqueue({ type: 'take', toolId: w.tool });
    await bob.engine.sync();
    w.ctx.advance(MINUTE);
    tabA.net.online = true;
    tabB.net.online = true;
    await tabA.engine.sync();
    await tabA.engine.flushed();
    await tabB.engine.sync();
    await tabB.engine.flushed();

    assert.equal(tabA.engine.getState().issues.length, 1);
    assert.equal(tabB.engine.getState().issues.length, 1, 'pas de doublon dans le second onglet');
    assert.equal(tabA.store.data?.issues.length, 1);

    // La personne en prend connaissance dans l'onglet A : il ne revient ni là, ni dans l'onglet B.
    tabA.engine.dismissIssue(tabA.engine.getState().issues[0]?.action.id ?? '');
    await tabA.engine.flushed();
    await tabB.engine.sync();
    await tabB.engine.flushed();
    await tabA.engine.sync();
    await tabA.engine.flushed();
    assert.equal(tabB.engine.getState().issues.length, 0);
    assert.equal(tabA.engine.getState().issues.length, 0);
    assert.equal(tabA.store.data?.issues.length, 0);
  });

  test('horloge avancée d’un jour par erreur puis corrigée : les gestes suivants ne restent pas datés dans le futur', async () => {
    const w = makeWorld();
    const second = (await import('../../src/server/services/tools.ts')).createTool(w.ctx, w.admin.id, { name: 'Foreuse', locationId: w.boardA }).id;
    let skew = 0;
    const alice = await ready(w, w.alice, { skew: () => skew });
    const bob = await ready(w, w.bob);

    // Un geste est fait pendant que l'horloge du téléphone a un jour d'avance, hors réseau.
    alice.net.online = false;
    skew = 24 * 60 * MINUTE;
    alice.engine.enqueue({ type: 'comment', toolId: w.tool, text: 'horloge fausse' });
    skew = 0;
    alice.net.online = true;
    await alice.engine.sync();

    // Le lendemain : Alice prend un outil hors réseau, Bob le reprend une heure après, Alice synchronise ensuite.
    w.ctx.advance(24 * 60 * MINUTE);
    await alice.engine.sync();
    alice.net.online = false;
    const take = alice.engine.enqueue({ type: 'take', toolId: second });
    assert.ok(Math.abs(take.occurredAt - w.ctx.now()) < 1000, 'daté à l’heure réelle, pas dans le futur');
    w.ctx.advance(60 * MINUTE);
    bob.engine.enqueue({ type: 'take', toolId: second });
    await bob.engine.sync();
    w.ctx.advance(60 * MINUTE);
    alice.net.online = true;
    await alice.engine.sync();

    // Sa prise, plus ancienne, est donc bien reconnue comme dépassée : l'outil reste chez Bob.
    assert.equal(getAdminTool(w.ctx, second).holderId, w.bob.id);
    assert.deepEqual(alice.engine.getState().issues.map((i) => i.reason), ['stale']);
  });

  test('stockage qui ne répond plus du tout : la synchro n’est pas bloquée, c’est signalé, et elle reprend', async () => {
    const w = makeWorld();
    const p = await ready(w, w.alice, { storageTimeoutMs: 30 });
    await p.engine.flushed();
    p.store.hang = true;
    p.engine.enqueue({ type: 'take', toolId: w.tool });
    await p.engine.sync();
    await p.engine.flushed();
    assert.equal(p.engine.getState().storageError, true);
    assert.equal(p.engine.getState().status, 'idle', 'la synchro est allée au bout');
    assert.equal(getAdminTool(w.ctx, w.tool).holderId, w.alice.id, 'le geste est parti malgré tout');

    p.store.hang = false;
    await p.engine.sync();
    await p.engine.flushed();
    assert.equal(p.engine.getState().storageError, false);
  });

  test('arrêt pendant un envoi qui traîne : rien d’autre ne part ensuite', async () => {
    const w = makeWorld();
    const second = (await import('../../src/server/services/tools.ts')).createTool(w.ctx, w.admin.id, { name: 'Foreuse', locationId: w.boardA }).id;
    const store = memoryStore();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let pushes = 0;
    let pulls = 0;
    const engine = new SyncEngine({
      store,
      userId: w.alice.id,
      now: () => w.ctx.now(),
      uuid: () => randomUUID(),
      transport: {
        async pull(known) {
          pulls += 1;
          return structuredClone(getSync(w.ctx, known));
        },
        async push(batch) {
          pushes += 1;
          // Le premier envoi reste suspendu, comme sur un réseau très lent.
          if (pushes === 1) await gate;
          return applyActions(w.ctx, w.alice, structuredClone(batch));
        },
      },
    });
    await engine.init();
    await engine.sync();
    const pullsBefore = pulls;

    engine.enqueue({ type: 'take', toolId: w.tool });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(pushes, 1);
    // Un second geste arrive pendant l'envoi, puis la personne se déconnecte.
    engine.enqueue({ type: 'take', toolId: second });
    engine.stop();
    release();
    await engine.sync();
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(pushes, 1, 'le second geste n’est jamais envoyé');
    assert.equal(pulls, pullsBefore, 'et le catalogue n’est plus redemandé');
    assert.equal(getAdminTool(w.ctx, second).holderId, null);
  });
});
