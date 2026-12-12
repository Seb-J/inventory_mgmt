// Règles métier pures, exécutées à l'identique sur le téléphone (affichage immédiat, hors-ligne)
// et sur le serveur (qui fait foi). Aucune dépendance, aucun effet de bord.

import { isIsoDate, LIMITS } from './types.ts';
import type { Action, Id, RejectReason, ToolState } from './types.ts';

export interface RuleContext {
  actorId: Id;
  /** Heure effective du geste (celle du téléphone, corrigée par le serveur). */
  at: number;
  hasLocation: (id: Id) => boolean;
  hasStatus: (id: Id) => boolean;
  /** Un transfert est déjà demandé, validé ou en route pour cet outil. */
  activeTransfer: boolean;
}

export type RuleResult =
  /** `noop` : rien à inscrire dans l'historique. `next` peut malgré tout différer (horodatage confirmé). */
  | { ok: true; noop: boolean; next: ToolState }
  | { ok: false; reason: RejectReason };

/**
 * Les horloges de deux téléphones ne sont jamais parfaitement d'accord. En dessous de cet écart,
 * deux gestes sont tenus pour simultanés et c'est l'ordre d'arrivée au serveur qui tranche.
 */
export const CLOCK_TOLERANCE = 5000;

const isStale = (at: number, since: number): boolean => at < since - CLOCK_TOLERANCE;

const reject = (reason: RejectReason): RuleResult => ({ ok: false, reason });
const done = (next: ToolState): RuleResult => ({ ok: true, noop: false, next });
const nothing = (next: ToolState): RuleResult => ({ ok: true, noop: true, next });

/**
 * Applique une action à l'état d'un outil.
 *
 * Les actions peuvent arriver en retard (téléphone hors réseau). Une action plus ancienne que le
 * dernier changement connu ne doit jamais l'écraser : elle est soit ignorée, soit refusée (`stale`).
 */
export function applyAction(tool: ToolState, action: Action, ctx: RuleContext): RuleResult {
  const { actorId, at } = ctx;

  switch (action.type) {
    case 'take': {
      if (tool.holderId === actorId) return nothing(tool);
      // Quelqu'un a pris ou rangé l'outil après ce geste : la prise n'est plus d'actualité.
      if (isStale(at, tool.holderSince)) return reject('stale');
      // Outil libre, ou au nom d'un collègue (« Je reprends ») : le dernier scan fait foi.
      return done({ ...tool, holderId: actorId, holderSince: Math.max(at, tool.holderSince) });
    }

    case 'return': {
      // Ranger un outil pris par un collègue est permis. Si un autre geste est plus récent, on ignore.
      if (isStale(at, tool.holderSince)) return nothing(tool);
      const since = Math.max(at, tool.holderSince);
      // Déjà libre : on retient quand même l'heure, c'est la preuve qu'il était à sa place à ce moment-là.
      if (tool.holderId === null) return nothing({ ...tool, holderSince: since });
      return done({ ...tool, holderId: null, holderSince: since });
    }

    case 'deposit': {
      if (!ctx.hasLocation(action.locationId)) return reject('location_not_found');
      if (isStale(at, tool.holderSince) || isStale(at, tool.locationSince)) return reject('stale');
      const since = Math.max(at, tool.holderSince, tool.locationSince);
      const sameLocation = tool.locationId === action.locationId;
      if (sameLocation && tool.holderId === null) return nothing({ ...tool, holderSince: since });
      return done({
        ...tool,
        holderId: null,
        holderSince: since,
        locationId: action.locationId,
        locationSince: sameLocation ? tool.locationSince : since,
      });
    }

    case 'status': {
      if (!ctx.hasStatus(action.statusId)) return reject('status_not_found');
      if (tool.statusId === action.statusId) return nothing(tool);
      // Quelqu'un a changé le statut après ce signalement : on ne l'écrase pas, mais on ne l'avale pas
      // non plus. Refusé, il est montré à son auteur, qui peut le refaire en connaissance de cause.
      if (isStale(at, tool.statusSince)) return reject('stale');
      return done({ ...tool, statusId: action.statusId, statusSince: Math.max(at, tool.statusSince) });
    }

    case 'comment': {
      const text = action.text.trim();
      if (text === '' || text.length > LIMITS.comment) return reject('invalid');
      return done(tool);
    }

    case 'transfer_request': {
      if (!isIsoDate(action.plannedDate) || action.remark.length > LIMITS.remark) return reject('invalid');
      if (!ctx.hasLocation(action.toLocationId)) return reject('location_not_found');
      if (ctx.activeTransfer) return reject('transfer_exists');
      if (action.toLocationId === tool.locationId) return reject('same_location');
      return done(tool);
    }
  }
}

export function sameState(a: ToolState, b: ToolState): boolean {
  return (
    a.holderId === b.holderId &&
    a.holderSince === b.holderSince &&
    a.locationId === b.locationId &&
    a.locationSince === b.locationSince &&
    a.statusId === b.statusId &&
    a.statusSince === b.statusSince
  );
}

export function pickState(t: ToolState): ToolState {
  return {
    holderId: t.holderId,
    holderSince: t.holderSince,
    locationId: t.locationId,
    locationSince: t.locationSince,
    statusId: t.statusId,
    statusSince: t.statusSince,
  };
}
