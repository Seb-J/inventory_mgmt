// Liste des outils avec recherche et filtres. Les filtres vivent dans l'adresse de la page :
// en revenant d'une fiche, on retrouve exactement la même sélection.

import { ActionIcon, Badge, Box, Button, Drawer, Group, Select, Stack, Text, TextInput, UnstyledButton } from '@mantine/core';
import { useDisclosure } from '@mantine/hooks';
import { IconAdjustmentsHorizontal, IconCloudUpload, IconSearch, IconTruck, IconX } from '@tabler/icons-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router';

import { pathLabel, subtreeIds } from '../../shared/tree.ts';
import type { Id, ToolDTO } from '../../shared/types.ts';
import { EmptyState, HolderBadge, Notice, StatusBadge, ToolPhoto } from '../components/common.tsx';
import { TRANSFER_COLORS } from '../components/TransferPanel.tsx';
import { TreeSelect } from '../components/TreeSelect.tsx';
import { useI18n } from '../i18n/index.ts';
import { normalize } from '../lib/format.ts';
import { useMe } from '../state/auth.tsx';
import { useCatalog } from '../state/sync.tsx';
import type { Catalog } from '../state/sync.tsx';

interface Filters {
  q: string;
  mine: boolean;
  location: Id | null;
  category: Id | null;
  status: Id | null;
  /** 'free', 'taken' ou l'identifiant d'une personne. */
  holder: string | null;
}

function searchText(tool: ToolDTO, catalog: Catalog): string {
  const categories = tool.categoryIds.map((id) => catalog.categories.byId.get(id)?.name ?? '').join(' ');
  return normalize(`${tool.name} ${tool.code} ${categories} ${pathLabel(catalog.locations, tool.locationId, ' ')}`);
}

function applyFilters(catalog: Catalog, filters: Filters, meId: Id): ToolDTO[] {
  const words = normalize(filters.q).split(/\s+/).filter(Boolean);
  const locations = filters.location ? subtreeIds(catalog.locations, filters.location) : null;
  const categories = filters.category ? subtreeIds(catalog.categories, filters.category) : null;

  return catalog.view.tools.filter((tool) => {
    if (filters.mine && tool.holderId !== meId) return false;
    if (locations && !locations.has(tool.locationId)) return false;
    if (categories && !tool.categoryIds.some((id) => categories.has(id))) return false;
    if (filters.status && tool.statusId !== filters.status) return false;
    if (filters.holder === 'free' && tool.holderId !== null) return false;
    if (filters.holder === 'taken' && tool.holderId === null) return false;
    if (filters.holder && filters.holder !== 'free' && filters.holder !== 'taken' && tool.holderId !== filters.holder) return false;
    if (words.length > 0) {
      const haystack = searchText(tool, catalog);
      if (!words.every((word) => haystack.includes(word))) return false;
    }
    return true;
  });
}

function ToolRow({ tool, catalog }: { tool: ToolDTO; catalog: Catalog }) {
  const { t } = useI18n();
  const status = catalog.statuses.get(tool.statusId);
  const transfer = catalog.view.transferByTool.get(tool.id);
  return (
    <UnstyledButton component={Link} to={`/t/${tool.code}`} className="tool-row" data-testid="tool-row" data-code={tool.code}>
      <Group wrap="nowrap" gap="sm">
        <ToolPhoto file={tool.thumb} size={52} />
        <Box style={{ flex: 1, minWidth: 0 }}>
          <Text fw={600} lineClamp={1}>
            {tool.name}
          </Text>
          <Text size="xs" c="dimmed" lineClamp={1}>
            {pathLabel(catalog.locations, tool.locationId)}
          </Text>
        </Box>
        <Stack gap={4} align="flex-end" style={{ flexShrink: 0 }}>
          <HolderBadge tool={tool} catalog={catalog} />
          <Group gap={4} wrap="nowrap">
            {catalog.view.pendingToolIds.has(tool.id) && (
              <IconCloudUpload size={16} color="var(--mantine-color-orange-6)" aria-label={t('tool.pending')} />
            )}
            {transfer && <IconTruck size={16} color={`var(--mantine-color-${TRANSFER_COLORS[transfer.state]}-6)`} />}
            {status && !status.isDefault && <StatusBadge status={status} size="xs" />}
          </Group>
        </Stack>
      </Group>
    </UnstyledButton>
  );
}

export function Home() {
  const catalog = useCatalog();
  const { t } = useI18n();
  if (!catalog) return <Notice>{t('list.noCatalog')}</Notice>;
  return <ToolList catalog={catalog} />;
}

