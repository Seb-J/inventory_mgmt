// Mails : modèles par langue, file d'envoi en base, destinataires des alertes.
// Un mail est mis en file dans la même transaction que l'événement qui le déclenche ;
// l'envoi réel se fait après coup, avec reprises.

import { ALERT_TYPES } from '../../shared/types.ts';
import type { AlertRecipientDTO, AlertType, EmailDTO, Id, Locale } from '../../shared/types.ts';
import { AppError, HOUR } from '../context.ts';
import type { Ctx } from '../context.ts';

export type MailKind =
  | 'invite'
  | 'reset'
  | 'account_pending'
  | 'transfer_requested'
  | 'status_changed'
  | 'location_changed';

interface Template {
  subject: string;
  body: string;
}

const TEMPLATES: Record<Locale, Record<MailKind, Template>> = {
  fr: {
    invite: {
      subject: '{{app}} : ton compte est prêt',
      body: 'Bonjour {{name}},\n\nUn compte a été créé pour toi sur {{app}}. Choisis ton mot de passe ici (lien valable 7 jours) :\n{{link}}\n',
    },
    reset: {
      subject: '{{app}} : nouveau mot de passe',
      body: 'Bonjour {{name}},\n\nPour choisir un nouveau mot de passe (lien valable 1 heure) :\n{{link}}\n\nSi tu n’as rien demandé, ignore ce message.\n',
    },
    account_pending: {
      subject: '{{app}} : compte à valider ({{name}})',
      body: '{{name}} ({{email}}) vient de créer un compte et attend ta validation :\n{{link}}\n',
    },
    transfer_requested: {
      subject: '{{app}} : demande de transfert, {{tool}}',
      body: '{{by}} demande le transfert de « {{tool}} » ({{code}}).\n\nDe : {{from}}\nVers : {{to}}\nDate souhaitée : {{date}}\nRemarque : {{remark}}\n\nÀ traiter ici :\n{{link}}\n',
    },
    status_changed: {
      subject: '{{app}} : {{tool}} passe en « {{to}} »',
      body: '{{by}} a changé le statut de « {{tool}} » ({{code}}).\n\nAvant : {{from}}\nMaintenant : {{to}}\nLieu : {{location}}\n\n{{link}}\n',
    },
    location_changed: {
      subject: '{{app}} : {{tool}} déposé à {{to}}',
      body: '{{by}} a déposé « {{tool}} » ({{code}}) sur un autre lieu.\n\nAvant : {{from}}\nMaintenant : {{to}}\n\n{{link}}\n',
    },
  },
  en: {
    invite: {
      subject: '{{app}}: your account is ready',
      body: 'Hello {{name}},\n\nAn account was created for you on {{app}}. Choose your password here (link valid for 7 days):\n{{link}}\n',
    },
    reset: {
      subject: '{{app}}: new password',
      body: 'Hello {{name}},\n\nChoose a new password here (link valid for 1 hour):\n{{link}}\n\nIf you did not ask for this, ignore this message.\n',
    },
    account_pending: {
      subject: '{{app}}: account to approve ({{name}})',
      body: '{{name}} ({{email}}) just created an account and is waiting for your approval:\n{{link}}\n',
    },
    transfer_requested: {
      subject: '{{app}}: transfer request, {{tool}}',
      body: '{{by}} requests the transfer of "{{tool}}" ({{code}}).\n\nFrom: {{from}}\nTo: {{to}}\nRequested date: {{date}}\nNote: {{remark}}\n\nHandle it here:\n{{link}}\n',
    },
    status_changed: {
      subject: '{{app}}: {{tool}} is now "{{to}}"',
      body: '{{by}} changed the status of "{{tool}}" ({{code}}).\n\nBefore: {{from}}\nNow: {{to}}\nLocation: {{location}}\n\n{{link}}\n',
    },
    location_changed: {
      subject: '{{app}}: {{tool}} dropped at {{to}}',
      body: '{{by}} dropped "{{tool}}" ({{code}}) at another location.\n\nBefore: {{from}}\nNow: {{to}}\n\n{{link}}\n',
    },
  },
  nl: {
    invite: {
      subject: '{{app}}: je account is klaar',
      body: 'Hallo {{name}},\n\nEr is een account voor je aangemaakt op {{app}}. Kies hier je wachtwoord (link 7 dagen geldig):\n{{link}}\n',
    },
    reset: {
      subject: '{{app}}: nieuw wachtwoord',
      body: 'Hallo {{name}},\n\nKies hier een nieuw wachtwoord (link 1 uur geldig):\n{{link}}\n\nHeb je dit niet aangevraagd? Negeer dan dit bericht.\n',
    },
    account_pending: {
      subject: '{{app}}: account goed te keuren ({{name}})',
      body: '{{name}} ({{email}}) heeft een account aangemaakt en wacht op je goedkeuring:\n{{link}}\n',
    },
    transfer_requested: {
      subject: '{{app}}: transferaanvraag, {{tool}}',
      body: '{{by}} vraagt de transfer van "{{tool}}" ({{code}}).\n\nVan: {{from}}\nNaar: {{to}}\nGewenste datum: {{date}}\nOpmerking: {{remark}}\n\nBehandel het hier:\n{{link}}\n',
    },
    status_changed: {
      subject: '{{app}}: {{tool}} is nu "{{to}}"',
      body: '{{by}} heeft de status van "{{tool}}" ({{code}}) gewijzigd.\n\nVoor: {{from}}\nNu: {{to}}\nLocatie: {{location}}\n\n{{link}}\n',
    },
    location_changed: {
      subject: '{{app}}: {{tool}} achtergelaten in {{to}}',
      body: '{{by}} heeft "{{tool}}" ({{code}}) op een andere locatie achtergelaten.\n\nVoor: {{from}}\nNu: {{to}}\n\n{{link}}\n',
    },
  },
};

