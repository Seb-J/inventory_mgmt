// Fiche d'un outil : qui l'a, où il est rangé, son état, et les deux gros boutons
// « Je prends » / « Je range ». Un geste, puis retour à l'écran d'où l'on vient (liste ou scanner).

import { Badge, Button, Group, Menu, Modal, Paper, Stack, Text, Title } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconArrowBackUp, IconChevronDown, IconCloudUpload, IconHandGrab, IconMapPinShare } from '@tabler/icons-react';
import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router';

import { normalizeCode } from '../../shared/codes.ts';
import type { ToolDTO } from '../../shared/types.ts';
import { Field, HolderBadge, locationPath, Notice, ToolPhoto } from '../components/common.tsx';
import { noteSheetLeft } from '../components/Scanner.tsx';
import { ToolTimeline } from '../components/Timeline.tsx';
import { TransferPanel } from '../components/TransferPanel.tsx';
import { useI18n } from '../i18n/index.ts';
import { formatDay, relativeTime } from '../lib/format.ts';
import { useMe } from '../state/auth.tsx';
import { useCatalog, useEngine } from '../state/sync.tsx';
import type { Catalog } from '../state/sync.tsx';

export function ToolPage() {
  const { code = '' } = useParams();
  const catalog = useCatalog();
  const { t } = useI18n();
  if (!catalog) return <Notice>{t('list.noCatalog')}</Notice>;
  const normalized = normalizeCode(code);
  const tool = normalized ? catalog.toolByCode.get(normalized) : undefined;
  if (!tool) return <Notice color="red">{t('tool.notFound')}</Notice>;
  // La clé réinitialise l'état local quand on passe d'un outil à un autre.
  return <ToolSheet key={tool.id} tool={tool} catalog={catalog} />;
}

type Confirm = { kind: 'take'; warnings: string[] } | { kind: 'return'; holder: string } | null;

