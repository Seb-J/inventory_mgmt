// Ce que l'écran affiche : le dernier catalogue reçu du serveur, sur lequel on rejoue les actions
// encore en file d'attente. Pur et déterministe, donc testable sans navigateur.

import { applyAction } from './rules.ts';
import { ACTIVE_TRANSFER_STATES } from './types.ts';
import type { Id, QueuedAction, Snapshot, ToolDTO, TransferDTO } from './types.ts';

export interface View {
  tools: ToolDTO[];
  toolsById: Map<Id, ToolDTO>;
  /** Transfert en cours par outil (au plus un). */
  transferByTool: Map<Id, TransferDTO>;
  /** Outils dont au moins une action n'a pas encore été confirmée par le serveur. */
  pendingToolIds: Set<Id>;
}

export function computeView(snapshot: Snapshot, outbox: readonly QueuedAction[], userId: Id): View {
  const toolsById = new Map<Id, ToolDTO>();
  for (const tool of snapshot.tools) toolsById.set(tool.id, tool);

  const locationIds = new Set(snapshot.locations.map((l) => l.id));
  const statusIds = new Set(snapshot.statuses.map((s) => s.id));

  const transferByTool = new Map<Id, TransferDTO>();
  for (const transfer of snapshot.transfers) {
    if (ACTIVE_TRANSFER_STATES.includes(transfer.state)) transferByTool.set(transfer.toolId, transfer);
  }

  const pendingToolIds = new Set<Id>();

  for (const action of outbox) {
    const tool = toolsById.get(action.toolId);
    if (!tool) continue;
    if (!action.acked) pendingToolIds.add(tool.id);

    const result = applyAction(tool, action, {
      actorId: userId,
      at: action.occurredAt,
      hasLocation: (id) => locationIds.has(id),
      hasStatus: (id) => statusIds.has(id),
      activeTransfer: transferByTool.has(tool.id),
    });
    if (!result.ok) continue;

    toolsById.set(tool.id, { ...tool, ...result.next });

    if (action.type === 'transfer_request') {
      transferByTool.set(tool.id, {
        id: action.id,
        toolId: tool.id,
        requestedBy: userId,
        fromLocationId: tool.locationId,
        toLocationId: action.toLocationId,
        plannedDate: action.plannedDate,
        remark: action.remark,
        state: 'requested',
        createdAt: action.occurredAt,
        updatedAt: action.occurredAt,
      });
    }
  }

  // On garde l'ordre du catalogue pour que la liste ne saute pas quand un état change.
  const tools = snapshot.tools.map((t) => toolsById.get(t.id) as ToolDTO);
  return { tools, toolsById, transferByTool, pendingToolIds };
}
