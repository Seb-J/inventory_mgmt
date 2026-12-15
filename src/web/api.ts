// Client de l'API. Trois familles d'erreurs : pas de réseau (NetworkError), session perdue
// (AuthError), refus métier du serveur (ApiError, avec un code traduisible).

import type {
  ActionBatch,
  ActionsResponse,
  AdminToolDTO,
  AdminTransferDTO,
  AdminUser,
  AlertRecipientDTO,
  AlertType,
  CategoryDTO,
  EmailDTO,
  ErrorCode,
  Id,
  Locale,
  LocationDTO,
  Me,
  PublicConfig,
  Role,
  StatusDTO,
  SyncResponse,
  Timeline,
  TransferOp,
} from '../shared/types.ts';
import { i18n } from './i18n/index.ts';
import { AuthError, NetworkError } from './sync/engine.ts';

export class ApiError extends Error {
  readonly code: ErrorCode;
  readonly status: number;

  constructor(code: ErrorCode, status: number) {
    super(code);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
  }
}

let onUnauthorized: (() => void) | null = null;
let currentUserId: Id | null = null;

/**
 * Utilisateur pour lequel cet onglet travaille, annoncé au serveur à chaque requête. Le cookie de
 * session est partagé par tous les onglets : si un autre compte s'y connecte, le serveur refuse les
 * requêtes de celui-ci au lieu de les attribuer au nouveau venu.
 */
export function setApiUser(userId: Id | null): void {
  currentUserId = userId;
}

/** Appelé quand le serveur ne reconnaît plus la session (hors vérification initiale). */
export function setUnauthorizedHandler(handler: (() => void) | null): void {
  onUnauthorized = handler;
}

/** Délai maximal d'une requête. `AbortSignal.timeout` manque sur les téléphones un peu anciens (iOS 15, par exemple). */
function timeoutSignal(ms: number): AbortSignal {
  if (typeof AbortSignal.timeout === 'function') return AbortSignal.timeout(ms);
  const controller = new AbortController();
  setTimeout(() => controller.abort(), ms);
  return controller.signal;
}

/** Requête abandonnée par notre délai d'attente, et non refusée par le réseau. */
function isTimeout(error: unknown): boolean {
  return error instanceof DOMException && (error.name === 'TimeoutError' || error.name === 'AbortError');
}

interface RequestOptions {
  /** Ne pas déclencher la bascule « session expirée » de l'onglet (l'appelant gère lui-même le refus). */
  quietAuth?: boolean;
  /** Utilisateur pour lequel la requête est faite, s'il diffère de celui de l'onglet (moteur de synchro, déconnexion). */
  asUser?: Id;
}

async function request<T>(method: string, url: string, body?: unknown, options: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = {};
  const user = options.asUser ?? currentUserId;
  if (user) headers['X-Outils-User'] = user;
  const init: RequestInit = { method, credentials: 'same-origin', headers };
  if (body instanceof FormData) {
    init.body = body;
  } else if (body !== undefined) {
    init.body = JSON.stringify(body);
    headers['Content-Type'] = 'application/json';
  }
  const send = (): Promise<Response> => fetch(url, { ...init, signal: timeoutSignal(20_000) });
  const failure = (error: unknown): NetworkError =>
    isTimeout(error) ? new NetworkError('serveur sans réponse', 'timeout') : new NetworkError('réseau indisponible', 'offline');

  let response: Response;
  try {
    response = await send();
  } catch (error) {
    // Une lecture se rejoue sans risque : un second essai rattrape la connexion que le téléphone
    // croyait encore ouverte (sortie de veille, changement d'antenne). Une écriture, elle, n'est
    // jamais renvoyée d'office : elle a pu arriver.
    if (method !== 'GET' || isTimeout(error)) throw failure(error);
    await new Promise((resolve) => setTimeout(resolve, 400));
    try {
      response = await send();
    } catch (again) {
      throw failure(again);
    }
  }

  if (response.status === 401) {
    if (!options.quietAuth) onUnauthorized?.();
    throw new AuthError('session expirée');
  }
  // Réponses d'un proxy ou d'un tunnel quand le serveur est injoignable.
  if (response.status === 502 || response.status === 503 || response.status === 504) {
    throw new NetworkError(`serveur injoignable (${response.status})`, 'unreachable', response.status);
  }

  let data: unknown;
  try {
    data = await response.json();
  } catch {
    // Page HTML d'un tunnel, d'un proxy ou d'un portail captif : ce n'est pas une réponse de l'application.
    throw new NetworkError(`réponse inattendue (${response.status})`, 'unreachable', response.status);
  }
  if (!response.ok) {
    throw new ApiError((data as { error?: ErrorCode } | null)?.error ?? 'server_error', response.status);
  }
  return data as T;
}

