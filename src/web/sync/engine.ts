// Moteur de synchro du téléphone. Aucune dépendance au navigateur : le réseau et le stockage
// sont injectés, ce qui permet de le tester contre les vrais services du serveur.
//
// Principe : l'écran lit toujours l'état local (dernier catalogue + actions en file d'attente).
// Chaque geste part dans la file, s'affiche tout de suite, puis est envoyé dès que le réseau le permet.
//
// Le stockage est partagé entre tous les onglets ouverts par la même personne (un QR scanné avec
// l'appareil photo ouvre volontiers un second onglet). Deux règles en découlent :
//  - on n'écrit jamais « par-dessus » : chaque écriture fusionne avec ce qui est déjà stocké ;
//  - avant chaque synchro, on relit le stockage pour reprendre les gestes d'un onglet fermé.
// Un geste envoyé deux fois est sans danger : le serveur le reconnaît à son identifiant.

import { LIMITS } from '../../shared/types.ts';
import type {
  Action,
  ActionBatch,
  ActionInput,
  ActionsResponse,
  Id,
  QueuedAction,
  Snapshot,
  SyncIssue,
  SyncResponse,
} from '../../shared/types.ts';
import { computeView } from '../../shared/view.ts';
import type { View } from '../../shared/view.ts';

/**
 * Le serveur n'a pas pu être joint : on réessaiera. `kind` dit pourquoi, pour que le message affiché
 * ne parle pas de réseau quand c'est le serveur qui ne répond pas :
 *  - 'offline' : la requête n'est pas partie (pas de réseau, nom introuvable, connexion coupée) ;
 *  - 'timeout' : partie, mais restée sans réponse ;
 *  - 'unreachable' : un intermédiaire (tunnel, proxy) a répondu à la place du serveur, avec ce `status`.
 */
export class NetworkError extends Error {
  readonly kind: 'offline' | 'timeout' | 'unreachable';
  readonly status: number | null;

  constructor(message: string, kind: 'offline' | 'timeout' | 'unreachable' = 'offline', status: number | null = null) {
    super(message);
    this.kind = kind;
    this.status = status;
  }
}
/** Session expirée : il faut se reconnecter, la file d'attente est conservée. */
export class AuthError extends Error {}

export interface Transport {
  /** `known` : le catalogue déjà en main (révision et démarrage du serveur qui l'a produit). */
  pull(known: { rev: number; epoch: string } | null): Promise<SyncResponse>;
  push(batch: ActionBatch): Promise<ActionsResponse>;
}

export interface Persisted {
  snapshot: Snapshot | null;
  outbox: QueuedAction[];
  issues: SyncIssue[];
  lastSyncAt: number | null;
  /** Écart estimé entre l'horloge du serveur et celle du téléphone, délai réseau et date de la mesure. */
  clock: { offset: number; rtt: number; at: number } | null;
  /** Heure donnée au dernier geste : les suivants sont toujours datés après. */
  lastStamp: number;
  /** Refus dont la personne a pris connaissance (derniers en date) : partagés pour que les autres onglets les retirent aussi. */
  dismissed?: Id[];
}

export interface Store {
  /** Rejette si le stockage ne répond pas ; renvoie null s'il est simplement vide. */
  load(): Promise<Persisted | null>;
  /** Lecture, fusion et écriture en une seule opération atomique. `merge` doit être synchrone. */
  update(merge: (stored: Persisted | null) => Persisted): Promise<void>;
}

export type SyncStatus = 'idle' | 'syncing' | 'offline' | 'auth' | 'error';

export interface EngineState extends Persisted {
  ready: boolean;
  status: SyncStatus;
  view: View | null;
  /** Le stockage de l'appareil ne répond pas : les gestes en attente ne survivraient pas à une fermeture. */
  storageError: boolean;
}

