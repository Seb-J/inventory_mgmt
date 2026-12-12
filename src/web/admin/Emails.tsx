// Journal des mails. Sans SMTP (mode démo), rien ne part : l'admin retrouve ici le contenu,
// liens d'invitation compris, et peut le transmettre lui-même.

import { Accordion, Badge, Group, Stack, Text, Title } from '@mantine/core';

import { api } from '../api.ts';
import { EmptyState, Notice, PageLoader } from '../components/common.tsx';
import { useI18n } from '../i18n/index.ts';
import { formatDateTime } from '../lib/format.ts';
import { useAuth } from '../state/auth.tsx';
import { useAsyncData } from './hooks.ts';

export function AdminEmails() {
  const { t, locale } = useI18n();
  const { config } = useAuth();
  const { data, error } = useAsyncData(() => api.admin.emails(), []);

  if (!data) return error ? <Notice color="red">{error}</Notice> : <PageLoader />;

  return (
    <Stack gap="md" maw={860}>
      <Title order={3}>{t('admin.emails')}</Title>
      {config && !config.smtpConfigured && <Notice>{t('admin.emails.demo')}</Notice>}
      {data.length === 0 ? (
        <EmptyState>{t('admin.emails.empty')}</EmptyState>
      ) : (
        <Accordion variant="separated" radius="md">
          {data.map((mail) => (
            <Accordion.Item key={mail.id} value={mail.id} data-testid="email-row" data-kind={mail.kind} data-recipient={mail.recipient}>
              <Accordion.Control>
                <Group justify="space-between" wrap="nowrap" gap="sm">
                  <div style={{ minWidth: 0 }}>
                    <Text size="sm" fw={600} lineClamp={1}>
                      {mail.subject}
                    </Text>
                    <Text size="xs" c="dimmed">
                      {mail.recipient} · {formatDateTime(mail.createdAt, locale)}
                    </Text>
                  </div>
                  <Badge variant="light" color={mail.lastError ? 'red' : mail.sentAt ? 'green' : 'orange'} style={{ flexShrink: 0 }}>
                    {mail.lastError
                      ? t('admin.emails.failed', { error: mail.lastError.slice(0, 40) })
                      : mail.sentAt
                        ? t('admin.emails.sent')
                        : t('admin.emails.pending')}
                  </Badge>
                </Group>
              </Accordion.Control>
              <Accordion.Panel>
                <Text size="sm" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }} data-testid="email-body">
                  {mail.body}
                </Text>
              </Accordion.Panel>
            </Accordion.Item>
          ))}
        </Accordion>
      )}
    </Stack>
  );
}