function ToolSheet({ tool, catalog }: { tool: ToolDTO; catalog: Catalog }) {
  const { t, locale } = useI18n();
  const me = useMe();
  const engine = useEngine();
  const navigate = useNavigate();
  const [confirm, setConfirm] = useState<Confirm>(null);

  // En quittant la fiche, on le signale au scanner : il ne la rouvrira pas tant que l'étiquette reste devant la caméra.
  useEffect(() => () => noteSheetLeft(tool.code), [tool.code]);

  const status = catalog.statuses.get(tool.statusId);
  const transfer = catalog.view.transferByTool.get(tool.id);
  const mine = tool.holderId === me.id;
  const holderName = tool.holderId ? (catalog.userNames.get(tool.holderId) ?? '?') : null;

  /** Retour à l'écran précédent (liste filtrée ou scanner), ou à la liste si la fiche a été ouverte directement. */
  const leave = (): void => {
    // Le routeur numérote les pages visitées dans l'application. À 0, la fiche est la première
    // (lien ouvert directement, ou retour de l'écran de connexion) : « revenir en arrière » ferait
    // sortir de l'application, avec le risque de perdre le geste en cours d'envoi.
    const index = (window.history.state as { idx?: number } | null)?.idx ?? 0;
    if (index > 0) void navigate(-1);
    else void navigate('/', { replace: true });
  };

  const done = (message: string): void => {
    notifications.show({ color: 'green', message, autoClose: 2500 });
    navigator.vibrate?.(60);
    leave();
  };

  const take = (): void => {
    engine.enqueue({ type: 'take', toolId: tool.id });
    done(t('tool.taken', { name: tool.name }));
  };

  const giveBack = (): void => {
    engine.enqueue({ type: 'return', toolId: tool.id });
    done(t('tool.returned', { name: tool.name }));
  };

  const askTake = (): void => {
    const warnings: string[] = [];
    if (holderName && !mine) warnings.push(t('tool.confirmTakeover.body', { name: holderName }));
    if (transfer) {
      warnings.push(
        t('tool.transferWarning.body', {
          to: locationPath(catalog, transfer.toLocationId),
          date: formatDay(transfer.plannedDate, locale),
          state: t(`transfer.state.${transfer.state}`),
        }),
      );
    }
    if (warnings.length > 0) setConfirm({ kind: 'take', warnings });
    else take();
  };

  const askReturn = (): void => {
    if (holderName && !mine) setConfirm({ kind: 'return', holder: holderName });
    else giveBack();
  };

  const setStatus = (statusId: string): void => {
    if (statusId === tool.statusId) return;
    engine.enqueue({ type: 'status', toolId: tool.id, statusId });
    notifications.show({ color: 'green', message: t('tool.statusChanged'), autoClose: 2000 });
  };

  return (
    <Stack gap="md" data-testid="tool-sheet" data-holder={tool.holderId ?? ''} data-status={status?.name ?? ''}>
      <Group wrap="nowrap" align="flex-start" gap="md">
        <ToolPhoto file={tool.photo ?? tool.thumb} size={112} radius={12} alt={tool.name} />
        <Stack gap={6} style={{ flex: 1, minWidth: 0 }}>
          <Title order={3} style={{ overflowWrap: 'anywhere' }}>
            {tool.name}
          </Title>
          <Group gap={6}>
            <HolderBadge tool={tool} catalog={catalog} size="lg" />
            {catalog.view.pendingToolIds.has(tool.id) && (
              <Badge color="orange" variant="outline" leftSection={<IconCloudUpload size={12} />} data-testid="pending-badge">
                {t('tool.pending')}
              </Badge>
            )}
          </Group>
          {tool.holderId && (
            <Text size="xs" c="dimmed">
              {t('tool.since', { when: relativeTime(tool.holderSince, engine.serverNow(), locale) })}
            </Text>
          )}
        </Stack>
      </Group>

      <Stack gap="xs">
        {tool.holderId === null && (
          <Button size="xl" color="green" leftSection={<IconHandGrab size={24} />} onClick={askTake} fullWidth data-testid="take">
            {t('tool.take')}
          </Button>
        )}
        {tool.holderId !== null && (
          <Button size="xl" color="blue" leftSection={<IconArrowBackUp size={24} />} onClick={askReturn} fullWidth data-testid="return">
            {t('tool.return')}
          </Button>
        )}
        {tool.holderId !== null && !mine && (
          <Button size="lg" variant="light" color="green" leftSection={<IconHandGrab size={20} />} onClick={askTake} fullWidth data-testid="takeover">
            {t('tool.takeover')}
          </Button>
        )}
        <Group grow gap="xs" align="stretch">
          <Button
            variant="default"
            leftSection={<IconMapPinShare size={18} />}
            onClick={() => navigate(`/scan?for=${encodeURIComponent(tool.id)}`)}
            data-testid="deposit"
          >
            {t('tool.deposit')}
          </Button>
        </Group>
        <TransferPanel tool={tool} transfer={transfer} catalog={catalog} />
      </Stack>

      <Paper withBorder p="sm" radius="md">
        <Stack gap={8}>
          <Field label={t('tool.location')}>
            <Text size="sm" fw={500}>
              {locationPath(catalog, tool.locationId)}
            </Text>
          </Field>
          <Field label={t('filter.status')}>
            <Menu position="bottom-start" withinPortal>
              <Menu.Target>
                <Badge
                  component="button"
                  color={status?.color ?? 'gray'}
                  variant="light"
                  size="lg"
                  rightSection={<IconChevronDown size={12} />}
                  style={{ cursor: 'pointer' }}
                  aria-label={t('tool.changeStatus')}
                  data-testid="status-button"
                >
                  {status?.name ?? '?'}
                </Badge>
              </Menu.Target>
              <Menu.Dropdown>
                <Menu.Label>{t('tool.changeStatus')}</Menu.Label>
                {catalog.snapshot.statuses.map((option) => (
                  <Menu.Item key={option.id} onClick={() => setStatus(option.id)} disabled={option.id === tool.statusId}>
                    <Badge color={option.color} variant="light">
                      {option.name}
                    </Badge>
                  </Menu.Item>
                ))}
              </Menu.Dropdown>
            </Menu>
          </Field>
          {tool.categoryIds.length > 0 && (
            <Field label={t('filter.category')}>
              <Group gap={4}>
                {tool.categoryIds.map((id) => (
                  <Badge key={id} variant="outline" color="gray" size="sm">
                    {catalog.categories.byId.get(id)?.name ?? '?'}
                  </Badge>
                ))}
              </Group>
            </Field>
          )}
          <Field label={t('tool.code')}>
            <Text size="sm" ff="monospace" data-testid="tool-code">
              {tool.code}
            </Text>
          </Field>
          {tool.description && (
            <Text size="sm" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
              {tool.description}
            </Text>
          )}
        </Stack>
      </Paper>

      <ToolTimeline tool={tool} />

      <Modal
        opened={confirm !== null}
        onClose={() => setConfirm(null)}
        centered
        title={
          confirm?.kind === 'return'
            ? t('tool.confirmReturnOther.title', { name: confirm.holder })
            : transfer
              ? t('tool.transferWarning.title')
              : t('tool.confirmTakeover.title')
        }
      >
        <Stack gap="sm">
          {confirm?.kind === 'return' && <Text size="sm">{t('tool.confirmReturnOther.body', { name: confirm.holder })}</Text>}
          {confirm?.kind === 'take' &&
            confirm.warnings.map((warning) => (
              <Text size="sm" key={warning}>
                {warning}
              </Text>
            ))}
          <Group justify="flex-end">
            <Button variant="default" onClick={() => setConfirm(null)}>
              {t('common.cancel')}
            </Button>
            <Button
              color={confirm?.kind === 'return' ? 'blue' : 'green'}
              onClick={() => {
                const kind = confirm?.kind;
                setConfirm(null);
                if (kind === 'return') giveBack();
                else if (kind === 'take') take();
              }}
              data-testid="confirm"
            >
              {confirm?.kind === 'return' ? t('tool.return') : transfer ? t('tool.takeAnyway') : t('tool.takeover')}
            </Button>
          </Group>
        </Stack>
      </Modal>
    </Stack>
  );
}
