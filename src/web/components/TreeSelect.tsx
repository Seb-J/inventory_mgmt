// Choix d'un élément dans une hiérarchie (lieux, catégories). N'importe quel niveau peut être
// choisi ; pour un lieu, choisir un niveau qui en contient d'autres demande confirmation
// (« Tu n'as pas plus précis ? »).

import { Button, Group, Modal, Select, Text } from '@mantine/core';
import { useMemo, useState } from 'react';

import { flatten, isLeaf, pathLabel } from '../../shared/tree.ts';
import type { Tree, TreeNode } from '../../shared/tree.ts';
import type { Id } from '../../shared/types.ts';
import { useI18n } from '../i18n/index.ts';

interface Props<T extends TreeNode> {
  tree: Tree<T>;
  value: Id | null;
  onChange: (value: Id | null) => void;
  label?: string;
  /** Texte du champ vide, quand « Choisir… » ne dit pas assez de quoi il s'agit. */
  placeholder?: string;
  clearable?: boolean;
  required?: boolean;
  error?: string | null;
  /** Demande confirmation quand le niveau choisi a des sous-niveaux. */
  confirmNonLeaf?: boolean;
  /** Éléments à ne pas proposer (pour déplacer un nœud ailleurs que sous lui-même). */
  exclude?: Set<Id>;
  /** Option supplémentaire en tête de liste (« racine », « tous »). */
  nullLabel?: string;
  testId?: string;
}

const NULL_VALUE = '__null__';

export function TreeSelect<T extends TreeNode>(props: Props<T>) {
  const { tree, value, onChange, confirmNonLeaf, exclude, nullLabel } = props;
  const { t } = useI18n();
  const [pending, setPending] = useState<T | null>(null);
  // À la fermeture de la confirmation, le champ ne reprend la main que pour « Préciser » : en la
  // reprenant, il rouvre sa liste (et le clavier du téléphone), ce qui n'a pas de sens après « Garder ».
  const [refocus, setRefocus] = useState(true);

  const { data, depths, names } = useMemo(() => {
    const depths = new Map<string, number>();
    const names = new Map<string, string>();
    const data = flatten(tree)
      .filter(({ node }) => !exclude?.has(node.id))
      .map(({ node, depth }) => {
        depths.set(node.id, depth);
        names.set(node.id, node.name);
        // Le libellé complet sert à l'affichage une fois choisi, et à la recherche.
        return { value: node.id, label: pathLabel(tree, node.id) };
      });
    if (nullLabel) data.unshift({ value: NULL_VALUE, label: nullLabel });
    return { data, depths, names };
  }, [tree, exclude, nullLabel]);

  const choose = (next: string | null): void => {
    if (next === null || next === NULL_VALUE) {
      onChange(null);
      return;
    }
    const node = tree.byId.get(next);
    if (confirmNonLeaf && node && !isLeaf(tree, next)) {
      setRefocus(true);
      setPending(node);
    } else onChange(next);
  };

  return (
    <>
      <Select
        label={props.label}
        placeholder={props.placeholder ?? t('tree.placeholder')}
        data={data}
        value={value ?? (nullLabel ? NULL_VALUE : null)}
        onChange={choose}
        searchable
        clearable={props.clearable}
        required={props.required}
        error={props.error}
        maxDropdownHeight={320}
        data-testid={props.testId}
        renderOption={({ option }) => (
          <Text size="sm" pl={(depths.get(option.value) ?? 0) * 16}>
            {names.get(option.value) ?? option.label}
          </Text>
        )}
      />
      <Modal opened={pending !== null} onClose={() => setPending(null)} title={t('tree.notLeaf.title')} centered returnFocus={refocus}>
        <Text size="sm">{t('tree.notLeaf.body', { name: pending?.name ?? '' })}</Text>
        <Group justify="flex-end" mt="md">
          <Button variant="default" onClick={() => setPending(null)}>
            {t('tree.notLeaf.refine')}
          </Button>
          <Button
            onClick={() => {
              setRefocus(false);
              if (pending) onChange(pending.id);
              setPending(null);
            }}
          >
            {t('tree.notLeaf.keep')}
          </Button>
        </Group>
      </Modal>
    </>
  );
}
