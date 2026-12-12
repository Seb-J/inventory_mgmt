// Gestion d'une hiérarchie : lieux (site › zone › tableau) ou catégories. Ajouter, renommer,
// déplacer, supprimer. Pour les lieux, chaque niveau a son mini-code et son étiquette QR.

import { ActionIcon, Button, Group, Menu, Modal, Paper, Stack, Text, TextInput, Title } from '@mantine/core';
import { IconDots, IconPlus } from '@tabler/icons-react';
import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router';

import { flatten, subtreeIds } from '../../shared/tree.ts';
import type { Tree, TreeNode } from '../../shared/tree.ts';
import { LIMITS } from '../../shared/types.ts';
import type { Id } from '../../shared/types.ts';
import { api } from '../api.ts';
import { EmptyState } from '../components/common.tsx';
import { TreeSelect } from '../components/TreeSelect.tsx';
import { useI18n } from '../i18n/index.ts';
import { useCatalog } from '../state/sync.tsx';
import type { Catalog } from '../state/sync.tsx';
import { useRun } from './hooks.ts';

type Dialog =
  | { kind: 'add'; parentId: Id | null }
  | { kind: 'rename'; node: TreeNode }
  | { kind: 'move'; node: TreeNode }
  | { kind: 'delete'; node: TreeNode }
  | null;

export function AdminTree({ kind }: { kind: 'locations' | 'categories' }) {
  const { t } = useI18n();
  const catalog = useCatalog() as Catalog;
  const run = useRun();
  const navigate = useNavigate();
  const tree = catalog[kind] as Tree<TreeNode & { code?: string }>;
  const endpoints = api.admin[kind];
  const rows = useMemo(() => flatten(tree), [tree]);

  const [dialog, setDialog] = useState<Dialog>(null);
  const [name, setName] = useState('');
  const [target, setTarget] = useState<Id | null>(null);
  const [busy, setBusy] = useState(false);

  const open = (next: Exclude<Dialog, null>): void => {
    setName(next.kind === 'rename' ? next.node.name : '');
    setTarget(next.kind === 'move' ? next.node.parentId : null);
    setDialog(next);
  };

  const submit = async (): Promise<void> => {
    if (!dialog) return;
    setBusy(true);
    const ok = await run(async () => {
      if (dialog.kind === 'add') await endpoints.create({ parentId: dialog.parentId, name: name.trim() });
      else if (dialog.kind === 'rename') await endpoints.update(dialog.node.id, { name: name.trim() });
      else if (dialog.kind === 'move') await endpoints.update(dialog.node.id, { parentId: target });
      else await endpoints.remove(dialog.node.id);
    }, t('common.done'));
    setBusy(false);
    if (ok) setDialog(null);
  };

  const needsName = dialog?.kind === 'add' || dialog?.kind === 'rename';
  const title =
    dialog?.kind === 'add'
      ? dialog.parentId
        ? `${t('admin.tree.addChild')} : ${tree.byId.get(dialog.parentId)?.name ?? ''}`
        : t('admin.tree.addRoot')
      : dialog?.kind === 'rename'
        ? t('admin.tree.rename')
        : dialog?.kind === 'move'
          ? `${t('admin.tree.move')} : ${dialog.node.name}`
          : t('common.delete');

  return (
    <Stack gap="md" maw={720}>
      <Group justify="space-between">
        <Title order={3}>{t(kind === 'locations' ? 'admin.locations' : 'admin.categories')}</Title>
        <Button leftSection={<IconPlus size={16} />} onClick={() => open({ kind: 'add', parentId: null })} data-testid="tree-add-root">
          {t('admin.tree.addRoot')}
        </Button>
      </Group>

      {rows.length === 0 ? (
        <EmptyState>{t('admin.tree.empty')}</EmptyState>
      ) : (
        <Paper withBorder radius="md">
          {rows.map(({ node, depth }) => (
            <Group
              key={node.id}
              justify="space-between"
              wrap="nowrap"
              px="sm"
              py={6}
              style={{ borderBottom: '1px solid var(--mantine-color-default-border)' }}
              data-testid="tree-row"
              data-name={node.name}
            >
              <Group gap="sm" wrap="nowrap" pl={depth * 22} style={{ minWidth: 0 }}>
                <Text size="sm" fw={depth === 0 ? 700 : 500} lineClamp={1}>
                  {node.name}
                </Text>
                {node.code && (
                  <Text size="xs" c="dimmed" ff="monospace">
                    {node.code}
                  </Text>
                )}
              </Group>
              <Menu position="bottom-end" withinPortal>
                <Menu.Target>
                  <ActionIcon variant="subtle" color="gray" aria-label={node.name} data-testid="tree-menu">
                    <IconDots size={18} />
                  </ActionIcon>
                </Menu.Target>
                <Menu.Dropdown>
                  <Menu.Item onClick={() => open({ kind: 'add', parentId: node.id })}>{t('admin.tree.addChild')}</Menu.Item>
                  <Menu.Item onClick={() => open({ kind: 'rename', node })}>{t('admin.tree.rename')}</Menu.Item>
                  <Menu.Item onClick={() => open({ kind: 'move', node })}>{t('admin.tree.move')}</Menu.Item>
                  {node.code && <Menu.Item onClick={() => navigate(`/admin/labels?l=${node.code}`)}>{t('admin.tree.label')}</Menu.Item>}
                  <Menu.Divider />
                  <Menu.Item color="red" onClick={() => open({ kind: 'delete', node })}>
                    {t('common.delete')}
                  </Menu.Item>
                </Menu.Dropdown>
              </Menu>
            </Group>
          ))}
        </Paper>
      )}

      <Modal opened={dialog !== null} onClose={() => setDialog(null)} title={title} centered>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <Stack gap="sm">
            {needsName && (
              <TextInput
                label={t('common.name')}
                value={name}
                onChange={(event) => setName(event.currentTarget.value)}
                maxLength={LIMITS.name}
                required
                data-autofocus
                data-testid="tree-name"
              />
            )}
            {dialog?.kind === 'move' && (
              <TreeSelect
                tree={tree}
                value={target}
                onChange={setTarget}
                label={t('admin.tree.moveTo')}
                exclude={subtreeIds(tree, dialog.node.id)}
                nullLabel={t('admin.tree.root')}
              />
            )}
            {dialog?.kind === 'delete' && <Text size="sm">{t('admin.tree.deleteConfirm', { name: dialog.node.name })}</Text>}
            <Group justify="flex-end">
              <Button variant="default" onClick={() => setDialog(null)}>
                {t('common.cancel')}
              </Button>
              <Button
                type="submit"
                loading={busy}
                color={dialog?.kind === 'delete' ? 'red' : undefined}
                disabled={needsName && name.trim() === ''}
                data-testid="tree-submit"
              >
                {dialog?.kind === 'delete' ? t('common.delete') : t('common.save')}
              </Button>
            </Group>
          </Stack>
        </form>
      </Modal>
    </Stack>
  );
}