export interface EngineDeps {
  transport: Transport;
  store: Store;
  userId: Id;
  now: () => number;
  uuid: () => string;
  /** Délai au-delà duquel un accès au stockage est tenu pour perdu (5 s par défaut). */
  storageTimeoutMs?: number;
}

const EMPTY: Persisted = { snapshot: null, outbox: [], issues: [], lastSyncAt: null, clock: null, lastStamp: 0 };
const MAX_ISSUES = 50;
const MAX_REMEMBERED = 2000;
/** Au-delà, une mesure d'horloge est trop imprécise pour remplacer la précédente. */
const CLOCK_MAX_RTT = 4000;
/** Une mesure d'horloge est renouvelée au bout de ce délai, même si la nouvelle est un peu moins précise. */
const CLOCK_MAX_AGE = 5 * 60 * 1000;
/** Au-delà de cette avance sur l'heure courante, la dernière date donnée à un geste est tenue pour fausse. */
const CLOCK_JUMP = 60 * 1000;

/**
 * Borne un accès au stockage. Il arrive qu'IndexedDB ne réponde plus du tout (au retour d'une mise
 * en veille, notamment) : sans cette borne, la synchro resterait bloquée pour de bon, sans erreur.
 */
function bounded<T>(work: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('stockage sans réponse')), ms);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}

function bare(action: QueuedAction): Action {
  const { acked: _acked, ...rest } = action;
  return rest as Action;
}

const byTime = (a: QueuedAction, b: QueuedAction): number => a.occurredAt - b.occurredAt;

/**
 * Le plus récent de deux catalogues, d'après l'heure à laquelle le serveur l'a produit. Le numéro de
 * révision ne convient pas : il recule si la base du serveur est restaurée depuis une sauvegarde.
 */
function isNewer(candidate: Snapshot | null | undefined, current: Snapshot | null): candidate is Snapshot {
  return Boolean(candidate) && (!current || (candidate as Snapshot).serverTime > current.serverTime);
}

function remember(set: Set<Id>, id: Id): void {
  set.add(id);
  if (set.size > MAX_REMEMBERED) set.delete(set.values().next().value as Id);
}

export class SyncEngine {
  private readonly deps: EngineDeps;
  private state: EngineState = { ...EMPTY, ready: false, status: 'idle', view: null, storageError: false };
  private readonly listeners = new Set<() => void>();
  private running: Promise<void> | null = null;
  private rerun = false;
  private saving: Promise<void> = Promise.resolve();
  /** Vrai une fois le stockage lu avec succès : avant cela, on ne s'autorise pas à y écrire. */
  private loaded = false;
  private loadFailed = false;
  private writeFailed = false;
  /** Gestes clos ici (acceptés ou refusés) : à ne pas reprendre d'un autre onglet qui les aurait encore. */
  private readonly closed = new Set<Id>();
  /** Refus dont la personne a pris connaissance. */
  private readonly dismissed = new Set<Id>();
  private stopped = false;

  constructor(deps: EngineDeps) {
    this.deps = deps;
  }

  getState = (): EngineState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** Recharge l'état laissé sur l'appareil : le catalogue est consultable avant tout appel réseau. */
  async init(): Promise<void> {
    await this.reload();
    this.set({ ready: true });
  }

  private set(patch: Partial<EngineState>, persist = false): void {
    const next = { ...this.state, ...patch };
    // La vue n'est recalculée que si ses sources ont réellement changé : l'écran ne se redessine pas pour rien.
    if (next.snapshot !== this.state.snapshot || next.outbox !== this.state.outbox) {
      next.view = next.snapshot ? computeView(next.snapshot, next.outbox, this.deps.userId) : null;
    }
    this.state = next;
    if (persist) this.persist();
    for (const listener of [...this.listeners]) listener();
  }

  // --- Stockage ---

  /** Met à jour le témoin « stockage en panne » montré à l'écran. */
  private flagStorage(): void {
    const error = this.loadFailed || this.writeFailed;
    if (error !== this.state.storageError) this.set({ storageError: error });
  }

