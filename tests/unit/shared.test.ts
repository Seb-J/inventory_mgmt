import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { describe, test } from 'node:test';

import { CODE_ALPHABET, generateCode, normalizeCode, parseScan, scanUrl } from '../../src/shared/codes.ts';
import { applyAction } from '../../src/shared/rules.ts';
import type { RuleContext } from '../../src/shared/rules.ts';
import { ancestors, buildTree, flatten, isLeaf, pathLabel, rootOf, subtreeIds, wouldCycle } from '../../src/shared/tree.ts';
import { isIsoDate } from '../../src/shared/types.ts';
import type { Action, QueuedAction, Snapshot, ToolState } from '../../src/shared/types.ts';
import { computeView } from '../../src/shared/view.ts';

const base: ToolState = {
  holderId: null,
  holderSince: 100,
  locationId: 'loc-a',
  locationSince: 100,
  statusId: 'ok',
  statusSince: 100,
};

function ctx(overrides: Partial<RuleContext> = {}): RuleContext {
  return {
    actorId: 'me',
    at: 200,
    hasLocation: (id) => id.startsWith('loc-'),
    hasStatus: (id) => ['ok', 'broken'].includes(id),
    activeTransfer: false,
    ...overrides,
  };
}

function act<T extends Action['type']>(type: T, extra: object = {}): Action {
  return { id: `a-${type}`, toolId: 'tool', occurredAt: 200, type, ...extra } as Action;
}

function next(tool: ToolState, action: Action, c: RuleContext): ToolState {
  const r = applyAction(tool, action, c);
  assert.ok(r.ok, `attendu ok, reçu ${JSON.stringify(r)}`);
  return r.next;
}

describe('règles : prendre et ranger', () => {
  test('prendre un outil libre le met à mon nom', () => {
    const r = applyAction(base, act('take'), ctx());
    assert.deepEqual(r, { ok: true, noop: false, next: { ...base, holderId: 'me', holderSince: 200 } });
  });

  test('prendre un outil que je détiens déjà ne change rien', () => {
    const mine = { ...base, holderId: 'me', holderSince: 150 };
    assert.deepEqual(applyAction(mine, act('take'), ctx()), { ok: true, noop: true, next: mine });
  });

  test('« je reprends » : prendre un outil au nom d’un collègue me le transfère', () => {
    const theirs = { ...base, holderId: 'other', holderSince: 150 };
    assert.equal(next(theirs, act('take'), ctx()).holderId, 'me');
  });

  test('une prise plus ancienne que le dernier mouvement est refusée', () => {
    const theirs = { ...base, holderId: 'other', holderSince: 9000 };
    assert.deepEqual(applyAction(theirs, act('take'), ctx({ at: 200 })), { ok: false, reason: 'stale' });
  });

  test('à quelques secondes près, l’ordre d’arrivée tranche et le temps ne recule pas', () => {
    const theirs = { ...base, holderId: 'other', holderSince: 3000 };
    assert.deepEqual(next(theirs, act('take'), ctx({ at: 200 })), { ...base, holderId: 'me', holderSince: 3000 });
  });

  test('n’importe qui peut ranger l’outil d’un collègue', () => {
    const theirs = { ...base, holderId: 'other', holderSince: 150 };
    const r = applyAction(theirs, act('return'), ctx());
    assert.deepEqual(r, { ok: true, noop: false, next: { ...base, holderId: null, holderSince: 200 } });
  });

  test('ranger un outil déjà libre est sans effet visible mais confirme l’heure', () => {
    const r = applyAction(base, act('return'), ctx());
    assert.deepEqual(r, { ok: true, noop: true, next: { ...base, holderSince: 200 } });
  });

  test('un rangement tardif n’efface pas une prise plus récente', () => {
    const retaken = { ...base, holderId: 'other', holderSince: 9000 };
    assert.deepEqual(applyAction(retaken, act('return'), ctx({ at: 200 })), { ok: true, noop: true, next: retaken });
  });

  test('un rangement constaté invalide une prise hors-ligne antérieure', () => {
    // 9h : je prends hors-ligne. 9h30 : un collègue scanne « je range » (l’outil est à sa place).
    const afterReturn = next(base, act('return'), ctx({ actorId: 'other', at: 930_000 }));
    assert.deepEqual(applyAction(afterReturn, act('take'), ctx({ at: 900_000 })), { ok: false, reason: 'stale' });
  });
});

