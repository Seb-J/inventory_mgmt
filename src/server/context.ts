import type { ErrorCode } from '../shared/types.ts';
import type { Config } from './config.ts';
import type { Db } from './db.ts';

/** Tout ce dont un service a besoin. L'horloge et les identifiants sont injectés pour les tests. */
export interface Ctx {
  db: Db;
  config: Config;
  now: () => number;
  uuid: () => string;
  /**
   * Identifiant de ce démarrage du serveur. Un téléphone qui a reçu son catalogue d'un autre
   * démarrage (avant un redémarrage, ou avant la restauration d'une sauvegarde) le retélécharge,
   * même si le numéro de révision se trouve être le même.
   */
  epoch: string;
}

const STATUS: Partial<Record<ErrorCode, number>> = {
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  too_many_requests: 429,
  too_large: 413,
  server_error: 500,
  email_taken: 409,
  in_use: 409,
  has_children: 409,
  transfer_exists: 409,
};

/** Erreur métier attendue : la couche HTTP la renvoie telle quelle au client. */
export class AppError extends Error {
  readonly code: ErrorCode;
  readonly status: number;

  constructor(code: ErrorCode, detail?: string) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = 'AppError';
    this.code = code;
    this.status = STATUS[code] ?? 400;
  }
}

export const DAY = 24 * 60 * 60 * 1000;
export const HOUR = 60 * 60 * 1000;
