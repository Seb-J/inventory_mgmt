// Contrat partagé entre le serveur et l'interface : tout ce qui traverse l'API est typé ici.

export type Id = string;

export const LOCALES = ['fr', 'en', 'nl'] as const;
export type Locale = (typeof LOCALES)[number];

export type Role = 'admin' | 'tech';
export type UserStatus = 'active' | 'pending' | 'disabled';

export interface Me {
  id: Id;
  email: string;
  name: string;
  role: Role;
  locale: Locale;
}

export interface UserRef {
  id: Id;
  name: string;
}

export interface AdminUser extends Me {
  status: UserStatus;
  hasPassword: boolean;
  createdAt: number;
}

export interface LocationDTO {
  id: Id;
  parentId: Id | null;
  name: string;
  /** Mini-code imprimé sur l'étiquette du lieu (QR /l/CODE). */
  code: string;
  sortOrder: number;
}

export interface CategoryDTO {
  id: Id;
  parentId: Id | null;
  name: string;
  sortOrder: number;
}

export interface StatusDTO {
  id: Id;
  name: string;
  color: string;
  emailAlert: boolean;
  isDefault: boolean;
  sortOrder: number;
}

/** État mouvant d'un outil : c'est sur lui que portent les règles de `rules.ts`. */
export interface ToolState {
  holderId: Id | null;
  /** Date du dernier changement (ou de la dernière confirmation) de détenteur. */
  holderSince: number;
  locationId: Id;
  locationSince: number;
  statusId: Id;
  statusSince: number;
}

export interface ToolDTO extends ToolState {
  id: Id;
  /** Mini-code imprimé sur l'étiquette (QR /t/CODE). */
  code: string;
  name: string;
  description: string;
  photo: string | null;
  thumb: string | null;
  categoryIds: Id[];
  updatedAt: number;
}

export interface AdminToolDTO extends ToolDTO {
  archivedAt: number | null;
  createdAt: number;
}

export const TRANSFER_STATES = ['requested', 'approved', 'in_transit', 'done', 'cancelled'] as const;
export type TransferState = (typeof TRANSFER_STATES)[number];
export const ACTIVE_TRANSFER_STATES: readonly TransferState[] = ['requested', 'approved', 'in_transit'];

export interface TransferDTO {
  id: Id;
  toolId: Id;
  requestedBy: Id;
  fromLocationId: Id;
  toLocationId: Id;
  /** Date prévue, au format AAAA-MM-JJ. */
  plannedDate: string;
  remark: string;
  state: TransferState;
  createdAt: number;
  updatedAt: number;
}

/** Catalogue complet envoyé au téléphone : c'est ce qui reste consultable hors-ligne. */
export interface Snapshot {
  rev: number;
  /** Identifiant du démarrage du serveur qui a produit ce catalogue. */
  epoch: string;
  serverTime: number;
  tools: ToolDTO[];
  locations: LocationDTO[];
  categories: CategoryDTO[];
  statuses: StatusDTO[];
  users: UserRef[];
  /** Transferts en cours uniquement (demandés, validés, en route). */
  transfers: TransferDTO[];
}

export type SyncResponse = { unchanged: true; rev: number; serverTime: number } | Snapshot;

// --- Actions des techniciens (mises en file d'attente hors-ligne) ---

interface ActionBase {
  /** UUID généré par le téléphone : clé d'idempotence côté serveur. */
  id: Id;
  toolId: Id;
  /** Heure du geste, ramenée par le téléphone à l'heure du serveur (voir le moteur de synchro). */
  occurredAt: number;
}

export type Action =
  | (ActionBase & { type: 'take' })
  | (ActionBase & { type: 'return' })
  | (ActionBase & { type: 'deposit'; locationId: Id })
  | (ActionBase & { type: 'status'; statusId: Id })
  | (ActionBase & { type: 'comment'; text: string })
  | (ActionBase & { type: 'transfer_request'; toLocationId: Id; plannedDate: string; remark: string });

export type ActionType = Action['type'];

/** Une action telle que l'interface la décrit, avant que le moteur lui donne id et heure. */
export type ActionInput = Action extends infer A ? (A extends Action ? Omit<A, 'id' | 'occurredAt'> : never) : never;

