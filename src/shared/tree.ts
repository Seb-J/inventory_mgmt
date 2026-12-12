// Outils pour les deux hiérarchies (lieux, catégories) : chemins, descendants, racine.

import type { Id } from './types.ts';

export interface TreeNode {
  id: Id;
  parentId: Id | null;
  name: string;
  sortOrder: number;
}

export interface Tree<T extends TreeNode> {
  byId: Map<Id, T>;
  children: Map<Id | null, T[]>;
}

export function buildTree<T extends TreeNode>(nodes: readonly T[]): Tree<T> {
  const byId = new Map<Id, T>();
  for (const n of nodes) byId.set(n.id, n);
  const children = new Map<Id | null, T[]>();
  for (const n of nodes) {
    // Un parent inconnu (archivé) ne doit pas faire disparaître la branche : on la rattache à la racine.
    const key = n.parentId !== null && byId.has(n.parentId) ? n.parentId : null;
    const list = children.get(key);
    if (list) list.push(n);
    else children.set(key, [n]);
  }
  for (const list of children.values()) {
    list.sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
  }
  return { byId, children };
}

/** Chaîne des ancêtres, de la racine jusqu'au nœud lui-même. Vide si l'identifiant est inconnu. */
export function ancestors<T extends TreeNode>(tree: Tree<T>, id: Id): T[] {
  const chain: T[] = [];
  const seen = new Set<Id>();
  let current = tree.byId.get(id);
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    chain.unshift(current);
    current = current.parentId === null ? undefined : tree.byId.get(current.parentId);
  }
  return chain;
}

export function pathLabel<T extends TreeNode>(tree: Tree<T>, id: Id, separator = ' › '): string {
  return ancestors(tree, id)
    .map((n) => n.name)
    .join(separator);
}

/** Le site d'un lieu est son ancêtre racine. */
export function rootOf<T extends TreeNode>(tree: Tree<T>, id: Id): T | undefined {
  return ancestors(tree, id)[0];
}

/** Le nœud et toute sa descendance. */
export function subtreeIds<T extends TreeNode>(tree: Tree<T>, id: Id): Set<Id> {
  const out = new Set<Id>();
  const stack = [id];
  while (stack.length > 0) {
    const current = stack.pop() as Id;
    if (out.has(current)) continue;
    out.add(current);
    for (const child of tree.children.get(current) ?? []) stack.push(child.id);
  }
  return out;
}

export function isLeaf<T extends TreeNode>(tree: Tree<T>, id: Id): boolean {
  return (tree.children.get(id) ?? []).length === 0;
}

/** Parcours en profondeur, dans l'ordre d'affichage, avec le niveau d'indentation. */
export function flatten<T extends TreeNode>(tree: Tree<T>): Array<{ node: T; depth: number }> {
  const out: Array<{ node: T; depth: number }> = [];
  const visit = (parent: Id | null, depth: number): void => {
    for (const node of tree.children.get(parent) ?? []) {
      out.push({ node, depth });
      visit(node.id, depth + 1);
    }
  };
  visit(null, 0);
  return out;
}

/** Vrai si déplacer `id` sous `newParentId` créerait une boucle. */
export function wouldCycle<T extends TreeNode>(tree: Tree<T>, id: Id, newParentId: Id | null): boolean {
  if (newParentId === null) return false;
  return subtreeIds(tree, id).has(newParentId);
}