  /** Relit le stockage et reprend ce qu'on n'a pas encore (au démarrage, puis avant chaque synchro). */
  private async reload(): Promise<void> {
    let stored: Persisted | null;
    try {
      stored = await bounded(this.deps.store.load(), this.deps.storageTimeoutMs ?? 5000);
    } catch {
      // Lecture impossible : surtout ne pas conclure que la file est vide.
      this.loadFailed = true;
      this.flagStorage();
      return;
    }
    const recovered = !this.loaded;
    this.loaded = true;
    this.loadFailed = false;
    if (stored) this.absorb(stored);
    this.flagStorage();
    // Le stockage répond enfin : ce qui n'existait qu'en mémoire y est inscrit sans attendre.
    if (recovered && this.state.outbox.length > 0) this.persist();
  }

  private absorb(stored: Persisted): void {
    const mine = this.state;
    // Ce qu'un autre onglet a déjà réglé vaut aussi pour celui-ci : un refus vu ailleurs clôt le geste
    // ici (inutile de le renvoyer pour récolter le même refus), un refus écarté ailleurs l'est ici aussi.
    for (const id of stored.dismissed ?? []) remember(this.dismissed, id);
    const knownIssues = new Set(mine.issues.map((i) => i.action.id));
    const newIssues = (stored.issues ?? []).filter((i) => !knownIssues.has(i.action.id) && !this.dismissed.has(i.action.id));
    for (const issue of newIssues) remember(this.closed, issue.action.id);

    const keptOutbox = mine.outbox.filter((a) => !this.closed.has(a.id));
    const known = new Set(keptOutbox.map((a) => a.id));
    const adopted = (stored.outbox ?? []).filter((a) => !known.has(a.id) && !this.closed.has(a.id));
    const keptIssues = mine.issues.filter((i) => !this.dismissed.has(i.action.id));

    const patch: Partial<EngineState> = {};
    if (adopted.length > 0) patch.outbox = [...adopted, ...keptOutbox].sort(byTime);
    else if (keptOutbox.length !== mine.outbox.length) patch.outbox = keptOutbox;
    if (newIssues.length > 0) patch.issues = [...keptIssues, ...newIssues].slice(-MAX_ISSUES);
    else if (keptIssues.length !== mine.issues.length) patch.issues = keptIssues;
    if (isNewer(stored.snapshot, mine.snapshot)) patch.snapshot = stored.snapshot;
    if (!mine.clock && stored.clock) patch.clock = stored.clock;
    if ((stored.lastSyncAt ?? 0) > (mine.lastSyncAt ?? 0)) patch.lastSyncAt = stored.lastSyncAt;
    if ((stored.lastStamp ?? 0) > mine.lastStamp) patch.lastStamp = stored.lastStamp;
    if (Object.keys(patch).length > 0) this.set(patch);
  }

  /** Ce qu'on écrit : notre état, plus ce qu'un autre onglet a ajouté entre-temps. */
  private merged(stored: Persisted | null): Persisted {
    const { snapshot, outbox, issues, lastSyncAt, clock, lastStamp } = this.state;
    const mine = new Set(outbox.map((a) => a.id));
    const foreign = (stored?.outbox ?? []).filter((a) => !mine.has(a.id) && !this.closed.has(a.id));
    const mineIssues = new Set(issues.map((i) => i.action.id));
    const foreignIssues = (stored?.issues ?? []).filter((i) => !mineIssues.has(i.action.id) && !this.dismissed.has(i.action.id));
    return {
      snapshot: isNewer(stored?.snapshot, snapshot) ? stored.snapshot : snapshot,
      outbox: foreign.length > 0 ? [...foreign, ...outbox].sort(byTime) : outbox,
      issues: [...issues, ...foreignIssues].slice(-MAX_ISSUES),
      lastSyncAt,
      clock,
      lastStamp: Math.max(lastStamp, stored?.lastStamp ?? 0),
      dismissed: [...new Set([...(stored?.dismissed ?? []), ...this.dismissed])].slice(-200),
    };
  }

