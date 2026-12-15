// Destinataires des mails d'alerte : une liste par type d'alerte, chaque destinataire étant
// limité à un site ou inscrit pour tous.

import { ActionIcon, Badge, Button, Group, Paper, Select, Stack, Text, TextInput, Title } from '@mantine/core';
import { IconPlus, IconTrash } from '@tabler/icons-react';
import { useState } from 'react';

import { ALERT_TYPES } from '../../shared/types.ts';
import type { AlertType } from '../../shared/types.ts';
import { api } from '../api.ts';
import { PageLoader } from '../components/common.tsx';
import { useI18n } from '../i18n/index.ts';
import { useCatalog } from '../state/sync.tsx';
import type { Catalog } from '../state/sync.tsx';
import { useAsyncData, useRun } from './hooks.ts';
import { LoadError } from './parts.tsx';

const ALL_SITES = '__all__';

export function AdminAlerts() {
  const { t } = useI18n();
  const catalog = useCatalog() as Catalog;
  const run = useRun();
  const { data, error, reload } = useAsyncData(() => api.admin.recipients.list(), []);
  const [type, setType] = useState<AlertType>('transfer_requested');
  const [site, setSite] = useState<string>(ALL_SITES);
  const [email, setEmail] = useState('');

  if (!data) return error ? <LoadError message={error} onRetry={reload} /> : <PageLoader />;

  const sites = catalog.locations.children.get(null) ?? [];
  const siteName = (id: string | null): string => (id === null ? t('admin.alerts.allSites') : (catalog.locations.byId.get(id)?.name ?? '?'));

  const add = async (): Promise<void> => {
    const ok = await run(
      () => api.admin.recipients.add({ alertType: type, siteId: site === ALL_SITES ? null : site, email: email.trim() }),
      t('common.done'),
    );
    if (ok) {
      setEmail('');
      reload();
    }
  };

  return (
    <Stack gap="md" maw={760}>
      <Title order={3}>{t('admin.alerts')}</Title>
      <Text size="sm" c="dimmed">
        {t('admin.alerts.hint')}
      </Text>

      {ALERT_TYPES.map((alertType) => {
        const recipients = data.filter((recipient) => recipient.alertType === alertType);
        return (
          <Paper key={alertType} withBorder p="sm" radius="md" data-testid={`alerts-${alertType}`}>
            <Stack gap="xs">
              <Title order={5}>{t(`admin.alerts.type.${alertType}`)}</Title>
              {recipients.length === 0 && (
                <Text size="sm" c="dimmed">
                  {t('admin.alerts.empty')}
                </Text>
              )}
              {recipients.map((recipient) => (
                <Group key={recipient.id} justify="space-between" wrap="nowrap" data-testid="recipient-row">
                  <Group gap="xs" style={{ minWidth: 0 }}>
                    <Text size="sm" style={{ overflowWrap: 'anywhere' }}>
                      {recipient.email}
                    </Text>
                    <Badge variant="light" color={recipient.siteId === null ? 'blue' : 'gray'}>
                      {siteName(recipient.siteId)}
                    </Badge>
                  </Group>
                  <ActionIcon
                    variant="subtle"
                    color="red"
                    onClick={() => void run(() => api.admin.recipients.remove(recipient.id)).then(reload)}
                    aria-label={t('common.delete')}
                  >
                    <IconTrash size={16} />
                  </ActionIcon>
                </Group>
              ))}
            </Stack>
          </Paper>
        );
      })}

      <form
        onSubmit={(event) => {
          event.preventDefault();
          void add();
        }}
      >
        <Group gap="xs" align="flex-end">
          <Select
            label={t('admin.alerts.type')}
            data={ALERT_TYPES.map((value) => ({ value, label: t(`admin.alerts.type.${value}`) }))}
            value={type}
            onChange={(value) => value && setType(value as AlertType)}
            allowDeselect={false}
            w={{ base: '100%', sm: 230 }}
            data-testid="alert-type"
          />
          <Select
            label={t('admin.alerts.site')}
            data={[{ value: ALL_SITES, label: t('admin.alerts.allSites') }, ...sites.map((s) => ({ value: s.id, label: s.name }))]}
            value={site}
            onChange={(value) => setSite(value ?? ALL_SITES)}
            allowDeselect={false}
            w={{ base: '100%', sm: 190 }}
            data-testid="alert-site"
          />
          <TextInput
            label={t('common.email')}
            type="email"
            value={email}
            onChange={(event) => setEmail(event.currentTarget.value)}
            w={{ base: '100%', sm: 240 }}
            data-testid="alert-email"
          />
          <Button type="submit" leftSection={<IconPlus size={16} />} disabled={!email.includes('@')} data-testid="alert-add">
            {t('common.add')}
          </Button>
        </Group>
      </form>
    </Stack>
  );
}