export type QueuedAction = Action & {
  /** Accepté par le serveur, gardé jusqu'au prochain catalogue pour éviter un retour en arrière à l'écran. */
  acked?: boolean;
};

export interface ActionBatch {
  actions: Action[];
}

export type RejectReason =
  | 'invalid'
  | 'tool_not_found'
  | 'location_not_found'
  | 'status_not_found'
  | 'stale'
  | 'transfer_exists'
  | 'same_location';

export type ActionResult = { id: Id; ok: true; noop: boolean } | { id: Id; ok: false; reason: RejectReason };

export interface ActionsResponse {
  results: ActionResult[];
  rev: number;
}

export interface SyncIssue {
  action: Action;
  reason: RejectReason;
  at: number;
}

// --- Historique ---

export type EventType =
  | 'created'
  | 'taken'
  | 'returned'
  | 'deposited'
  | 'status_changed'
  | 'comment'
  | 'location_set'
  | 'transfer_requested'
  | 'transfer_approved'
  | 'transfer_rescheduled'
  | 'transfer_started'
  | 'transfer_done'
  | 'transfer_cancelled'
  | 'archived'
  | 'restored';

export interface EventPayload {
  fromHolderId?: Id | null;
  fromLocationId?: Id;
  toLocationId?: Id;
  fromStatusId?: Id;
  toStatusId?: Id;
  text?: string;
  transferId?: Id;
  plannedDate?: string;
  remark?: string;
}

export interface EventDTO {
  id: Id;
  toolId: Id;
  type: EventType;
  actorId: Id | null;
  occurredAt: number;
  recordedAt: number;
  payload: EventPayload;
}

export interface Timeline {
  events: EventDTO[];
  /** Libellés résolus côté serveur, y compris pour des éléments archivés depuis. */
  refs: {
    users: Record<Id, string>;
    locations: Record<Id, string>;
    statuses: Record<Id, string>;
  };
}

// --- Alertes mail ---

export const ALERT_TYPES = ['transfer_requested', 'status_changed', 'location_changed'] as const;
export type AlertType = (typeof ALERT_TYPES)[number];

export interface AlertRecipientDTO {
  id: Id;
  alertType: AlertType;
  /** Site concerné (lieu racine), ou null pour tous les sites. */
  siteId: Id | null;
  email: string;
}

export interface EmailDTO {
  id: Id;
  recipient: string;
  subject: string;
  body: string;
  kind: string;
  createdAt: number;
  sentAt: number | null;
  lastError: string | null;
}

// --- Transferts côté admin ---

export interface AdminTransferDTO extends TransferDTO {
  toolName: string;
  toolCode: string;
  requestedByName: string;
}

export type TransferOp =
  | { type: 'approve'; plannedDate?: string }
  | { type: 'reschedule'; plannedDate: string }
  | { type: 'start' }
  | { type: 'complete' }
  | { type: 'cancel' };

// --- Erreurs renvoyées par l'API ({ error: code }), traduites côté interface ---

export type ErrorCode =
  | 'unauthorized'
  | 'forbidden'
  | 'not_found'
  | 'invalid'
  | 'too_many_requests'
  | 'invalid_credentials'
  | 'account_pending'
  | 'account_disabled'
  | 'invalid_token'
  | 'registration_closed'
  | 'email_taken'
  | 'last_admin'
  | 'in_use'
  | 'has_children'
  | 'cycle'
  | 'is_default'
  | 'invalid_transition'
  | 'transfer_exists'
  | 'same_location'
  | 'too_large'
  | 'server_error';

// --- Limites de saisie (validées des deux côtés) ---

export const LIMITS = {
  name: 120,
  description: 2000,
  comment: 1000,
  remark: 500,
  email: 254,
  passwordMin: 8,
  passwordMax: 200,
  batch: 200,
  duplicates: 50,
  /** Tailles maximales des photos après compression sur l'appareil. */
  photoBytes: 400_000,
  thumbBytes: 60_000,
} as const;

/** Configuration publique, lisible avant connexion. */
export interface PublicConfig {
  appName: string;
  publicUrl: string;
  registrationOpen: boolean;
  qrUppercase: boolean;
  /** Faux en mode démo : les mails ne partent pas, l'admin les consulte dans l'interface. */
  smtpConfigured: boolean;
}

export function isIsoDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}
