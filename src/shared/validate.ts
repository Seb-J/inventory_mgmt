// Validation d'une action reçue du réseau, écrite à la main pour pouvoir traiter chaque action
// d'un lot séparément : une action malformée est refusée seule, sans bloquer la file d'attente
// du téléphone.

import type { Action } from './types.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 64;
}

function isText(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.length <= max;
}

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value);
}

/** Renvoie une action propre (champs connus uniquement), ou null si elle est inexploitable. */
export function parseAction(raw: unknown): Action | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const a = raw as Record<string, unknown>;
  if (!isUuid(a.id) || !isId(a.toolId)) return null;
  if (typeof a.occurredAt !== 'number' || !Number.isFinite(a.occurredAt) || a.occurredAt < 0) return null;
  const base = { id: a.id.toLowerCase(), toolId: a.toolId, occurredAt: Math.round(a.occurredAt) };

  switch (a.type) {
    case 'take':
    case 'return':
      return { ...base, type: a.type };
    case 'deposit':
      return isId(a.locationId) ? { ...base, type: 'deposit', locationId: a.locationId } : null;
    case 'status':
      return isId(a.statusId) ? { ...base, type: 'status', statusId: a.statusId } : null;
    case 'comment':
      // La longueur utile est vérifiée par les règles ; ici on borne seulement la taille brute.
      return isText(a.text, 5000) ? { ...base, type: 'comment', text: a.text } : null;
    case 'transfer_request':
      return isId(a.toLocationId) && isText(a.plannedDate, 10) && isText(a.remark, 5000)
        ? { ...base, type: 'transfer_request', toLocationId: a.toLocationId, plannedDate: a.plannedDate, remark: a.remark }
        : null;
    default:
      return null;
  }
}