/**
 * Remplit un modèle. Chaque valeur est ramenée sur une seule ligne : un nom d'outil, de personne ou
 * une remarque ne doit pouvoir ni injecter un en-tête dans le sujet, ni faire passer son propre
 * texte pour un paragraphe du message.
 */
function fill(template: string, vars: Record<string, string>): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_, key: string) => (vars[key] ?? '').replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ').trim());
}

export function queueEmail(ctx: Ctx, kind: MailKind, locale: Locale, recipient: string, vars: Record<string, string>): void {
  const template = TEMPLATES[locale][kind];
  const all = { app: ctx.config.appName, ...vars };
  ctx.db.run(
    'INSERT INTO emails (id, recipient, subject, body, kind, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    ctx.uuid(),
    recipient,
    fill(template.subject, all).slice(0, 200),
    fill(template.body, all),
    kind,
    ctx.now(),
  );
}

// --- Destinataires des alertes : une liste par type d'alerte et par site ---

interface RecipientRow {
  id: Id;
  alert_type: AlertType;
  site_id: Id | null;
  email: string;
}

export function listAlertRecipients(ctx: Ctx): AlertRecipientDTO[] {
  return ctx.db
    .all<RecipientRow>('SELECT id, alert_type, site_id, email FROM alert_recipients ORDER BY alert_type, email')
    .map((r) => ({ id: r.id, alertType: r.alert_type, siteId: r.site_id, email: r.email }));
}

export function addAlertRecipient(ctx: Ctx, input: { alertType: AlertType; siteId: Id | null; email: string }): AlertRecipientDTO {
  if (!ALERT_TYPES.includes(input.alertType)) throw new AppError('invalid');
  const email = input.email.trim().toLowerCase();
  if (input.siteId !== null) {
    const site = ctx.db.get<{ parent_id: Id | null }>('SELECT parent_id FROM locations WHERE id = ? AND archived_at IS NULL', input.siteId);
    // Un site est un lieu racine : les alertes ne se règlent pas zone par zone.
    if (!site || site.parent_id !== null) throw new AppError('invalid', 'site');
  }
  const existing = ctx.db.get<RecipientRow>(
    'SELECT id, alert_type, site_id, email FROM alert_recipients WHERE alert_type = ? AND email = ? AND site_id IS ?',
    input.alertType,
    email,
    input.siteId,
  );
  if (existing) return { id: existing.id, alertType: existing.alert_type, siteId: existing.site_id, email: existing.email };
  const id = ctx.uuid();
  ctx.db.run('INSERT INTO alert_recipients (id, alert_type, site_id, email) VALUES (?, ?, ?, ?)', id, input.alertType, input.siteId, email);
  return { id, alertType: input.alertType, siteId: input.siteId, email };
}

export function removeAlertRecipient(ctx: Ctx, id: Id): void {
  ctx.db.run('DELETE FROM alert_recipients WHERE id = ?', id);
}