describe('règles : dépôt sur un lieu', () => {
  test('déposer libère l’outil et change son lieu', () => {
    const mine = { ...base, holderId: 'me', holderSince: 150 };
    const r = next(mine, act('deposit', { locationId: 'loc-b' }), ctx());
    assert.deepEqual(r, { ...base, holderId: null, holderSince: 200, locationId: 'loc-b', locationSince: 200 });
  });

  test('déposer au même lieu libère sans toucher la date du lieu', () => {
    const mine = { ...base, holderId: 'me', holderSince: 150 };
    const r = next(mine, act('deposit', { locationId: 'loc-a' }), ctx());
    assert.equal(r.holderId, null);
    assert.equal(r.locationSince, 100);
  });

  test('déposer un outil libre déjà sur place est sans effet', () => {
    const r = applyAction(base, act('deposit', { locationId: 'loc-a' }), ctx());
    assert.ok(r.ok && r.noop);
  });

  test('lieu inconnu et dépôt périmé sont refusés', () => {
    assert.deepEqual(applyAction(base, act('deposit', { locationId: 'nope' }), ctx()), {
      ok: false,
      reason: 'location_not_found',
    });
    const moved = { ...base, locationSince: 9000 };
    assert.deepEqual(applyAction(moved, act('deposit', { locationId: 'loc-b' }), ctx()), {
      ok: false,
      reason: 'stale',
    });
  });
});

describe('règles : statut, commentaire, transfert', () => {
  test('changer le statut', () => {
    const r = next(base, act('status', { statusId: 'broken' }), ctx());
    assert.deepEqual(r, { ...base, statusId: 'broken', statusSince: 200 });
  });

  test('même statut, statut inconnu, changement périmé', () => {
    assert.ok((applyAction(base, act('status', { statusId: 'ok' }), ctx()) as { noop: boolean }).noop);
    assert.deepEqual(applyAction(base, act('status', { statusId: 'zzz' }), ctx()), {
      ok: false,
      reason: 'status_not_found',
    });
    // Un signalement fait hors réseau, dépassé depuis par un autre changement, est refusé (donc signalé à son auteur).
    const recent = { ...base, statusSince: 9000 };
    assert.deepEqual(applyAction(recent, act('status', { statusId: 'broken' }), ctx()), { ok: false, reason: 'stale' });
    // Redemander le statut déjà en place reste sans effet, même tardivement.
    assert.deepEqual(applyAction(recent, act('status', { statusId: 'ok' }), ctx()), { ok: true, noop: true, next: recent });
  });

  test('un commentaire vide ou trop long est refusé, un émoji seul passe', () => {
    assert.deepEqual(applyAction(base, act('comment', { text: '   ' }), ctx()), { ok: false, reason: 'invalid' });
    assert.deepEqual(applyAction(base, act('comment', { text: 'x'.repeat(1001) }), ctx()), {
      ok: false,
      reason: 'invalid',
    });
    assert.ok(applyAction(base, act('comment', { text: '👍' }), ctx()).ok);
  });

  test('demande de transfert : cas valides et refus', () => {
    const req = (extra: object = {}): Action =>
      act('transfer_request', { toLocationId: 'loc-b', plannedDate: '2026-12-18', remark: '', ...extra });
    assert.ok(applyAction(base, req(), ctx()).ok);
    assert.deepEqual(applyAction(base, req(), ctx({ activeTransfer: true })), { ok: false, reason: 'transfer_exists' });
    assert.deepEqual(applyAction(base, req({ toLocationId: 'loc-a' }), ctx()), { ok: false, reason: 'same_location' });
    assert.deepEqual(applyAction(base, req({ toLocationId: 'x' }), ctx()), { ok: false, reason: 'location_not_found' });
    assert.deepEqual(applyAction(base, req({ plannedDate: '2026-02-30' }), ctx()), { ok: false, reason: 'invalid' });
    assert.deepEqual(applyAction(base, req({ remark: 'x'.repeat(501) }), ctx()), { ok: false, reason: 'invalid' });
  });
});

