// Met le moteur de synchro à disposition des écrans et le réveille aux bons moments
// (retour du réseau, retour au premier plan, toutes les 30 secondes).

import { Center, Loader } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { createContext, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { ReactNode } from 'react';

import { buildTree } from '../../shared/tree.ts';
import type { Tree } from '../../shared/tree.ts';
import type { CategoryDTO, Id, LocationDTO, Snapshot, StatusDTO, SyncIssue, ToolDTO } from '../../shared/types.ts';
import type { View } from '../../shared/view.ts';
import { i18n } from '../i18n/index.ts';
import { useAuth } from './auth.tsx';
import { createBrowserEngine, prefetchPhotos } from '../sync/browser.ts';
import type { SyncEngine, SyncStatus } from '../sync/engine.ts';

/** Le catalogue tel que l'écran le voit, avec ses index, recalculé seulement quand il change. */
export interface Catalog {
  snapshot: Snapshot;
  view: View;
  locations: Tree<LocationDTO>;
  categories: Tree<CategoryDTO>;
  statuses: Map<Id, StatusDTO>;
  defaultStatusId: Id | null;
  userNames: Map<Id, string>;
  toolByCode: Map<string, ToolDTO>;
  locationByCode: Map<string, LocationDTO>;
}

function buildCatalog(snapshot: Snapshot, view: View): Catalog {
  return {
    snapshot,
    view,
    locations: buildTree(snapshot.locations),
    categories: buildTree(snapshot.categories),
    statuses: new Map(snapshot.statuses.map((s) => [s.id, s])),
    defaultStatusId: snapshot.statuses.find((s) => s.isDefault)?.id ?? null,
    userNames: new Map(snapshot.users.map((u) => [u.id, u.name])),
    toolByCode: new Map(view.tools.map((tool) => [tool.code, tool])),
    locationByCode: new Map(snapshot.locations.map((l) => [l.code, l])),
  };
}

const EngineContext = createContext<SyncEngine | null>(null);
const CatalogContext = createContext<Catalog | null>(null);

export function SyncProvider({ userId, children }: { userId: Id; children: ReactNode }) {
  const [engine, setEngine] = useState<SyncEngine | null>(null);

  useEffect(() => {
    const created = createBrowserEngine(userId);
    let active = false;
    let cancelled = false;
    const wake = (): void => {
      if (active && document.visibilityState === 'visible') void created.sync();
    };
    void created.init().then(() => {
      // Le compte a changé (ou l'écran a été quitté) pendant le chargement : ce moteur ne démarre pas.
      if (cancelled) return;
      active = true;
      setEngine(created);
      void created.sync();
    });
    window.addEventListener('online', wake);
    window.addEventListener('focus', wake);
    document.addEventListener('visibilitychange', wake);
    const timer = window.setInterval(wake, 30_000);
    return () => {
      active = false;
      cancelled = true;
      window.removeEventListener('online', wake);
      window.removeEventListener('focus', wake);
      document.removeEventListener('visibilitychange', wake);
      window.clearInterval(timer);
      setEngine(null);
    };
  }, [userId]);

  if (!engine) {
    return (
      <Center h="100dvh">
        <Loader />
      </Center>
    );
  }
  return (
    <EngineContext.Provider value={engine}>
      <CatalogProvider engine={engine}>{children}</CatalogProvider>
    </EngineContext.Provider>
  );
}

function CatalogProvider({ engine, children }: { engine: SyncEngine; children: ReactNode }) {
  const snapshot = useSyncExternalStore(engine.subscribe, () => engine.getState().snapshot);
  const view = useSyncExternalStore(engine.subscribe, () => engine.getState().view);
  const issues = useSyncExternalStore(engine.subscribe, () => engine.getState().issues);
  const status = useSyncExternalStore(engine.subscribe, () => engine.getState().status);
  const { expire } = useAuth();
  // Le serveur a refusé la synchro de ce compte : la session n'existe plus (ou appartient à quelqu'un d'autre).
  useEffect(() => {
    if (status === 'auth') expire();
  }, [status, expire]);
  const catalog = useMemo(() => (snapshot && view ? buildCatalog(snapshot, view) : null), [snapshot, view]);

  // Photos : les vignettes d'abord (toute la liste doit s'afficher hors-ligne), puis les grandes.
  useEffect(() => {
    if (!snapshot) return;
    const thumbs = new Set<string>();
    const photos = new Set<string>();
    for (const tool of snapshot.tools) {
      if (tool.thumb) thumbs.add(`/media/${tool.thumb}`);
      if (tool.photo) photos.add(`/media/${tool.photo}`);
    }
    const saveData = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData === true;
    void prefetchPhotos([...thumbs, ...(saveData ? [] : photos)]);
  }, [snapshot]);

  // Un geste fait hors réseau vient d'être refusé par le serveur : on le dit tout de suite.
  const seenIssues = useRef(issues.length);
  useEffect(() => {
    if (issues.length > seenIssues.current) {
      notifications.show({ color: 'red', message: i18n().t('sync.issueToast'), autoClose: 8000 });
    }
    seenIssues.current = issues.length;
  }, [issues]);

  return <CatalogContext.Provider value={catalog}>{children}</CatalogContext.Provider>;
}

export function useEngine(): SyncEngine {
  const engine = useContext(EngineContext);
  if (!engine) throw new Error('useEngine hors SyncProvider');
  return engine;
}

/** Le catalogue, ou null tant qu'il n'a jamais pu être téléchargé sur cet appareil. */
export function useCatalog(): Catalog | null {
  return useContext(CatalogContext);
}

export interface SyncInfo {
  status: SyncStatus;
  pending: number;
  issues: SyncIssue[];
  lastSyncAt: number | null;
  /** Le stockage de l'appareil ne répond pas : ce qui attend serait perdu en fermant l'application. */
  storageError: boolean;
}

export function useSyncInfo(): SyncInfo {
  const engine = useEngine();
  const status = useSyncExternalStore(engine.subscribe, () => engine.getState().status);
  const outbox = useSyncExternalStore(engine.subscribe, () => engine.getState().outbox);
  const issues = useSyncExternalStore(engine.subscribe, () => engine.getState().issues);
  const lastSyncAt = useSyncExternalStore(engine.subscribe, () => engine.getState().lastSyncAt);
  const storageError = useSyncExternalStore(engine.subscribe, () => engine.getState().storageError);
  return useMemo(
    () => ({ status, pending: outbox.filter((a) => !a.acked).length, issues, lastSyncAt, storageError }),
    [status, outbox, issues, lastSyncAt, storageError],
  );
}
