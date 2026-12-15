// Fiches outils : liste filtrable, création, modification, duplication, photo, archivage.
// Tableau sur ordinateur, liste de fiches condensées sur téléphone.

import {
  ActionIcon,
  Badge,
  Box,
  Button,
  Checkbox,
  FileButton,
  Group,
  Menu,
  Modal,
  MultiSelect,
  NumberInput,
  Select,
  Stack,
  Switch,
  Table,
  Text,
  Textarea,
  TextInput,
  Title,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconCopy, IconDots, IconExternalLink, IconPencil, IconPhoto, IconPlus, IconSearch, IconTag, IconTrash } from '@tabler/icons-react';
import { useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { Link, useNavigate } from 'react-router';

import { pathLabel, subtreeIds } from '../../shared/tree.ts';
import { LIMITS } from '../../shared/types.ts';
import type { AdminToolDTO, Id } from '../../shared/types.ts';
import { api, errorMessage } from '../api.ts';
import { EmptyState, locationPath, PageLoader, StatusBadge, ToolPhoto } from '../components/common.tsx';
import { TreeSelect } from '../components/TreeSelect.tsx';
import { useI18n } from '../i18n/index.ts';
import { normalize } from '../lib/format.ts';
import { compressImage } from '../lib/image.ts';
import { useCatalog } from '../state/sync.tsx';
import type { Catalog } from '../state/sync.tsx';
import { useAsyncData, useIsMobile, useRun } from './hooks.ts';
import { LoadError } from './parts.tsx';

type Editing = { mode: 'create' } | { mode: 'edit'; tool: AdminToolDTO } | null;

export function AdminTools() {
  const { t, tn } = useI18n();
  const catalog = useCatalog() as Catalog;
  const navigate = useNavigate();
  const run = useRun();
  const mobile = useIsMobile();
  // Le numéro de révision change à chaque modification du catalogue : la liste se recharge d'elle-même.
  const { data, error, reload } = useAsyncData(() => api.admin.tools.list(), [catalog.snapshot.rev]);

  const [q, setQ] = useState('');
  const [location, setLocation] = useState<Id | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [selected, setSelected] = useState<Set<Id>>(new Set());
  const [editing, setEditing] = useState<Editing>(null);
  const [duplicating, setDuplicating] = useState<AdminToolDTO | null>(null);
  const [archiving, setArchiving] = useState<AdminToolDTO | null>(null);

  const rows = useMemo(() => {
    const words = normalize(q).split(/\s+/).filter(Boolean);
    const locations = location ? subtreeIds(catalog.locations, location) : null;
    return (data ?? []).filter((tool) => {
      if (!showArchived && tool.archivedAt !== null) return false;
      if (locations && !locations.has(tool.locationId)) return false;
      if (status === 'notok' && tool.statusId === catalog.defaultStatusId) return false;
      if (status && status !== 'notok' && tool.statusId !== status) return false;
      if (words.length > 0) {
        const haystack = normalize(`${tool.name} ${tool.code} ${pathLabel(catalog.locations, tool.locationId, ' ')}`);
        if (!words.every((word) => haystack.includes(word))) return false;
      }
      return true;
    });
  }, [data, q, location, status, showArchived, catalog]);

  if (!data) return error ? <LoadError message={error} onRetry={reload} /> : <PageLoader />;

  const selectedRows = rows.filter((tool) => selected.has(tool.id));
  const allSelected = rows.length > 0 && selectedRows.length === rows.length;
  const toggle = (id: Id): void =>
    setSelected((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const printLabels = (tools: AdminToolDTO[]): void => {
    void navigate(`/admin/labels?t=${tools.map((tool) => tool.code).join(',')}`);
  };

  // Communs aux deux présentations : tableau sur ordinateur, liste sur téléphone.
  const selectAll = (
    <Checkbox
      checked={allSelected}
      indeterminate={selectedRows.length > 0 && !allSelected}
      onChange={() => setSelected(allSelected ? new Set() : new Set(rows.map((tool) => tool.id)))}
      aria-label={t('common.all')}
      label={mobile ? t('common.all') : undefined}
      data-testid="select-all"
    />
  );
  const rowMenu = (tool: AdminToolDTO): ReactNode => (
    <Menu position="bottom-end" withinPortal>
      <Menu.Target>
        <ActionIcon variant="subtle" color="gray" aria-label={tool.name} data-testid="row-menu">
          <IconDots size={18} />
        </ActionIcon>
      </Menu.Target>
      <Menu.Dropdown>
        <Menu.Item leftSection={<IconPencil size={16} />} onClick={() => setEditing({ mode: 'edit', tool })}>
          {t('common.edit')}
        </Menu.Item>
        <Menu.Item leftSection={<IconCopy size={16} />} onClick={() => setDuplicating(tool)}>
          {t('admin.tools.duplicate')}
        </Menu.Item>
        <Menu.Item leftSection={<IconTag size={16} />} onClick={() => printLabels([tool])}>
          {t('admin.tree.label')}
        </Menu.Item>
        {tool.archivedAt === null && (
          <Menu.Item leftSection={<IconExternalLink size={16} />} component={Link} to={`/t/${tool.code}`}>
            {t('admin.tools.open')}
          </Menu.Item>
        )}
        <Menu.Divider />
        {tool.archivedAt === null ? (
          <Menu.Item color="red" leftSection={<IconTrash size={16} />} onClick={() => setArchiving(tool)}>
            {t('admin.tools.archive')}
          </Menu.Item>
        ) : (
          <Menu.Item onClick={() => void run(() => api.admin.tools.restore(tool.id), t('common.done')).then(reload)}>
            {t('admin.tools.restore')}
          </Menu.Item>
        )}
      </Menu.Dropdown>
    </Menu>
  );

  return (
    <Stack gap="md">
      <Group justify="space-between">
        <Title order={3}>{t('admin.tools')}</Title>
        <Group gap="xs">
          {selectedRows.length > 0 && (
            <Button variant="default" leftSection={<IconTag size={16} />} onClick={() => printLabels(selectedRows)} data-testid="print-labels">
              {tn('admin.tools.printLabels', selectedRows.length)}
            </Button>
          )}
          <Button leftSection={<IconPlus size={16} />} onClick={() => setEditing({ mode: 'create' })} data-testid="new-tool">
            {t('admin.tools.new')}
          </Button>
        </Group>
      </Group>

      <Group gap="xs" align="flex-end">
        <TextInput
          placeholder={t('list.search')}
          leftSection={<IconSearch size={16} />}
          value={q}
          onChange={(event) => setQ(event.currentTarget.value)}
          w={{ base: '100%', sm: 240 }}
          data-testid="admin-search"
        />
        {/* Sur téléphone, les deux filtres se partagent une ligne. */}
        <Box w={{ base: 'calc(50% - 5px)', sm: 260 }}>
          <TreeSelect tree={catalog.locations} value={location} onChange={setLocation} placeholder={t('tool.location')} clearable />
        </Box>
        <Select
          placeholder={t('filter.status')}
          data={[{ value: 'notok', label: t('admin.tools.notOk') }, ...catalog.snapshot.statuses.map((s) => ({ value: s.id, label: s.name }))]}
          value={status}
          onChange={setStatus}
          clearable
          w={{ base: 'calc(50% - 5px)', sm: 220 }}
        />
        <Switch label={t('admin.tools.showArchived')} checked={showArchived} onChange={(event) => setShowArchived(event.currentTarget.checked)} />
        <Text size="sm" c="dimmed" ml="auto">
          {tn('list.count', rows.length)}
        </Text>
      </Group>

      {rows.length === 0 ? (
        <EmptyState>{t('list.empty')}</EmptyState>
      ) : mobile ? (
        <div data-testid="admin-tool-list">
          <Box className="admin-row">{selectAll}</Box>
          {rows.map((tool) => (
            <Group
              key={tool.id}
              className="admin-row"
              wrap="nowrap"
              align="flex-start"
              gap="sm"
              data-testid="admin-tool-row"
              data-code={tool.code}
              style={tool.archivedAt ? { opacity: 0.55 } : undefined}
            >
              <Checkbox mt={12} checked={selected.has(tool.id)} onChange={() => toggle(tool.id)} aria-label={tool.name} />
              <ToolPhoto file={tool.thumb} size={44} />
              <Stack gap={4} style={{ flex: 1, minWidth: 0 }}>
                <Text size="sm" fw={600} style={{ overflowWrap: 'anywhere' }}>
                  {tool.name}
                </Text>
                <Text size="xs" c="dimmed">
                  <Text span ff="monospace" fw={600}>
                    {tool.code}
                  </Text>{' '}
                  · {locationPath(catalog, tool.locationId)}
                </Text>
                <Group gap={6}>
                  <StatusBadge status={catalog.statuses.get(tool.statusId)} size="xs" />
                  {tool.archivedAt !== null && (
                    <Badge size="xs" color="gray">
                      {t('admin.tools.archived')}
                    </Badge>
                  )}
                  {tool.holderId && <Text size="xs">{catalog.userNames.get(tool.holderId) ?? '?'}</Text>}
                </Group>
              </Stack>
              {rowMenu(tool)}
            </Group>
          ))}
        </div>
      ) : (
        <Table.ScrollContainer minWidth={760}>
          <Table highlightOnHover verticalSpacing="xs">
            <Table.Thead>
              <Table.Tr>
                <Table.Th w={36}>{selectAll}</Table.Th>
                <Table.Th w={48} />
                <Table.Th>{t('common.name')}</Table.Th>
                <Table.Th>{t('tool.code')}</Table.Th>
                <Table.Th>{t('tool.location')}</Table.Th>
                <Table.Th>{t('filter.status')}</Table.Th>
                <Table.Th>{t('filter.holder')}</Table.Th>
                <Table.Th w={48} />
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {rows.map((tool) => (
                <Table.Tr key={tool.id} data-testid="admin-tool-row" data-code={tool.code} style={tool.archivedAt ? { opacity: 0.55 } : undefined}>
                  <Table.Td>
                    <Checkbox checked={selected.has(tool.id)} onChange={() => toggle(tool.id)} aria-label={tool.name} />
                  </Table.Td>
                  <Table.Td>
                    <ToolPhoto file={tool.thumb} size={36} />
                  </Table.Td>
                  <Table.Td>
                    <Text size="sm" fw={600}>
                      {tool.name}
                    </Text>
                    {tool.archivedAt !== null && (
                      <Badge size="xs" color="gray">
                        {t('admin.tools.archived')}
                      </Badge>
                    )}
                  </Table.Td>
                  <Table.Td>
                    <Text size="sm" ff="monospace">
                      {tool.code}
                    </Text>
                  </Table.Td>
                  <Table.Td>
                    <Text size="sm">{locationPath(catalog, tool.locationId)}</Text>
                  </Table.Td>
                  <Table.Td>
                    <StatusBadge status={catalog.statuses.get(tool.statusId)} />
                  </Table.Td>
                  <Table.Td>
                    <Text size="sm">{tool.holderId ? (catalog.userNames.get(tool.holderId) ?? '?') : ''}</Text>
                  </Table.Td>
                  <Table.Td>{rowMenu(tool)}</Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </Table.ScrollContainer>
      )}

      {editing && (
        <ToolEditor
          key={editing.mode === 'edit' ? editing.tool.id : 'new'}
          editing={editing}
          catalog={catalog}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            reload();
          }}
        />
      )}

      {duplicating && (
        <DuplicateModal
          tool={duplicating}
          onClose={() => setDuplicating(null)}
          onDone={() => {
            setDuplicating(null);
            reload();
          }}
        />
      )}

      <Modal opened={archiving !== null} onClose={() => setArchiving(null)} title={t('admin.tools.archive')} centered>
        <Text size="sm">{t('admin.tools.archiveConfirm', { name: archiving?.name ?? '' })}</Text>
        <Group justify="flex-end" mt="md">
          <Button variant="default" onClick={() => setArchiving(null)}>
            {t('common.cancel')}
          </Button>
          <Button
            color="red"
            onClick={() => {
              const tool = archiving;
              setArchiving(null);
              if (tool) void run(() => api.admin.tools.archive(tool.id), t('common.done')).then(reload);
            }}
            data-testid="confirm-archive"
          >
            {t('admin.tools.archive')}
          </Button>
        </Group>
      </Modal>
    </Stack>
  );
}

function DuplicateModal({ tool, onClose, onDone }: { tool: AdminToolDTO; onClose: () => void; onDone: () => void }) {
  const { t, tn } = useI18n();
  const run = useRun();
  const [count, setCount] = useState<number>(1);
  const [busy, setBusy] = useState(false);

  const submit = async (): Promise<void> => {
    setBusy(true);
    const ok = await run(() => api.admin.tools.duplicate(tool.id, count), tn('admin.tools.duplicated', count));
    setBusy(false);
    if (ok) onDone();
  };

  return (
    <Modal opened onClose={onClose} title={`${t('admin.tools.duplicate')} : ${tool.name}`} centered>
      <Stack gap="sm">
        <Text size="sm" c="dimmed">
          {t('admin.tools.duplicateHint')}
        </Text>
        <NumberInput
          label={t('admin.tools.duplicateCount')}
          value={count}
          onChange={(value) => setCount(typeof value === 'number' ? value : 1)}
          min={1}
          max={LIMITS.duplicates}
          allowDecimal={false}
          data-testid="duplicate-count"
        />
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button onClick={() => void submit()} loading={busy} data-testid="duplicate-submit">
            {t('admin.tools.duplicate')}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}

function ToolEditor({
  editing,
  catalog,
  onClose,
  onSaved,
}: {
  editing: Exclude<Editing, null>;
  catalog: Catalog;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t } = useI18n();
  const run = useRun();
  const mobile = useIsMobile();
  // Fiche créée pendant cette session d'édition : si l'envoi de la photo échoue ensuite, un nouvel
  // « Enregistrer » complète cette fiche au lieu d'en créer une seconde.
  const [created, setCreated] = useState<AdminToolDTO | null>(null);
  const existing = editing.mode === 'edit' ? editing.tool : created;

  const [name, setName] = useState(existing?.name ?? '');
  const [description, setDescription] = useState(existing?.description ?? '');
  const [locationId, setLocationId] = useState<Id | null>(existing?.locationId ?? null);
  const [statusId, setStatusId] = useState<string | null>(existing?.statusId ?? catalog.defaultStatusId);
  const [categoryIds, setCategoryIds] = useState<string[]>(existing?.categoryIds ?? []);
  // Photo : inchangée, remplacée par une nouvelle (déjà compressée), ou retirée.
  const [photo, setPhoto] = useState<{ photo: Blob; thumb: Blob } | 'remove' | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!photo || photo === 'remove') {
      setPreview(null);
      return;
    }
    const url = URL.createObjectURL(photo.photo);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [photo]);

  const pickPhoto = (file: File | null): void => {
    if (!file) return;
    compressImage(file)
      .then(setPhoto)
      .catch((error: unknown) => notifications.show({ color: 'red', message: errorMessage(error) }));
  };

  const categoryOptions = useMemo(
    () => catalog.snapshot.categories.map((category) => ({ value: category.id, label: pathLabel(catalog.categories, category.id) })),
    [catalog],
  );

  const valid = name.trim() !== '' && locationId !== null;

  const submit = async (): Promise<void> => {
    if (!valid || !locationId) return;
    setBusy(true);
    const ok = await run(async () => {
      let saved: AdminToolDTO;
      if (!existing) {
        saved = await api.admin.tools.create({ name: name.trim(), description, locationId, statusId: statusId ?? undefined, categoryIds });
        setCreated(saved);
      } else {
        // On n'envoie que ce que l'admin a modifié. Renvoyer le lieu ou le statut affichés à l'ouverture
        // annulerait un dépôt ou un changement de statut fait entre-temps par un technicien.
        const patch: Parameters<typeof api.admin.tools.update>[1] = {};
        if (name.trim() !== existing.name) patch.name = name.trim();
        if (description.trim() !== existing.description) patch.description = description;
        if (locationId !== existing.locationId) patch.locationId = locationId;
        if (statusId && statusId !== existing.statusId) patch.statusId = statusId;
        const before = new Set(existing.categoryIds);
        if (categoryIds.length !== before.size || categoryIds.some((id) => !before.has(id))) patch.categoryIds = categoryIds;
        saved = Object.keys(patch).length > 0 ? await api.admin.tools.update(existing.id, patch) : existing;
        if (created) setCreated(saved);
      }
      if (photo === 'remove') await api.admin.tools.removePhoto(saved.id);
      else if (photo) await api.admin.tools.setPhoto(saved.id, photo);
    }, t('common.saved'));
    setBusy(false);
    if (ok) onSaved();
  };

  const currentPhoto = photo === 'remove' ? null : (existing?.photo ?? null);

  return (
    <Modal opened onClose={onClose} title={editing.mode === 'edit' ? t('admin.tools.edit') : t('admin.tools.new')} size="lg" fullScreen={mobile}>
      <Stack gap="sm">
        <TextInput
          label={t('common.name')}
          value={name}
          onChange={(event) => setName(event.currentTarget.value)}
          maxLength={LIMITS.name}
          required
          data-autofocus
          data-testid="tool-name"
        />
        <TreeSelect
          tree={catalog.locations}
          value={locationId}
          onChange={setLocationId}
          label={t('tool.location')}
          confirmNonLeaf
          required
          testId="tool-location"
        />
        <Select
          label={t('filter.status')}
          data={catalog.snapshot.statuses.map((s) => ({ value: s.id, label: s.name }))}
          value={statusId}
          onChange={setStatusId}
          allowDeselect={false}
          data-testid="tool-status"
        />
        <MultiSelect
          label={t('admin.tools.categories')}
          data={categoryOptions}
          value={categoryIds}
          onChange={setCategoryIds}
          searchable
          clearable
          data-testid="tool-categories"
        />
        <Textarea
          label={t('admin.tools.description')}
          value={description}
          onChange={(event) => setDescription(event.currentTarget.value)}
          maxLength={LIMITS.description}
          autosize
          minRows={2}
          maxRows={8}
          data-testid="tool-description"
        />

        <div>
          <Text size="sm" fw={500} mb={4}>
            {t('admin.tools.photo')}
          </Text>
          <Group gap="sm" align="center">
            {preview ? (
              <img src={preview} alt="" style={{ width: 96, height: 96, objectFit: 'cover', borderRadius: 8 }} data-testid="photo-preview" />
            ) : (
              <ToolPhoto file={currentPhoto} size={96} />
            )}
            <Stack gap={6}>
              <FileButton onChange={pickPhoto} accept="image/*">
                {(props) => (
                  <Button {...props} variant="default" leftSection={<IconPhoto size={16} />} data-testid="photo-pick">
                    {t('admin.tools.photoPick')}
                  </Button>
                )}
              </FileButton>
              {(preview || currentPhoto) && (
                <Button variant="subtle" color="red" size="compact-sm" onClick={() => setPhoto(existing?.photo ? 'remove' : null)}>
                  {t('admin.tools.photoRemove')}
                </Button>
              )}
              {photo && photo !== 'remove' && (
                <Text size="xs" c="dimmed">
                  {Math.round(photo.photo.size / 1024)} Ko + {Math.round(photo.thumb.size / 1024)} Ko
                </Text>
              )}
            </Stack>
          </Group>
        </div>

        <Group justify="flex-end" mt="sm">
          <Button variant="default" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button onClick={() => void submit()} loading={busy} disabled={!valid} data-testid="tool-save">
            {t('common.save')}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
