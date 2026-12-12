// État de la synchro : ce qui attend de partir, et ce que le serveur a refusé.

import { Badge, Button, Group, Paper, Stack, Text, Title } from '@mantine/core';
import { IconRefresh } from '@tabler/icons-react';
import { useSyncExternalStore } from 'react';
import { Link } from 'react-router';

import type { Action } from '../../shared/types.ts';
import { Notice } from '../components/common.tsx';
import { useI18n } from '../i18n/index.ts';
import { formatDateTime, relativeTime } from '../lib/format.ts';
import { useCatalog, useEngine, useSyncInfo } from '../state/sync.tsx';

export function SyncPage() {
  const { t, tn, td, locale } = useI18n();
  const engine = useEngine();
  const catalog = useCatalog();
  const { status, pending, issues, lastSyncAt, storageError } = useSyncInfo();
  const outbox = useSyncExternalStore(engine.subscribe, () => engine.getState().outbox);

  const describe = (action: Action): { title: string; link: string | null } => {
    const tool = catalog?.view.toolsById.get(action.toolId);
    return {
      title: `${td(`action.${action.type}`, 'action.take')} · ${tool?.name ?? '?'}`,
      link: tool ? `/t/${tool.code}` : null,
    };
  };

  return (
    <Stack gap="md" data-testid="sync-page">
      <Group justify="space-between">
        <Title order={3}>{t('sync.title')}</Title>
        <Badge color={status === 'idle' ? 'green' : status === 'syncing' ? 'blue' : 'orange'} size="lg">
          {t(`sync.${status}`)}
        </Badge>
      </Group>
      {storageError && <Notice color="red">{t('sync.storageError')}</Notice>}
      <Text size="sm" c="dimmed">
        {t('sync.last', { when: lastSyncAt ? relativeTime(lastSyncAt, Date.now(), locale) : t('sync.never') })}
      </Text>
      <Button leftSection={<IconRefresh size={18} />} onClick={() => void engine.sync()} loading={status === 'syncing'} data-testid="sync-now">
        {t('sync.now')}
      </Button>

      <Paper withBorder p="sm" radius="md">
        <Stack gap="xs">
          <Title order={5}>{pending > 0 ? tn('sync.pending', pending) : t('sync.nothing')}</Title>
          {pending > 0 && (
            <Text size="sm" c="dimmed">
              {t('sync.pendingHint')}
            </Text>
          )}
          {outbox
            .filter((action) => !action.acked)
            .map((action) => {
              const { title, link } = describe(action);
              return (
                <Group key={action.id} justify="space-between" wrap="nowrap" data-testid="pending-action">
                  {link ? (
                    <Text size="sm" component={Link} to={link} c="var(--mantine-color-text)">
                      {title}
                    </Text>
                  ) : (
                    <Text size="sm">{title}</Text>
                  )}
                  <Text size="xs" c="dimmed" style={{ flexShrink: 0 }}>
                    {formatDateTime(action.occurredAt, locale)}
                  </Text>
                </Group>
              );
            })}
        </Stack>
      </Paper>

      {issues.length > 0 && (
        <Paper withBorder p="sm" radius="md" style={{ borderColor: 'var(--mantine-color-red-5)' }}>
          <Stack gap="xs">
            <Title order={5} c="red">
              {t('sync.issues')}
            </Title>
            <Text size="sm" c="dimmed">
              {t('sync.issuesHint')}
            </Text>
            {issues.map((issue) => {
              const { title, link } = describe(issue.action);
              return (
                <Group key={issue.action.id} justify="space-between" wrap="nowrap" align="flex-start" data-testid="sync-issue">
                  <div>
                    {link ? (
                      <Text size="sm" fw={600} component={Link} to={link} c="var(--mantine-color-text)">
                        {title}
                      </Text>
                    ) : (
                      <Text size="sm" fw={600}>
                        {title}
                      </Text>
                    )}
                    <Text size="xs" c="dimmed">
                      {formatDateTime(issue.action.occurredAt, locale)} · {td(`reject.${issue.reason}`, 'reject.invalid')}
                    </Text>
                  </div>
                  <Button size="compact-sm" variant="default" onClick={() => engine.dismissIssue(issue.action.id)}>
                    {t('sync.dismiss')}
                  </Button>
                </Group>
              );
            })}
          </Stack>
        </Paper>
      )}
    </Stack>
  );
}