  private persist(): void {
    if (this.stopped) return;
    if (!this.loaded) {
      // On n'a jamais pu lire le stockage : écrire risquerait d'effacer une file qu'on ne connaît pas.
      this.loadFailed = true;
      this.flagStorage();
      return;
    }
    // Écritures en série ; chacune relit l'état le plus récent au moment où elle s'exécute.
    this.saving = this.saving
      .then(() => bounded(this.deps.store.update((stored) => this.merged(stored)), this.deps.storageTimeoutMs ?? 5000))
      .then(
        () => {
          this.writeFailed = false;
          this.flagStorage();
        },
        () => {
          // Stockage plein ou indisponible : on le dit, l'écran ne doit pas promettre ce qu'il ne peut pas tenir.
          this.writeFailed = true;
          this.flagStorage();
        },
      );
  }

  /** Attend que tout soit écrit sur l'appareil (utile avant de fermer ou dans les tests). */
  flushed(): Promise<void> {
    return this.saving;
  }

  /**
   * Arrêt définitif (déconnexion) : plus aucune écriture ni synchro, même si une réponse du serveur
   * arrive encore. Sans cela, effacer les données de l'appareil pourrait être suivi d'une réécriture.
   */
  stop(): void {
    this.stopped = true;
  }

  // --- Gestes ---

  /** Heure du serveur, estimée depuis l'horloge du téléphone. */
  serverNow(): number {
    return this.deps.now() + (this.state.clock?.offset ?? 0);
  }

  /** Enregistre un geste : visible tout de suite, envoyé dès que possible. */
  enqueue(input: ActionInput): QueuedAction {
    // Jamais antérieur au geste précédent, même si l'horloge du téléphone a reculé entre-temps.
    // Exception : si la dernière date donnée est loin dans le futur (horloge avancée par erreur, puis
    // corrigée), on l'oublie, sinon tous les gestes suivants seraient datés dans le futur et le serveur
    // ne saurait plus reconnaître un geste dépassé. Les gestes encore en file, eux, restent dans l'ordre.
    const now = this.serverNow();
    const lastQueued = this.state.outbox.at(-1)?.occurredAt ?? 0;
    const remembered = this.state.lastStamp - now > CLOCK_JUMP ? 0 : this.state.lastStamp;
    const occurredAt = Math.max(now, lastQueued + 1, remembered + 1);
    const action = { ...input, id: this.deps.uuid(), occurredAt } as QueuedAction;
    this.set({ outbox: [...this.state.outbox, action], lastStamp: occurredAt }, true);
    void this.sync();
    return action;
  }

  dismissIssue(actionId: Id): void {
    remember(this.dismissed, actionId);
    this.set({ issues: this.state.issues.filter((i) => i.action.id !== actionId) }, true);
  }

  pendingCount(): number {
    return this.state.outbox.filter((a) => !a.acked).length;
  }

  // --- Synchro ---

  /** Envoie la file d'attente puis rafraîchit le catalogue. Les appels simultanés sont regroupés. */
  sync(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    if (this.running) {
      this.rerun = true;
      return this.running;
    }
    this.running = this.loop();
    return this.running;
  }

  private async loop(): Promise<void> {
    try {
      let again = true;
      while (again && !this.stopped) {
        this.rerun = false;
        const ok = await this.once();
        // On repart si une synchro a été redemandée entre-temps (le réseau est peut-être revenu),
        // ou s'il reste des gestes à envoyer. Après une erreur, on n'insiste pas de soi-même.
        again = this.rerun || (ok && this.pendingCount() > 0);
      }
    } finally {
      // Libéré dans la foulée de la dernière vérification : une demande arrivant juste après
      // lance bien une nouvelle synchro au lieu de se raccrocher à celle qui vient de finir.
      this.running = null;
    }
  }