/** Message lisible pour n'importe quelle erreur remontée par l'API. */
export function errorMessage(error: unknown): string {
  const { t, td } = i18n();
  if (error instanceof NetworkError) {
    if (error.kind === 'timeout') return t('error.timeout');
    if (error.kind === 'unreachable') return t('error.unreachable', { status: error.status ?? 0 });
    return t('error.network');
  }
  if (error instanceof AuthError) return t('error.unauthorized');
  if (error instanceof ApiError) return td(`error.${error.code}`, 'error.server_error');
  return t('error.server_error');
}

const id = (value: Id): string => encodeURIComponent(value);

interface NodeInput {
  parentId: Id | null;
  name: string;
}
interface NodePatch {
  name?: string;
  parentId?: Id | null;
  sortOrder?: number;
}
interface ToolInput {
  name: string;
  description?: string;
  locationId: Id;
  statusId?: Id;
  categoryIds?: Id[];
}

export const api = {
  config: () => request<PublicConfig>('GET', '/api/config'),

  me: () => request<{ user: Me }>('GET', '/api/auth/me', undefined, { quietAuth: true }),
  login: (email: string, password: string) =>
    request<{ user: Me }>('POST', '/api/auth/login', { email, password }, { quietAuth: true }),
  /** Ferme la session de cette personne-là : si quelqu'un d'autre s'est connecté entre-temps, le serveur ne touche à rien. */
  logout: (userId: Id) => request<{ ok: true }>('POST', '/api/auth/logout', {}, { quietAuth: true, asUser: userId }),
  register: (input: { name: string; email: string; locale: Locale }) =>
    request<{ ok: true }>('POST', '/api/auth/register', input),
  forgot: (email: string) => request<{ ok: true }>('POST', '/api/auth/forgot', { email }),
  reset: (token: string, password: string) => request<{ ok: true }>('POST', '/api/auth/reset', { token, password }),
  updateMe: (patch: { name?: string; locale?: Locale }) => request<{ user: Me }>('PATCH', '/api/auth/me', patch),

  // Le moteur de synchro annonce toujours son propre utilisateur, pas celui de l'onglet : un moteur
  // resté en vie après un changement de compte est refusé par le serveur au lieu d'écrire sous le nouveau nom.
  // Le refus lui revient (quietAuth) : c'est lui, s'il est encore en service, qui signale la session expirée.
  sync: (known: { rev: number; epoch: string } | null, userId: Id) =>
    request<SyncResponse>('GET', known ? `/api/sync?rev=${known.rev}&epoch=${encodeURIComponent(known.epoch)}` : '/api/sync', undefined, {
      asUser: userId,
      quietAuth: true,
    }),
  actions: (batch: ActionBatch, userId: Id) =>
    request<ActionsResponse>('POST', '/api/actions', batch, { asUser: userId, quietAuth: true }),
  timeline: (toolId: Id) => request<Timeline>('GET', `/api/tools/${id(toolId)}/timeline`),

  admin: {
    tools: {
      list: () => request<AdminToolDTO[]>('GET', '/api/admin/tools'),
      create: (input: ToolInput) => request<AdminToolDTO>('POST', '/api/admin/tools', input),
      update: (toolId: Id, patch: Partial<ToolInput>) => request<AdminToolDTO>('PATCH', `/api/admin/tools/${id(toolId)}`, patch),
      duplicate: (toolId: Id, count: number) =>
        request<AdminToolDTO[]>('POST', `/api/admin/tools/${id(toolId)}/duplicate`, { count }),
      archive: (toolId: Id) => request<{ ok: true }>('POST', `/api/admin/tools/${id(toolId)}/archive`, {}),
      restore: (toolId: Id) => request<AdminToolDTO>('POST', `/api/admin/tools/${id(toolId)}/restore`, {}),
      setPhoto: (toolId: Id, files: { photo: Blob; thumb: Blob }) => {
        const form = new FormData();
        form.set('photo', files.photo, 'photo');
        form.set('thumb', files.thumb, 'thumb');
        return request<AdminToolDTO>('PUT', `/api/admin/tools/${id(toolId)}/photo`, form);
      },
      removePhoto: (toolId: Id) => request<AdminToolDTO>('DELETE', `/api/admin/tools/${id(toolId)}/photo`),
    },
    users: {
      list: () => request<AdminUser[]>('GET', '/api/admin/users'),
      create: (input: { name: string; email: string; role: Role; locale: Locale }) =>
        request<AdminUser>('POST', '/api/admin/users', input),
      update: (userId: Id, patch: { name?: string; role?: Role; status?: 'active' | 'disabled'; locale?: Locale }) =>
        request<AdminUser>('PATCH', `/api/admin/users/${id(userId)}`, patch),
      invite: (userId: Id) => request<{ ok: true }>('POST', `/api/admin/users/${id(userId)}/invite`, {}),
    },
    locations: {
      create: (input: NodeInput) => request<LocationDTO>('POST', '/api/admin/locations', input),
      update: (nodeId: Id, patch: NodePatch) => request<LocationDTO>('PATCH', `/api/admin/locations/${id(nodeId)}`, patch),
      remove: (nodeId: Id) => request<{ ok: true }>('DELETE', `/api/admin/locations/${id(nodeId)}`),
    },
    categories: {
      create: (input: NodeInput) => request<CategoryDTO>('POST', '/api/admin/categories', input),
      update: (nodeId: Id, patch: NodePatch) => request<CategoryDTO>('PATCH', `/api/admin/categories/${id(nodeId)}`, patch),
      remove: (nodeId: Id) => request<{ ok: true }>('DELETE', `/api/admin/categories/${id(nodeId)}`),
    },
    statuses: {
      create: (input: { name: string; color: string; emailAlert: boolean }) =>
        request<StatusDTO>('POST', '/api/admin/statuses', input),
      update: (
        statusId: Id,
        patch: { name?: string; color?: string; emailAlert?: boolean; isDefault?: boolean; sortOrder?: number },
      ) => request<StatusDTO>('PATCH', `/api/admin/statuses/${id(statusId)}`, patch),
      remove: (statusId: Id) => request<{ ok: true }>('DELETE', `/api/admin/statuses/${id(statusId)}`),
    },
    transfers: {
      list: (range: { from: string; to: string }) =>
        request<AdminTransferDTO[]>('GET', `/api/admin/transfers?from=${range.from}&to=${range.to}`),
      op: (ids: Id[], op: TransferOp) => request<AdminTransferDTO[]>('POST', '/api/admin/transfers/op', { ids, op }),
    },
    recipients: {
      list: () => request<AlertRecipientDTO[]>('GET', '/api/admin/alert-recipients'),
      add: (input: { alertType: AlertType; siteId: Id | null; email: string }) =>
        request<AlertRecipientDTO>('POST', '/api/admin/alert-recipients', input),
      remove: (recipientId: Id) => request<{ ok: true }>('DELETE', `/api/admin/alert-recipients/${id(recipientId)}`),
    },
    emails: () => request<EmailDTO[]>('GET', '/api/admin/emails'),
  },
};