/** Destinataires d'une alerte : ceux du ou des sites concernés, plus ceux inscrits pour tous les sites. */
export function alertRecipients(ctx: Ctx, type: AlertType, siteIds: Array<Id | null>): string[] {
  const sites = new Set(siteIds.filter((s): s is Id => s !== null));
  const emails = new Set<string>();
  for (const row of ctx.db.all<RecipientRow>('SELECT id, alert_type, site_id, email FROM alert_recipients WHERE alert_type = ?', type)) {
    if (row.site_id === null || sites.has(row.site_id)) emails.add(row.email);
  }
  return [...emails].sort();
}

export function queueAlert(ctx: Ctx, type: AlertType, siteIds: Array<Id | null>, vars: Record<string, string>): void {
  for (const email of alertRecipients(ctx, type, siteIds)) {
    queueEmail(ctx, type, ctx.config.alertLocale, email, vars);
  }
}

// --- Envoi ---

export interface MailTransport {
  /** Vrai si les mails partent réellement (SMTP). Faux en mode démo, où ils restent consultables par l'admin. */
  readonly real: boolean;
  send(mail: { to: string; subject: string; text: string }): Promise<void>;
}

interface EmailRow {
  id: Id;
  recipient: string;
  subject: string;
  body: string;
  kind: string;
  created_at: number;
  sent_at: number | null;
  attempts: number;
  last_error: string | null;
}

const MAX_ATTEMPTS = 10;
const SECRET_KINDS = new Set<string>(['invite', 'reset']);
const REDACTED = '[lien personnel, non affiché]';

/** Envoie les mails en attente. Renvoie le nombre de mails partis. */
export async function processEmailQueue(ctx: Ctx, transport: MailTransport, batch = 20): Promise<number> {
  const pending = ctx.db.all<EmailRow>(
    'SELECT * FROM emails WHERE sent_at IS NULL AND attempts < ? AND next_attempt_at <= ? ORDER BY created_at LIMIT ?',
    MAX_ATTEMPTS,
    ctx.now(),
    batch,
  );
  let sent = 0;
  for (const mail of pending) {
    try {
      await transport.send({ to: mail.recipient, subject: mail.subject, text: mail.body });
      // Une fois parti pour de bon, un lien de connexion n'a plus rien à faire en base.
      const body = transport.real && SECRET_KINDS.has(mail.kind) ? REDACTED : mail.body;
      ctx.db.run('UPDATE emails SET sent_at = ?, body = ?, last_error = NULL WHERE id = ?', ctx.now(), body, mail.id);
      sent += 1;
    } catch (error) {
      const attempts = mail.attempts + 1;
      const delay = Math.min(2 ** attempts * 60_000, 6 * HOUR);
      // Abandonné : le lien qu'il contenait ne doit pas traîner en base.
      const abandoned = attempts >= MAX_ATTEMPTS && SECRET_KINDS.has(mail.kind);
      ctx.db.run(
        'UPDATE emails SET attempts = ?, next_attempt_at = ?, last_error = ?, body = ? WHERE id = ?',
        attempts,
        ctx.now() + delay,
        String(error instanceof Error ? error.message : error).slice(0, 500),
        abandoned ? REDACTED : mail.body,
        mail.id,
      );
    }
  }
  return sent;
}

/**
 * Journal des mails pour les admins. Quand les mails partent réellement (`maskSecrets`), le contenu
 * des invitations et des liens de mot de passe n'est jamais montré, même en attente d'envoi : un
 * admin ne doit pas pouvoir lire le lien personnel d'un autre. En mode démo, sans SMTP, ils restent
 * visibles : c'est le seul moyen de les transmettre.
 */
export function listEmails(ctx: Ctx, limit = 100, maskSecrets = false): EmailDTO[] {
  return ctx.db
    .all<EmailRow>('SELECT * FROM emails ORDER BY created_at DESC, id LIMIT ?', Math.min(Math.max(limit, 1), 500))
    .map((r) => ({
      id: r.id,
      recipient: r.recipient,
      subject: r.subject,
      body: maskSecrets && SECRET_KINDS.has(r.kind) ? REDACTED : r.body,
      kind: r.kind,
      createdAt: r.created_at,
      sentAt: r.sent_at,
      lastError: r.last_error,
    }));
}