  private async once(): Promise<boolean> {
    this.set({ status: 'syncing' });
    // Un autre onglet a pu mettre des gestes en file ; ou le stockage n'avait pas pu être lu au démarrage.
    await this.reload();
    // Arrêté pendant qu'on attendait (déconnexion) : plus rien ne doit partir. Sur un appareil partagé,
    // un envoi tardif arriverait sous la session de la personne suivante. Vérifié avant chaque appel réseau.
    if (this.stopped) return false;
    try {
      let complete = true;
      const pending = this.state.outbox.filter((a) => !a.acked).slice(0, LIMITS.batch);
      if (pending.length > 0) {
        const { results } = await this.deps.transport.push({ actions: pending.map(bare) });
        if (this.stopped) return false;
        const byId = new Map(results.map((r) => [r.id, r]));
        const sent = new Set(pending.map((a) => a.id));
        const issues = [...this.state.issues];
        const outbox: QueuedAction[] = [];
        for (const action of this.state.outbox) {
          const result = byId.get(action.id);
          if (!result) {
            // Envoyée mais sans réponse : on la garde, et on n'insiste pas tout de suite.
            if (sent.has(action.id)) complete = false;
            outbox.push(action);
          } else if (result.ok) {
            // Gardée jusqu'au prochain catalogue, pour que l'écran ne revienne pas en arrière entre-temps.
            outbox.push({ ...action, acked: true });
          } else {
            remember(this.closed, action.id);
            // Un seul signalement par geste, même si deux onglets ont reçu le même refus.
            if (!issues.some((i) => i.action.id === action.id) && !this.dismissed.has(action.id)) {
              issues.push({ action: bare(action), reason: result.reason, at: this.deps.now() });
            }
          }
        }
        this.set({ outbox, issues: issues.slice(-MAX_ISSUES) }, true);
      }

      if (this.stopped) return false;
      const t0 = this.deps.now();
      const held = this.state.snapshot;
      const response = await this.deps.transport.pull(held ? { rev: held.rev, epoch: held.epoch } : null);
      const t1 = this.deps.now();
      if (this.stopped) return false;

      // Le nouveau catalogue contient l'effet des gestes confirmés : ils quittent la file.
      const confirmed = this.state.outbox.filter((a) => a.acked);
      for (const action of confirmed) remember(this.closed, action.id);

      this.set(
        {
          snapshot: 'unchanged' in response ? this.state.snapshot : response,
          outbox: confirmed.length > 0 ? this.state.outbox.filter((a) => !a.acked) : this.state.outbox,
          clock: this.betterClock(response.serverTime, t0, t1),
          lastSyncAt: t1,
          status: complete ? 'idle' : 'error',
        },
        true,
      );
      return complete;
    } catch (error) {
      this.set({ status: error instanceof AuthError ? 'auth' : error instanceof NetworkError ? 'offline' : 'error' });
      return false;
    }
  }

  /**
   * Choisit entre la mesure d'horloge en mémoire et celle qu'on vient de faire. On préfère la plus
   * précise (plus petit délai réseau), sauf si l'ancienne a vieilli ou si les deux se contredisent
   * au-delà de leur marge d'erreur, signe que l'horloge du téléphone a été corrigée entre-temps.
   */
  private betterClock(serverTime: number, t0: number, t1: number): Persisted['clock'] {
    const sample = { offset: Math.round(serverTime - (t0 + t1) / 2), rtt: Math.max(0, t1 - t0), at: t1 };
    const current = this.state.clock;
    if (!current) return sample;
    const moved = Math.abs(sample.offset - current.offset) > (sample.rtt + current.rtt) / 2 + 1000;
    if (moved) return sample;
    if (sample.rtt > CLOCK_MAX_RTT) return current;
    const aged = t1 - current.at > CLOCK_MAX_AGE || t1 < current.at;
    return sample.rtt <= current.rtt || aged ? sample : current;
  }
}