function ToolList({ catalog }: { catalog: Catalog }) {
  const { t, tn } = useI18n();
  const me = useMe();
  const [params, setParams] = useSearchParams();
  const [drawerOpen, drawer] = useDisclosure(false);

  // Le texte tapé vit ici, pas dans l'adresse : l'adresse est mise à jour après coup (elle sert à
  // retrouver la recherche en revenant d'une fiche). La lier directement à la zone de saisie faisait
  // perdre des lettres sur un téléphone lent.
  const urlQuery = params.get('q') ?? '';
  const [text, setText] = useState(urlQuery);
  const pushed = useRef({ last: urlQuery, pending: new Set<string>() });
  useEffect(() => {
    const mine = pushed.current;
    if (mine.pending.has(urlQuery)) {
      // Écho d'une de nos propres mises à jour ; à la dernière, plus rien n'est en attente.
      if (urlQuery === mine.last) mine.pending.clear();
      return;
    }
    // Changement venu d'ailleurs (bouton « Outils », « Effacer les filtres ») : la zone de saisie suit.
    mine.last = urlQuery;
    setText(urlQuery);
  }, [urlQuery]);

  const filters: Filters = {
    q: text,
    mine: params.get('mine') === '1',
    location: params.get('loc'),
    category: params.get('cat'),
    status: params.get('status'),
    holder: params.get('holder'),
  };
  const key = params.toString();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` et `text` résument tous les filtres
  const tools = useMemo(() => applyFilters(catalog, filters, me.id), [catalog, key, text, me.id]);

  const setParam = (name: string, value: string | null): void => {
    setParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        if (value) next.set(name, value);
        else next.delete(name);
        return next;
      },
      { replace: true },
    );
  };

  const search = (value: string): void => {
    setText(value);
    pushed.current.last = value;
    pushed.current.pending.add(value);
    setParam('q', value || null);
  };

  const extraFilters = [filters.location, filters.category, filters.status, filters.holder].filter(Boolean).length;
  const reset = (): void => setParams(filters.mine ? { mine: '1' } : {}, { replace: true });

  const holderOptions = [
    { value: 'free', label: t('filter.holder.free') },
    { value: 'taken', label: t('filter.holder.taken') },
    ...catalog.snapshot.users.map((user) => ({ value: user.id, label: user.name })),
  ];

  return (
    <Stack gap="sm">
      <Group gap="xs" wrap="nowrap">
        <TextInput
          value={text}
          onChange={(event) => search(event.currentTarget.value)}
          placeholder={t('list.search')}
          leftSection={<IconSearch size={16} />}
          rightSection={
            text ? (
              <ActionIcon variant="subtle" color="gray" onClick={() => search('')} aria-label={t('list.reset')}>
                <IconX size={16} />
              </ActionIcon>
            ) : null
          }
          style={{ flex: 1 }}
          type="search"
          data-testid="search"
        />
        <Button
          variant={extraFilters > 0 ? 'filled' : 'default'}
          leftSection={<IconAdjustmentsHorizontal size={16} />}
          onClick={drawer.open}
          px="sm"
          data-testid="filters-button"
        >
          {t('list.filters')}
          {extraFilters > 0 && (
            <Badge size="sm" circle ml={6} color="white" c="blue">
              {extraFilters}
            </Badge>
          )}
        </Button>
      </Group>

      <Group justify="space-between">
        <Text size="sm" c="dimmed" data-testid="tool-count">
          {filters.mine ? `${t('nav.mine')} · ` : ''}
          {tn('list.count', tools.length)}
        </Text>
        {(extraFilters > 0 || filters.q) && (
          <Button variant="subtle" size="compact-sm" onClick={reset}>
            {t('list.reset')}
          </Button>
        )}
      </Group>

      {tools.length === 0 ? (
        <EmptyState>{t('list.empty')}</EmptyState>
      ) : (
        <Stack gap={0}>
          {tools.map((tool) => (
            <ToolRow key={tool.id} tool={tool} catalog={catalog} />
          ))}
        </Stack>
      )}

      <Drawer opened={drawerOpen} onClose={drawer.close} title={t('list.filters')} position="bottom" size="auto">
        <Stack gap="sm" pb="md">
          <TreeSelect
            tree={catalog.locations}
            value={filters.location}
            onChange={(value) => setParam('loc', value)}
            label={t('filter.location')}
            clearable
            testId="filter-location"
          />
          <TreeSelect
            tree={catalog.categories}
            value={filters.category}
            onChange={(value) => setParam('cat', value)}
            label={t('filter.category')}
            clearable
            testId="filter-category"
          />
          <Select
            label={t('filter.status')}
            data={catalog.snapshot.statuses.map((s) => ({ value: s.id, label: s.name }))}
            value={filters.status}
            onChange={(value) => setParam('status', value)}
            clearable
            data-testid="filter-status"
          />
          <Select
            label={t('filter.holder')}
            data={holderOptions}
            value={filters.holder}
            onChange={(value) => setParam('holder', value)}
            clearable
            searchable
            data-testid="filter-holder"
          />
          <Group justify="space-between" mt="xs">
            <Button variant="subtle" onClick={reset}>
              {t('list.reset')}
            </Button>
            <Button onClick={drawer.close}>{tn('list.count', tools.length)}</Button>
          </Group>
        </Stack>
      </Drawer>
    </Stack>
  );
}
