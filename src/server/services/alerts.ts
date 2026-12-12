// Mails d'alerte déclenchés par la vie des outils. Un seul endroit pour les construire : qu'un
// changement vienne d'un technicien sur son téléphone ou d'un admin sur son ordinateur, les mêmes
// destinataires reçoivent le même message.

import type { Id } from '../../shared/types.ts';
import type { Ctx } from '../context.ts';
import { listStatuses, locationLabel, locationTree, siteIdOf } from './core.ts';
import { queueAlert } from './mail.ts';

interface ToolRef {
  name: string;
  code: string;
}

function toolVars(ctx: Ctx, tool: ToolRef, by: string): Record<string, string> {
  return { tool: tool.name, code: tool.code, by, link: `${ctx.config.publicUrl}/t/${tool.code}` };
}

/** Prévient seulement si le nouveau statut est coché « alerte mail ». */
export function alertStatusChanged(ctx: Ctx, tool: ToolRef & { locationId: Id }, fromStatusId: Id, toStatusId: Id, by: string): void {
  const statuses = listStatuses(ctx, true);
  const to = statuses.find((s) => s.id === toStatusId);
  if (!to?.emailAlert) return;
  const tree = locationTree(ctx, true);
  queueAlert(ctx, 'status_changed', [siteIdOf(tree, tool.locationId)], {
    ...toolVars(ctx, tool, by),
    from: statuses.find((s) => s.id === fromStatusId)?.name ?? '?',
    to: to.name,
    location: locationLabel(tree, tool.locationId),
  });
}

/** Prévient le site de départ et le site d'arrivée. */
export function alertLocationChanged(ctx: Ctx, tool: ToolRef, fromLocationId: Id, toLocationId: Id, by: string): void {
  if (fromLocationId === toLocationId) return;
  const tree = locationTree(ctx, true);
  queueAlert(ctx, 'location_changed', [siteIdOf(tree, fromLocationId), siteIdOf(tree, toLocationId)], {
    ...toolVars(ctx, tool, by),
    from: locationLabel(tree, fromLocationId),
    to: locationLabel(tree, toLocationId),
  });
}

export function alertTransferRequested(
  ctx: Ctx,
  tool: ToolRef,
  transfer: { fromLocationId: Id; toLocationId: Id; plannedDate: string; remark: string },
  by: string,
): void {
  const tree = locationTree(ctx, true);
  queueAlert(ctx, 'transfer_requested', [siteIdOf(tree, transfer.fromLocationId), siteIdOf(tree, transfer.toLocationId)], {
    ...toolVars(ctx, tool, by),
    from: locationLabel(tree, transfer.fromLocationId),
    to: locationLabel(tree, transfer.toLocationId),
    date: transfer.plannedDate.split('-').reverse().join('/'),
    remark: transfer.remark || '-',
    link: `${ctx.config.publicUrl}/admin/transfers`,
  });
}
