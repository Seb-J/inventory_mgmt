// Installation de l'application sur l'écran d'accueil.
//
// Android et ordinateur (Chrome, Edge) : le navigateur annonce que l'installation est possible par
// l'événement `beforeinstallprompt`. Il arrive tôt, souvent avant l'écran de connexion : on le
// retient ici pour proposer l'installation plus tard, d'un seul geste.
// iPhone et iPad : aucun événement, l'installation passe par le menu Partager ; on ne peut que
// l'expliquer.

import { useSyncExternalStore } from 'react';

interface InstallEvent extends Event {
  prompt(): Promise<unknown>;
  readonly userChoice?: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

export interface InstallState {
  /** 'prompt' : installable d'un geste ; 'ios' : par le menu Partager ; null : rien à proposer. */
  mode: 'prompt' | 'ios' | null;
  /** La proposition spontanée peut s'afficher (elle n'a pas été reportée récemment). */
  suggested: boolean;
  /** L'application tourne déjà comme une application installée. */
  installed: boolean;
}

const DISMISSED_KEY = 'outils.install.dismissedAt';
/** Après un « Plus tard », la proposition ne revient pas avant deux semaines. */
const REMIND_AFTER_MS = 14 * 24 * 3600 * 1000;
const INSTALLED_MODES = ['standalone', 'fullscreen', 'minimal-ui'].map((mode) => window.matchMedia(`(display-mode: ${mode})`));

let deferred: InstallEvent | null = null;
let installedNow = false;
let dismissedAt = readDismissed();
const listeners = new Set<() => void>();

function readDismissed(): number | null {
  try {
    const value = Number(localStorage.getItem(DISMISSED_KEY));
    return Number.isFinite(value) && value > 0 ? value : null;
  } catch {
    return null;
  }
}

function isInstalled(): boolean {
  return installedNow || INSTALLED_MODES.some((query) => query.matches) || (navigator as { standalone?: boolean }).standalone === true;
}

function isIos(): boolean {
  // Un iPad récent se présente comme un Mac : seul l'écran tactile le distingue.
  return /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

function compute(): InstallState {
  const installed = isInstalled();
  const mode = installed ? null : deferred ? 'prompt' : isIos() ? 'ios' : null;
  const recently = dismissedAt !== null && Date.now() - dismissedAt < REMIND_AFTER_MS;
  return { mode, suggested: mode !== null && !recently, installed };
}

let state = compute();

function refresh(): void {
  const next = compute();
  if (next.mode === state.mode && next.suggested === state.suggested && next.installed === state.installed) return;
  state = next;
  for (const listener of [...listeners]) listener();
}

window.addEventListener('beforeinstallprompt', (event) => {
  // Pas de bandeau du navigateur : la proposition vient de l'application, au bon moment.
  event.preventDefault();
  deferred = event as InstallEvent;
  refresh();
});
window.addEventListener('appinstalled', () => {
  deferred = null;
  installedNow = true;
  refresh();
});
window.addEventListener('storage', (event) => {
  // Reportée dans un autre onglet : elle l'est ici aussi.
  if (event.key !== DISMISSED_KEY) return;
  dismissedAt = readDismissed();
  refresh();
});
for (const query of INSTALLED_MODES) query.addEventListener('change', refresh);

/** « Plus tard » : la proposition disparaît, l'installation reste offerte dans les réglages. */
export function dismissInstall(): void {
  dismissedAt = Date.now();
  try {
    localStorage.setItem(DISMISSED_KEY, String(dismissedAt));
  } catch {
    // Stockage indisponible : la proposition reviendra au prochain chargement, rien de plus.
  }
  refresh();
}

/** Ouvre la fenêtre d'installation du navigateur. Vrai si la personne a accepté. */
export async function promptInstall(): Promise<boolean> {
  const event = deferred;
  if (!event) return false;
  // L'événement ne sert qu'une fois ; le navigateur en renvoie un autre si l'installation est refusée.
  deferred = null;
  try {
    await event.prompt();
    const choice = await event.userChoice;
    if (choice?.outcome === 'accepted') {
      installedNow = true;
      refresh();
      return true;
    }
  } catch {
    // Fenêtre refusée par le navigateur : traité comme un report.
  }
  dismissInstall();
  return false;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useInstall(): InstallState {
  return useSyncExternalStore(subscribe, () => state);
}
