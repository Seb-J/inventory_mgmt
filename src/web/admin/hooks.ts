// Outils communs aux écrans d'administration (qui travaillent en ligne, directement sur l'API).

import { useMediaQuery } from '@mantine/hooks';
import { notifications } from '@mantine/notifications';
import { useCallback, useEffect, useState } from 'react';

import { errorMessage } from '../api.ts';
import { useEngine } from '../state/sync.tsx';

/**
 * Écran étroit (téléphone) : même seuil que le menu latéral, qui se replie alors derrière un bouton.
 * Les tableaux y deviennent des listes et les fenêtres de saisie passent en plein écran.
 */
export function useIsMobile(): boolean {
  return useMediaQuery('(max-width: 47.99em)', false, { getInitialValueInEffect: false });
}

export interface AsyncData<T> {
  data: T | null;
  error: string | null;
  loading: boolean;
  reload: () => void;
}

/** Charge des données et les recharge quand `deps` change ou sur demande. */
export function useAsyncData<T>(fetcher: () => Promise<T>, deps: readonly unknown[]): AsyncData<T> {
  const [state, setState] = useState<{ data: T | null; error: string | null; loading: boolean }>({ data: null, error: null, loading: true });
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setState((previous) => ({ ...previous, loading: true }));
    fetcher()
      .then((data) => {
        if (!cancelled) setState({ data, error: null, loading: false });
      })
      .catch((error: unknown) => {
        if (!cancelled) setState((previous) => ({ data: previous.data, error: errorMessage(error), loading: false }));
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- le rechargement est piloté par `deps` et `tick`
  }, [...deps, tick]);

  const reload = useCallback(() => setTick((n) => n + 1), []);
  return { ...state, reload };
}

/**
 * Exécute une modification : message d'erreur lisible en cas d'échec, puis rafraîchissement du
 * catalogue pour que l'écran (et la partie « quotidien » de l'application) reflète le changement.
 */
export function useRun(): (operation: () => Promise<unknown>, success?: string) => Promise<boolean> {
  const engine = useEngine();
  return useCallback(
    async (operation, success) => {
      try {
        await operation();
      } catch (error) {
        notifications.show({ color: 'red', message: errorMessage(error) });
        // Une opération en plusieurs étapes a pu réussir à moitié : on rafraîchit quand même l'écran.
        void engine.sync();
        return false;
      }
      await engine.sync();
      if (success) notifications.show({ color: 'green', message: success, autoClose: 2500 });
      return true;
    },
    [engine],
  );
}
