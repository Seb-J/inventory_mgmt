// Branche le moteur de synchro sur le navigateur : API par fetch, stockage dans IndexedDB.

import { del, delMany, get, keys, set, update } from 'idb-keyval';

import type { Id, Timeline } from '../../shared/types.ts';
import { api } from '../api.ts';
import { uuid } from '../lib/format.ts';
import { SyncEngine } from './engine.ts';
import type { Persisted } from './engine.ts';

const stateKey = (userId: Id): string => `sync:${userId}`;

/** Moteurs en service, pour pouvoir les arrêter avant d'effacer leurs données. */
const engines = new Map<Id, SyncEngine>();

export function createBrowserEngine(userId: Id): SyncEngine {
  const engine = new SyncEngine({
    userId,
    now: () => Date.now(),
    uuid,
    transport: {
      pull: (known) => api.sync(known, userId),
      push: (batch) => api.actions(batch, userId),
    },
    store: {
      load: async () => (await get<Persisted>(stateKey(userId))) ?? null,
      // Une seule transaction IndexedDB : deux onglets qui écrivent en même temps se fusionnent au lieu de s'écraser.
      update: (merge) => update<Persisted>(stateKey(userId), (stored) => merge(stored ?? null)),
    },
  });
  engines.set(userId, engine);
  return engine;
}

/**
 * À la déconnexion volontaire, on ne laisse rien sur l'appareil : ni la file et le catalogue de la
 * personne, ni les historiques consultés (noms, commentaires), ni les photos mises en cache.
 */
export async function clearUserData(userId: Id): Promise<void> {
  // D'abord faire taire le moteur et laisser finir ses écritures : sinon une synchro en cours
  // pourrait réécrire le catalogue juste après son effacement.
  const engine = engines.get(userId);
  if (engine) {
    engine.stop();
    await engine.flushed();
    engines.delete(userId);
  }
  await del(stateKey(userId)).catch(() => undefined);
  await keys()
    .then((all) => delMany(all.filter((key) => typeof key === 'string' && key.startsWith('timeline:'))))
    .catch(() => undefined);
  if ('caches' in window) await caches.delete('photos').catch(() => undefined);
}

const WIPE_KEY = 'outils.wiped';

/** Prévient les autres onglets qu'une déconnexion vient d'effacer les données de cette personne. */
export function announceWipe(userId: Id): void {
  try {
    localStorage.setItem(WIPE_KEY, JSON.stringify({ userId, at: Date.now() }));
  } catch {
    // Stockage indisponible : les autres onglets suivront au moins le changement d'utilisateur.
  }
}

// Un autre onglet annonce une déconnexion : on arrête notre moteur pour ce compte et on efface à
// notre tour, sinon notre prochaine écriture remettrait sur l'appareil ce qui vient d'en être retiré.
window.addEventListener('storage', (event) => {
  if (event.key !== WIPE_KEY || !event.newValue) return;
  try {
    const { userId } = JSON.parse(event.newValue) as { userId?: unknown };
    if (typeof userId === 'string') void clearUserData(userId);
  } catch {
    // Valeur illisible : rien à faire.
  }
});

// --- Historique d'un outil : dernier état connu gardé pour le hors-ligne ---

const timelineKey = (toolId: Id): string => `timeline:${toolId}`;

export async function loadCachedTimeline(toolId: Id): Promise<Timeline | null> {
  return (await get<Timeline>(timelineKey(toolId)).catch(() => undefined)) ?? null;
}

export function cacheTimeline(toolId: Id, timeline: Timeline): void {
  void set(timelineKey(toolId), timeline).catch(() => undefined);
}

// --- Photos : préchargées en tâche de fond pour être là sans réseau ---

let prefetching = false;

/**
 * Télécharge les photos qui ne sont pas encore en cache. Le service worker range dans son cache
 * « photos » tout ce qui passe par /media/ : il suffit donc de les demander une fois.
 */
export async function prefetchPhotos(urls: string[]): Promise<void> {
  if (prefetching || !('caches' in window) || !navigator.serviceWorker?.controller) return;
  prefetching = true;
  try {
    const cache = await caches.open('photos');
    for (const url of urls) {
      if (!navigator.onLine) return;
      if (await cache.match(url)) continue;
      const response = await fetch(url, { credentials: 'same-origin' }).catch(() => null);
      // Réseau coupé ou session perdue : inutile d'insister, on reprendra au prochain catalogue.
      // Une photo introuvable (404), elle, ne doit pas priver toutes les suivantes de cache.
      if (!response || response.status === 401 || response.status === 403) return;
    }
  } finally {
    prefetching = false;
  }
}