describe('dates', () => {
  test('isIsoDate', () => {
    assert.ok(isIsoDate('2026-12-11'));
    assert.ok(!isIsoDate('2026-13-01'));
    assert.ok(!isIsoDate('11/12/2026'));
    assert.ok(!isIsoDate(20261211));
  });
});

describe('mini-codes et scans', () => {
  test('les codes générés sont valides et sans caractères ambigus', () => {
    for (let i = 0; i < 200; i++) {
      const code = generateCode((n) => randomBytes(n));
      assert.equal(code.length, 4);
      for (const ch of code) assert.ok(CODE_ALPHABET.includes(ch));
      assert.equal(normalizeCode(code), code);
    }
  });

  test('saisie manuelle tolérante', () => {
    assert.equal(normalizeCode(' ab-2 c '), 'AB2C');
    assert.equal(normalizeCode('AB2'), null);
    assert.equal(normalizeCode('AB2C9'), null);
    assert.equal(normalizeCode('AB20'), null);
    assert.equal(normalizeCode('ABOC'), null);
  });

  test('lecture d’un QR : adresse complète, majuscules, autre domaine, code seul', () => {
    assert.deepEqual(parseScan('https://outils.example.org/t/AB2C'), { kind: 'tool', code: 'AB2C' });
    assert.deepEqual(parseScan('HTTPS://OUTILS.EXAMPLE.ORG/L/AB2C'), { kind: 'location', code: 'AB2C' });
    assert.deepEqual(parseScan('http://ancien-domaine.test/app/t/ab2c/?x=1'), { kind: 'tool', code: 'AB2C' });
    assert.deepEqual(parseScan('ab2c'), { kind: 'unknown', code: 'AB2C' });
    assert.equal(parseScan('https://example.org/autre/chose'), null);
    assert.equal(parseScan('https://example.org/t/nope'), null);
    assert.equal(parseScan(''), null);
  });

  test('adresse encodée dans le QR', () => {
    assert.equal(scanUrl('https://o.example.org/', 'tool', 'AB2C', false), 'https://o.example.org/t/AB2C');
    assert.equal(scanUrl('https://o.example.org', 'location', 'AB2C', true), 'HTTPS://O.EXAMPLE.ORG/L/AB2C');
    // Aller-retour : ce qu'on imprime doit être relu tel quel.
    assert.deepEqual(parseScan(scanUrl('https://o.example.org', 'location', 'AB2C', true)), {
      kind: 'location',
      code: 'AB2C',
    });
  });
});

describe('arbres', () => {
  const nodes = [
    { id: 'site', parentId: null, name: 'Site', sortOrder: 0 },
    { id: 'zone', parentId: 'site', name: 'Zone', sortOrder: 0 },
    { id: 'b2', parentId: 'zone', name: 'Tableau 2', sortOrder: 2 },
    { id: 'b1', parentId: 'zone', name: 'Tableau 1', sortOrder: 1 },
    { id: 'autre', parentId: null, name: 'Autre site', sortOrder: 1 },
    { id: 'orphelin', parentId: 'disparu', name: 'Orphelin', sortOrder: 9 },
  ];
  const tree = buildTree(nodes);

  test('chemins, racine, feuilles', () => {
    assert.equal(pathLabel(tree, 'b1'), 'Site › Zone › Tableau 1');
    assert.equal(rootOf(tree, 'b2')?.id, 'site');
    assert.deepEqual(ancestors(tree, 'inconnu'), []);
    assert.ok(isLeaf(tree, 'b1'));
    assert.ok(!isLeaf(tree, 'zone'));
  });

  test('sous-arbre et parcours ordonné', () => {
    assert.deepEqual([...subtreeIds(tree, 'site')].sort(), ['b1', 'b2', 'site', 'zone']);
    assert.deepEqual(
      flatten(tree).map((x) => `${x.depth}:${x.node.id}`),
      ['0:site', '1:zone', '2:b1', '2:b2', '0:autre', '0:orphelin'],
    );
  });

  test('détection de boucle', () => {
    assert.ok(wouldCycle(tree, 'site', 'b1'));
    assert.ok(wouldCycle(tree, 'zone', 'zone'));
    assert.ok(!wouldCycle(tree, 'b1', 'autre'));
    assert.ok(!wouldCycle(tree, 'zone', null));
  });
});

