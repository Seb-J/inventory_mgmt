// Qui est connecté. Le dernier utilisateur connu est gardé sur l'appareil : sans réseau,
// l'application s'ouvre quand même, et le serveur tranchera à la prochaine connexion.

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';

import type { Me, PublicConfig } from '../../shared/types.ts';
import { api, setApiUser, setUnauthorizedHandler } from '../api.ts';
import { setLocale } from '../i18n/index.ts';
import { announceWipe, clearUserData } from '../sync/browser.ts';
import { AuthError } from '../sync/engine.ts';

const ME_KEY = 'outils.me';
const CONFIG_KEY = 'outils.config';
/** Posé quand une déconnexion n'a pas pu atteindre le serveur : la session y est encore ouverte. */
const LOGOUT_KEY = 'outils.logoutPending';

function readCache<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function writeCache(key: string, value: unknown): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Stockage plein ou indisponible : on s'en passe.
  }
}

interface AuthValue {
  me: Me | null;
  config: PublicConfig | null;
  /** Faux tant qu'on ne sait pas encore si quelqu'un est connecté. */
  ready: boolean;
  /** La session a expiré en cours d'utilisation (message sur l'écran de connexion). */
  expired: boolean;
  login: (email: string, password: string) => Promise<void>;
  /** Le serveur ne reconnaît plus la session : retour à l'écran de connexion, données de l'appareil conservées. */
  expire: () => void;
  /** Renvoie false si le serveur n'a pas pu être prévenu (hors réseau) : ce sera fait au retour du réseau. */
  logout: () => Promise<boolean>;
  setMe: (me: Me) => void;
}

const AuthContext = createContext<AuthValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [me, setMeState] = useState<Me | null>(() => {
    const cached = readCache<Me>(ME_KEY);
    setApiUser(cached?.id ?? null);
    return cached;
  });
  const [config, setConfig] = useState<PublicConfig | null>(() => readCache<PublicConfig>(CONFIG_KEY));
  const [ready, setReady] = useState(() => readCache<Me>(ME_KEY) !== null);
  const [expired, setExpired] = useState(false);

  const setMe = useCallback((next: Me | null) => {
    setApiUser(next?.id ?? null);
    setMeState(next);
    writeCache(ME_KEY, next);
  }, []);

  const expire = useCallback(() => {
    setMe(null);
    setExpired(true);
  }, [setMe]);

  useEffect(() => {
    let cancelled = false;
    setUnauthorizedHandler(expire);

    api
      .config()
      .then((value) => {
        if (cancelled) return;
        setConfig(value);
        writeCache(CONFIG_KEY, value);
      })
      .catch(() => undefined);

    /** Termine une déconnexion restée en suspens. Renvoie false tant que le serveur n'a pas pu être joint. */
    const finishLogout = async (): Promise<boolean> => {
      const userId = readCache<string>(LOGOUT_KEY);
      if (!userId) return true;
      try {
        await api.logout(userId);
        writeCache(LOGOUT_KEY, null);
        return true;
      } catch {
        return false;
      }
    };

    const restore = async (): Promise<void> => {
      if (readCache<string>(LOGOUT_KEY)) {
        // Quelqu'un s'est déconnecté hors réseau : on ferme d'abord sa session, et surtout on ne la rouvre pas.
        await finishLogout();
        return;
      }
      try {
        const { user } = await api.me();
        if (!cancelled) setMe(user);
      } catch (error) {
        // Sans réseau, on garde l'utilisateur connu ; seul un refus explicite du serveur déconnecte.
        if (!cancelled && error instanceof AuthError) setMe(null);
      }
    };
    void restore().finally(() => {
      if (!cancelled) setReady(true);
    });

    const onOnline = (): void => void finishLogout();
    window.addEventListener('online', onOnline);

    // Connexion ou déconnexion faite dans un autre onglet : celui-ci suit, pour ne jamais afficher
    // une personne pendant que la session en désigne une autre.
    const onStorage = (event: StorageEvent): void => {
      if (event.key !== ME_KEY) return;
      const next = readCache<Me>(ME_KEY);
      setApiUser(next?.id ?? null);
      setMeState(next);
    };
    window.addEventListener('storage', onStorage);

    return () => {
      cancelled = true;
      window.removeEventListener('online', onOnline);
      window.removeEventListener('storage', onStorage);
      setUnauthorizedHandler(null);
    };
  }, [setMe, expire]);

  const value = useMemo<AuthValue>(
    () => ({
      me,
      config,
      ready,
      expired,
      expire,
      setMe,
      login: async (email, password) => {
        const { user } = await api.login(email, password);
        // La nouvelle session remplace l'ancien cookie : plus rien à fermer.
        writeCache(LOGOUT_KEY, null);
        setLocale(user.locale);
        setExpired(false);
        setMe(user);
      },
      logout: async () => {
        const userId = me?.id;
        // L'appareil est libéré tout de suite, sans attendre le réseau : sur un téléphone partagé, la
        // personne suivante ne doit pas agir sous le nom de la précédente pendant qu'une requête traîne.
        // La marque « session à fermer » est posée d'abord et n'est retirée qu'une fois le serveur prévenu :
        // si l'appli est fermée entre-temps, la session ne sera pas rouverte au prochain lancement.
        if (!userId) return true;
        writeCache(LOGOUT_KEY, userId);
        // La demande part tout de suite, pendant que le cookie est encore celui de cette personne ;
        // l'effacement local (qui peut être lent) se fait en parallèle.
        const closing = api.logout(userId).then(
          () => true,
          () => false,
        );
        setExpired(false);
        setMe(null);
        await clearUserData(userId);
        // Les autres onglets ouverts sur ce compte s'arrêtent et effacent aussi ce qu'ils tenaient.
        announceWipe(userId);
        const closed = await closing;
        // Fermée côté serveur : plus rien à rejouer. Sinon elle le sera au retour du réseau.
        if (closed && readCache<string>(LOGOUT_KEY) === userId) writeCache(LOGOUT_KEY, null);
        return closed;
      },
    }),
    [me, config, ready, expired, setMe, expire],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthValue {
  const value = useContext(AuthContext);
  if (!value) throw new Error('useAuth hors AuthProvider');
  return value;
}

/** L'utilisateur connecté, dans les écrans qui ne s'affichent que connecté. */
export function useMe(): Me {
  const { me } = useAuth();
  if (!me) throw new Error('useMe sans utilisateur connecté');
  return me;
}
