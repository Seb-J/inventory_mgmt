import path from 'node:path';

import { z } from 'zod';

import { LIMITS, LOCALES } from '../shared/types.ts';
import type { Locale } from '../shared/types.ts';

export interface Config {
  /** Nom affiché dans les mails et l'interface. */
  appName: string;
  port: number;
  host: string;
  dataDir: string;
  /** Adresse publique de l'application : c'est elle qui est encodée dans les QR et les mails. */
  publicUrl: string;
  /** Origines supplémentaires acceptées pour les requêtes d'écriture (serveur de dev Vite). */
  extraOrigins: string[];
  sessionDays: number;
  cookieSecure: boolean;
  /**
   * D'où vient l'adresse du visiteur (pour les limites d'essais) :
   *  - 'none' : de la connexion elle-même (serveur joint directement) ;
   *  - 'cloudflare' : de l'en-tête CF-Connecting-IP, quand le serveur n'est joignable que par Cloudflare ;
   *  - 'forwarded' : de la dernière adresse de X-Forwarded-For, celle qu'ajoute le proxy placé juste devant.
   * Un en-tête que le visiteur peut écrire lui-même ne doit jamais être cru.
   */
  trustProxy: 'none' | 'cloudflare' | 'forwarded';
  /** Limites d'essais sur la connexion et l'inscription. À ne couper que pour les tests automatisés. */
  rateLimit: boolean;
  registration: 'approval' | 'closed';
  smtpUrl: string | null;
  mailFrom: string;
  /** Langue des mails d'alerte envoyés aux destinataires configurés. */
  alertLocale: Locale;
  qrUppercase: boolean;
  /** Coût de scrypt (puissance de 2). Abaissé dans les tests pour qu'ils restent rapides. */
  scryptLogN: number;
  bootstrapAdmin: { email: string; password: string; name: string } | null;
  seedDemo: boolean;
  demoPassword: string | null;
  seedFile: string | null;
  webDir: string;
}

type Env = Record<string, string | undefined>;

/** Une valeur mal tapée arrête le démarrage : elle ne doit pas couper en silence une protection. */
function bool(value: string | undefined, fallback: boolean): boolean {
  const v = (value ?? '').trim().toLowerCase();
  if (v === '') return fallback;
  if (['1', 'true', 'yes', 'on'].includes(v)) return true;
  if (['0', 'false', 'no', 'off'].includes(v)) return false;
  throw new Error(`Valeur de configuration invalide (attendu 1 ou 0) : ${value}`);
}

function int(value: string | undefined, fallback: number, min: number, max: number): number {
  const n = value === undefined || value === '' ? fallback : Number(value);
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`Valeur de configuration invalide : ${value}`);
  return n;
}

function proxyMode(value: string | undefined): Config['trustProxy'] {
  const v = (value ?? '').trim().toLowerCase();
  if (['', '0', 'false', 'no', 'off', 'none'].includes(v)) return 'none';
  if (v === 'cloudflare') return 'cloudflare';
  if (['1', 'true', 'yes', 'on', 'forwarded'].includes(v)) return 'forwarded';
  throw new Error(`TRUST_PROXY invalide : ${value}`);
}

export function loadConfig(rawEnv: Env = process.env): Config {
  // Une variable présente mais vide (« WEB_DIR= » dans un .env) vaut « non réglée » : prise au mot,
  // elle désignerait le dossier courant, et le serveur publierait alors ses propres fichiers.
  const env: Env = {};
  for (const [key, value] of Object.entries(rawEnv)) {
    if (value !== undefined && value.trim() !== '') env[key] = value.trim();
  }
  // Les mots de passe sont pris tels quels, espaces compris.
  if (rawEnv.ADMIN_PASSWORD) env.ADMIN_PASSWORD = rawEnv.ADMIN_PASSWORD;
  if (rawEnv.DEMO_PASSWORD) env.DEMO_PASSWORD = rawEnv.DEMO_PASSWORD;

  const port = int(env.PORT, 8787, 1, 65535);
  const publicUrl = (env.PUBLIC_URL ?? `http://localhost:${port}`).replace(/\/+$/, '');
  const parsed = new URL(publicUrl);
  if (parsed.pathname !== '/' && parsed.pathname !== '') {
    throw new Error('PUBLIC_URL doit être une origine sans chemin (ex. https://outils.example.org)');
  }

  const adminEmail = env.ADMIN_EMAIL?.trim().toLowerCase();
  const adminPassword = env.ADMIN_PASSWORD;
  if (adminEmail && adminPassword) {
    // Mêmes règles que le formulaire de connexion : sinon le compte serait créé mais inutilisable, et
    // corriger la variable après coup ne changerait rien (le compte initial n'est créé que sur une base vide).
    if (!z.string().email().max(LIMITS.email).safeParse(adminEmail).success) {
      throw new Error(`ADMIN_EMAIL n'est pas une adresse mail utilisable pour se connecter : ${adminEmail}`);
    }
    if (adminPassword.length < LIMITS.passwordMin || adminPassword.length > LIMITS.passwordMax) {
      throw new Error(`ADMIN_PASSWORD doit faire entre ${LIMITS.passwordMin} et ${LIMITS.passwordMax} caractères`);
    }
  }
  const alertLocale = (env.ALERT_LOCALE ?? 'fr') as Locale;
  if (!LOCALES.includes(alertLocale)) throw new Error(`ALERT_LOCALE invalide : ${alertLocale}`);
  const registration = env.REGISTRATION ?? 'approval';
  if (registration !== 'approval' && registration !== 'closed') throw new Error(`REGISTRATION invalide : ${registration}`);

  return {
    appName: env.APP_NAME?.trim() || 'Outils',
    port,
    host: env.HOST ?? '0.0.0.0',
    dataDir: path.resolve(env.DATA_DIR ?? './data'),
    publicUrl,
    extraOrigins: (env.EXTRA_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean),
    sessionDays: int(env.SESSION_DAYS, 365, 1, 3650),
    cookieSecure: bool(env.COOKIE_SECURE, parsed.protocol === 'https:'),
    trustProxy: proxyMode(env.TRUST_PROXY),
    rateLimit: bool(env.RATE_LIMIT, true),
    registration,
    smtpUrl: env.SMTP_URL?.trim() || null,
    mailFrom: env.MAIL_FROM ?? 'Outils <no-reply@localhost>',
    alertLocale,
    qrUppercase: bool(env.QR_UPPERCASE, true),
    scryptLogN: int(env.SCRYPT_LOG_N, 15, 10, 20),
    bootstrapAdmin:
      adminEmail && adminPassword
        ? { email: adminEmail, password: adminPassword, name: env.ADMIN_NAME ?? 'Admin' }
        : null,
    seedDemo: bool(env.SEED_DEMO, false),
    demoPassword: env.DEMO_PASSWORD || null,
    seedFile: env.SEED_FILE ? path.resolve(env.SEED_FILE) : null,
    webDir: path.resolve(env.WEB_DIR ?? './dist/web'),
  };
}
