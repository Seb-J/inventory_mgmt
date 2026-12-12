// Traductions : dictionnaire courant, changement de langue à chaud, pluriels simples.

import { useMemo, useSyncExternalStore } from 'react';

import { LOCALES } from '../../shared/types.ts';
import type { Locale } from '../../shared/types.ts';
import { en } from './en.ts';
import { fr } from './fr.ts';
import type { Key } from './fr.ts';
import { nl } from './nl.ts';

export type { Key } from './fr.ts';

const DICTIONARIES: Record<Locale, Record<Key, string>> = { fr, en, nl };
const STORAGE_KEY = 'outils.locale';

export const LOCALE_NAMES: Record<Locale, string> = { fr: 'Français', en: 'English', nl: 'Nederlands' };

function isLocale(value: unknown): value is Locale {
  return LOCALES.includes(value as Locale);
}

function detect(): Locale {
  const saved = localStorage.getItem(STORAGE_KEY);
  if (isLocale(saved)) return saved;
  const browser = navigator.language.slice(0, 2).toLowerCase();
  return isLocale(browser) ? browser : 'fr';
}

let current: Locale = detect();
document.documentElement.lang = current;
const listeners = new Set<() => void>();

export function getLocale(): Locale {
  return current;
}

export function setLocale(locale: Locale): void {
  if (locale === current) return;
  current = locale;
  localStorage.setItem(STORAGE_KEY, locale);
  document.documentElement.lang = locale;
  for (const listener of [...listeners]) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export type Params = Record<string, string | number>;

export function translate(locale: Locale, key: Key, params?: Params): string {
  const template = DICTIONARIES[locale][key] ?? fr[key] ?? key;
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (_, name: string) => String(params[name] ?? ''));
}

/** Clés qui existent en deux formes, « .one » et « .other ». */
type PluralOf<K> = K extends `${infer Base}.one` ? Base : never;
export type PluralKey = PluralOf<Key>;

export interface I18n {
  locale: Locale;
  t: (key: Key, params?: Params) => string;
  /** Singulier ou pluriel selon `n`, qui est aussi disponible comme {n} dans le texte. */
  tn: (base: PluralKey, n: number, params?: Params) => string;
  /** Pour une clé construite à l'exécution (code d'erreur, type d'événement) : repli sur `fallback`. */
  td: (key: string, fallback: Key, params?: Params) => string;
}

function build(locale: Locale): I18n {
  return {
    locale,
    t: (key, params) => translate(locale, key, params),
    tn: (base, n, params) => translate(locale, `${base}.${n === 1 ? 'one' : 'other'}` as Key, { n, ...params }),
    td: (key, fallback, params) => translate(locale, key in fr ? (key as Key) : fallback, params),
  };
}

export function useI18n(): I18n {
  const locale = useSyncExternalStore(subscribe, getLocale);
  return useMemo(() => build(locale), [locale]);
}

/** Hors composant React (gestionnaires d'événements globaux). */
export function i18n(): I18n {
  return build(current);
}
