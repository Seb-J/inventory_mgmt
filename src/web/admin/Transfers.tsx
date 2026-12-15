// Suivi des transferts sur un calendrier unique. Les outils qui partent le même jour vers le même
// site forment un seul bloc (« 7 outils → Site Sud »), d'une couleur par destination ; un clic
// l'ouvre pour valider, mettre en route, déclarer l'arrivée ou changer la date. Sur téléphone, le
// calendrier s'ouvre en liste (la grille du mois reste à un bouton) et le détail d'un groupe en fiches.

import type { EventClickArg, EventDropArg, EventInput } from '@fullcalendar/core';
import frLocale from '@fullcalendar/core/locales/fr';
import nlLocale from '@fullcalendar/core/locales/nl';
import dayGridPlugin from '@fullcalendar/daygrid';
import interactionPlugin from '@fullcalendar/interaction';
import listPlugin from '@fullcalendar/list';
import FullCalendar from '@fullcalendar/react';
import { Badge, Button, Group, Modal, Paper, Stack, Table, Text, TextInput, Title } from '@mantine/core';
import { useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';

import { rootOf } from '../../shared/tree.ts';
import { ACTIVE_TRANSFER_STATES } from '../../shared/types.ts';
import type { AdminTransferDTO, Id, TransferOp } from '../../shared/types.ts';
import { api } from '../api.ts';
import { locationPath } from '../components/common.tsx';
import { TRANSFER_COLORS } from '../components/TransferPanel.tsx';
import { useI18n } from '../i18n/index.ts';
import { formatDay, todayIso } from '../lib/format.ts';
import { useCatalog } from '../state/sync.tsx';
import type { Catalog } from '../state/sync.tsx';
import { useAsyncData, useIsMobile, useRun } from './hooks.ts';
import { LoadError } from './parts.tsx';

const SITE_COLORS = ['#1971c2', '#2f9e44', '#e8590c', '#9c36b5', '#0c8599', '#c2255c', '#5f3dc4', '#846000'];

interface TransferGroup {
  key: string;
  date: string;
  siteId: Id;
  transfers: AdminTransferDTO[];
}

function groupKey(date: string, siteId: Id): string {
  return `${date}|${siteId}`;
}

export function AdminTransfers() {
  const { t, tn, locale } = useI18n();
  const catalog = useCatalog() as Catalog;
  const run = useRun();
  const mobile = useIsMobile();
  const [range, setRange] = useState({ from: todayIso(-45), to: todayIso(75) });
  const { data, error, reload } = useAsyncData(() => api.admin.transfers.list(range), [range.from, range.to, catalog.snapshot.rev]);
  const [openKey, setOpenKey] = useState<string | null>(null);

  const siteOf = (locationId: Id): Id => rootOf(catalog.locations, locationId)?.id ?? locationId;
  const siteColor = (siteId: Id): string => {
    const index = (catalog.locations.children.get(null) ?? []).findIndex((site) => site.id === siteId);
    return SITE_COLORS[(index < 0 ? 0 : index) % SITE_COLORS.length] as string;
  };

  const groups = useMemo(() => {
    const map = new Map<string, TransferGroup>();
    for (const transfer of data ?? []) {
      if (transfer.state === 'cancelled') continue;
      const siteId = siteOf(transfer.toLocationId);
      const key = groupKey(transfer.plannedDate, siteId);
      const group = map.get(key);
      if (group) group.transfers.push(transfer);
      else map.set(key, { key, date: transfer.plannedDate, siteId, transfers: [transfer] });
    }
    return map;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- siteOf ne dépend que du catalogue
  }, [data, catalog]);

  const events: EventInput[] = useMemo(
    () =>
      [...groups.values()].map((group) => {
        const active = group.transfers.some((transfer) => ACTIVE_TRANSFER_STATES.includes(transfer.state));
        const color = siteColor(group.siteId);
        return {
          id: group.key,
          title: tn('admin.transfers.group', group.transfers.length, { to: catalog.locations.byId.get(group.siteId)?.name ?? '?' }),
          start: group.date,
          allDay: true,
          backgroundColor: active ? color : 'transparent',
          borderColor: color,
          textColor: active ? '#fff' : color,
          // Un groupe entièrement arrivé ne se déplace plus.
          editable: active,
        };
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- siteColor ne dépend que du catalogue
    [groups, catalog, tn],
  );

  const todo = (data ?? []).filter((transfer) => transfer.state === 'requested');
  const opened = openKey ? groups.get(openKey) : undefined;

  const apply = async (ids: Id[], op: TransferOp): Promise<boolean> => {
    const ok = await run(() => api.admin.transfers.op(ids, op), t('common.done'));
    reload();
    return ok;
  };

  const onDrop = (info: EventDropArg): void => {
    const group = groups.get(info.event.id);
    const date = info.event.startStr.slice(0, 10);
    const ids = group?.transfers.filter((transfer) => ACTIVE_TRANSFER_STATES.includes(transfer.state)).map((transfer) => transfer.id) ?? [];
    if (ids.length === 0) {
      info.revert();
      return;
    }
    void apply(ids, { type: 'reschedule', plannedDate: date }).then((ok) => {
      if (!ok) info.revert();
    });
  };

  if (!data && error) return <LoadError message={error} onRetry={reload} />;

  return (
    <Stack gap="md">
      <Title order={3}>{t('admin.transfers')}</Title>

      <Paper withBorder p="sm" radius="md" data-testid="transfers-todo">
        <Stack gap="xs">
          <Group gap="xs">
            <Title order={5}>{t('admin.transfers.todo')}</Title>
            <Badge color={todo.length > 0 ? 'red' : 'gray'}>{todo.length}</Badge>
          </Group>
          {todo.length === 0 ? (
            <Text size="sm" c="dimmed">
              {t('admin.transfers.none')}
            </Text>
          ) : (
            todo.map((transfer) => (
              <Group key={transfer.id} justify="flex-end" gap="xs" data-testid="todo-row">
                <Text size="sm" style={{ flex: '1 1 240px', minWidth: 0 }}>
                  <b>{transfer.toolName}</b> → {locationPath(catalog, transfer.toLocationId)} · {formatDay(transfer.plannedDate, locale)} ·{' '}
                  {transfer.requestedByName}
                </Text>
                <Group gap="xs" wrap="nowrap">
                  <Button size="compact-sm" color="green" onClick={() => void apply([transfer.id], { type: 'approve' })} data-testid="todo-approve">
                    {t('admin.transfers.approve')}
                  </Button>
                  <Button
                    size="compact-sm"
                    variant="default"
                    onClick={() => setOpenKey(groupKey(transfer.plannedDate, siteOf(transfer.toLocationId)))}
                  >
                    …
                  </Button>
                </Group>
              </Group>
            ))
          )}
        </Stack>
      </Paper>

      {/* Le glisser-déposer ne vaut que pour la grille : sur téléphone, la date se change dans le groupe. */}
      <Text size="xs" c="dimmed" visibleFrom="sm">
        {t('admin.transfers.dragHint')}
      </Text>
      <Paper withBorder p={{ base: 'xs', sm: 'sm' }} radius="md" data-testid="transfers-calendar" data-layout={mobile ? 'mobile' : 'desktop'}>
        <FullCalendar
          // La vue de départ ne se règle qu'à la création : le calendrier est recréé si l'écran change de gabarit.
          key={mobile ? 'mobile' : 'desktop'}
          plugins={[dayGridPlugin, listPlugin, interactionPlugin]}
          initialView={mobile ? 'listMonth' : 'dayGridMonth'}
          headerToolbar={
            mobile
              ? { left: 'prev,next', center: 'title', right: 'today' }
              : { left: 'prev,next today', center: 'title', right: 'dayGridMonth,dayGridWeek,dayGridDay,listMonth' }
          }
          footerToolbar={mobile ? { center: 'listMonth,dayGridMonth' } : false}
          locales={[frLocale, nlLocale]}
          locale={locale}
          firstDay={1}
          height="auto"
          dayMaxEvents={4}
          events={events}
          editable
          eventStartEditable
          eventDurationEditable={false}
          eventClick={(info: EventClickArg) => setOpenKey(info.event.id)}
          eventDrop={onDrop}
          datesSet={(arg) => {
            const from = arg.startStr.slice(0, 10);
            const to = arg.endStr.slice(0, 10);
            setRange((previous) => (previous.from === from && previous.to === to ? previous : { from, to }));
          }}
        />
      </Paper>

      {opened && <GroupModal group={opened} catalog={catalog} onClose={() => setOpenKey(null)} apply={apply} />}
    </Stack>
  );
}

function GroupModal({
  group,
  catalog,
  onClose,
  apply,
}: {
  group: TransferGroup;
  catalog: Catalog;
  onClose: () => void;
  apply: (ids: Id[], op: TransferOp) => Promise<boolean>;
}) {
  const { t, tn, locale } = useI18n();
  const mobile = useIsMobile();
  const [date, setDate] = useState(group.date);
  const active = group.transfers.filter((transfer) => ACTIVE_TRANSFER_STATES.includes(transfer.state));
  const ids = active.map((transfer) => transfer.id);
  const siteName = catalog.locations.byId.get(group.siteId)?.name ?? '?';

  // Communs au tableau (ordinateur) et aux fiches (téléphone).
  const stateBadge = (transfer: AdminTransferDTO): ReactNode => (
    <Badge color={TRANSFER_COLORS[transfer.state]} style={{ minWidth: 'max-content', flexShrink: 0 }}>
      {t(`transfer.state.${transfer.state}`)}
    </Badge>
  );
  const rowActions = (transfer: AdminTransferDTO, size: 'compact-xs' | 'compact-sm'): ReactNode => (
    <>
      {transfer.state === 'requested' && (
        <Button size={size} color="green" onClick={() => void apply([transfer.id], { type: 'approve' })} data-testid="row-approve">
          {t('admin.transfers.approve')}
        </Button>
      )}
      {(transfer.state === 'requested' || transfer.state === 'approved') && (
        <Button size={size} color="blue" onClick={() => void apply([transfer.id], { type: 'start' })} data-testid="row-start">
          {t('admin.transfers.start')}
        </Button>
      )}
      {ACTIVE_TRANSFER_STATES.includes(transfer.state) && (
        <>
          <Button size={size} variant="default" onClick={() => void apply([transfer.id], { type: 'complete' })} data-testid="row-complete">
            {t('admin.transfers.complete')}
          </Button>
          <Button
            size={size}
            variant="subtle"
            color="red"
            onClick={() => void apply([transfer.id], { type: 'cancel' })}
            aria-label={t('admin.transfers.cancel')}
            data-testid="row-cancel"
          >
            ✕
          </Button>
        </>
      )}
    </>
  );

  return (
    <Modal
      opened
      onClose={onClose}
      size="xl"
      fullScreen={mobile}
      title={`${formatDay(group.date, locale)} · ${tn('admin.transfers.group', group.transfers.length, { to: siteName })}`}
    >
      <Stack gap="md">
        {mobile ? (
          <div data-testid="transfer-list">
            {group.transfers.map((transfer) => (
              <Stack key={transfer.id} gap={6} className="admin-row" data-testid="transfer-row" data-state={transfer.state}>
                <Group justify="space-between" wrap="nowrap" align="flex-start" gap="xs">
                  <Text size="sm" fw={600} component={Link} to={`/t/${transfer.toolCode}`} c="var(--mantine-color-text)" style={{ minWidth: 0 }}>
                    {transfer.toolName}
                  </Text>
                  {stateBadge(transfer)}
                </Group>
                <Text size="xs" c="dimmed">
                  {locationPath(catalog, transfer.fromLocationId)}
                </Text>
                <Text size="sm">→ {locationPath(catalog, transfer.toLocationId)}</Text>
                <Text size="xs" c="dimmed">
                  {t('transfer.requestedBy')} : {transfer.requestedByName}
                </Text>
                {transfer.remark && (
                  <Text size="xs" style={{ whiteSpace: 'pre-wrap' }}>
                    {transfer.remark}
                  </Text>
                )}
                <Group gap="xs">{rowActions(transfer, 'compact-sm')}</Group>
              </Stack>
            ))}
          </div>
        ) : (
          <Table.ScrollContainer minWidth={560}>
            <Table verticalSpacing="xs">
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>{t('admin.transfers.tool')}</Table.Th>
                  <Table.Th>{t('transfer.destination')}</Table.Th>
                  <Table.Th>{t('transfer.requestedBy')}</Table.Th>
                  <Table.Th>{t('transfer.state')}</Table.Th>
                  <Table.Th />
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {group.transfers.map((transfer) => (
                  <Table.Tr key={transfer.id} data-testid="transfer-row" data-state={transfer.state}>
                    <Table.Td>
                      <Text size="sm" fw={600} component={Link} to={`/t/${transfer.toolCode}`} c="var(--mantine-color-text)">
                        {transfer.toolName}
                      </Text>
                      <Text size="xs" c="dimmed">
                        {locationPath(catalog, transfer.fromLocationId)}
                      </Text>
                      {transfer.remark && (
                        <Text size="xs" style={{ whiteSpace: 'pre-wrap' }}>
                          {transfer.remark}
                        </Text>
                      )}
                    </Table.Td>
                    <Table.Td>
                      <Text size="sm">{locationPath(catalog, transfer.toLocationId)}</Text>
                    </Table.Td>
                    <Table.Td>
                      <Text size="sm">{transfer.requestedByName}</Text>
                    </Table.Td>
                    <Table.Td>{stateBadge(transfer)}</Table.Td>
                    <Table.Td>
                      <Group gap={4} justify="flex-end" wrap="nowrap">
                        {rowActions(transfer, 'compact-xs')}
                      </Group>
                    </Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>
        )}

        {ids.length > 0 && (
          <Paper withBorder p="sm" radius="md">
            <Stack gap="sm">
              <Text size="sm" fw={600}>
                {t('admin.transfers.all')} ({ids.length})
              </Text>
              <Group gap="xs">
                <Button size="xs" color="green" onClick={() => void apply(ids, { type: 'approve' })} data-testid="group-approve">
                  {t('admin.transfers.approve')}
                </Button>
                <Button size="xs" color="blue" onClick={() => void apply(ids, { type: 'start' })} data-testid="group-start">
                  {t('admin.transfers.start')}
                </Button>
                <Button size="xs" variant="default" onClick={() => void apply(ids, { type: 'complete' })} data-testid="group-complete">
                  {t('admin.transfers.complete')}
                </Button>
                <Button size="xs" variant="subtle" color="red" onClick={() => void apply(ids, { type: 'cancel' })}>
                  {t('admin.transfers.cancel')}
                </Button>
              </Group>
              <Group gap="xs" align="flex-end">
                <TextInput
                  type="date"
                  label={t('admin.transfers.reschedule')}
                  value={date}
                  onChange={(event) => setDate(event.currentTarget.value)}
                  data-testid="group-date"
                />
                <Button
                  size="sm"
                  variant="default"
                  disabled={!date || date === group.date}
                  onClick={() => void apply(ids, { type: 'reschedule', plannedDate: date }).then((ok) => ok && onClose())}
                  data-testid="group-reschedule"
                >
                  {t('common.save')}
                </Button>
              </Group>
            </Stack>
          </Paper>
        )}
      </Stack>
    </Modal>
  );
}