describe('vue locale (catalogue + file d’attente)', () => {
  const snapshot: Snapshot = {
    rev: 1,
    epoch: 'e',
    serverTime: 1000,
    tools: [
      { ...base, id: 't1', code: 'AAAA', name: 'Pince', description: '', photo: null, thumb: null, categoryIds: [], updatedAt: 1 },
      { ...base, id: 't2', code: 'BBBB', name: 'Foreuse', description: '', photo: null, thumb: null, categoryIds: [], updatedAt: 1 },
    ],
    locations: [
      { id: 'loc-a', parentId: null, name: 'A', code: 'CCCC', sortOrder: 0 },
      { id: 'loc-b', parentId: null, name: 'B', code: 'DDDD', sortOrder: 1 },
    ],
    categories: [],
    statuses: [{ id: 'ok', name: 'Bon état', color: 'green', emailAlert: false, isDefault: true, sortOrder: 0 }],
    users: [{ id: 'me', name: 'Moi' }],
    transfers: [],
  };

  test('sans file d’attente, la vue reflète le catalogue', () => {
    const view = computeView(snapshot, [], 'me');
    assert.equal(view.tools.length, 2);
    assert.equal(view.toolsById.get('t1')?.holderId, null);
    assert.equal(view.pendingToolIds.size, 0);
  });

  test('les actions en attente sont rejouées dans l’ordre', () => {
    const outbox: QueuedAction[] = [
      { id: 'a1', toolId: 't1', occurredAt: 200, type: 'take' },
      { id: 'a2', toolId: 't2', occurredAt: 210, type: 'take' },
      { id: 'a3', toolId: 't2', occurredAt: 220, type: 'deposit', locationId: 'loc-b' },
      { id: 'a4', toolId: 't1', occurredAt: 230, type: 'transfer_request', toLocationId: 'loc-b', plannedDate: '2026-12-20', remark: 'vendredi' },
      { id: 'a5', toolId: 'inconnu', occurredAt: 240, type: 'take' },
    ];
    const view = computeView(snapshot, outbox, 'me');
    assert.equal(view.toolsById.get('t1')?.holderId, 'me');
    assert.equal(view.toolsById.get('t2')?.holderId, null);
    assert.equal(view.toolsById.get('t2')?.locationId, 'loc-b');
    assert.equal(view.transferByTool.get('t1')?.state, 'requested');
    assert.deepEqual([...view.pendingToolIds].sort(), ['t1', 't2']);
    assert.deepEqual(view.tools.map((t) => t.id), ['t1', 't2']);
  });

  test('une action confirmée reste appliquée mais n’est plus « en attente »', () => {
    const view = computeView(snapshot, [{ id: 'a1', toolId: 't1', occurredAt: 200, type: 'take', acked: true }], 'me');
    assert.equal(view.toolsById.get('t1')?.holderId, 'me');
    assert.equal(view.pendingToolIds.size, 0);
  });

  test('une action refusée localement est ignorée', () => {
    const outbox: QueuedAction[] = [{ id: 'a1', toolId: 't1', occurredAt: 200, type: 'deposit', locationId: 'nulle-part' }];
    assert.equal(computeView(snapshot, outbox, 'me').toolsById.get('t1')?.locationId, 'loc-a');
  });
});
