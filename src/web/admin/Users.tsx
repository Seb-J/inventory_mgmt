// Utilisateurs : création (lien envoyé pour choisir son mot de passe), validation des comptes
// créés par les personnes elles-mêmes, rôle, désactivation. Tableau sur ordinateur, liste sur téléphone.

import { ActionIcon, Badge, Button, Group, Menu, Modal, Select, Stack, Table, Text, TextInput, Title } from '@mantine/core';
import { IconDots, IconPlus } from '@tabler/icons-react';
import { useState } from 'react';
import type { ReactNode } from 'react';

import { LIMITS, LOCALES } from '../../shared/types.ts';
import type { AdminUser, Locale, Role } from '../../shared/types.ts';
import { api } from '../api.ts';
import { PageLoader } from '../components/common.tsx';
import { LOCALE_NAMES, useI18n } from '../i18n/index.ts';
import { useMe } from '../state/auth.tsx';
import { useAsyncData, useIsMobile, useRun } from './hooks.ts';
import { LoadError } from './parts.tsx';

const STATUS_COLORS = { active: 'green', pending: 'orange', disabled: 'gray' } as const;

export function AdminUsers() {
  const { t } = useI18n();
  const me = useMe();
  const run = useRun();
  const mobile = useIsMobile();
  const { data, error, reload } = useAsyncData(() => api.admin.users.list(), []);
  const [creating, setCreating] = useState(false);

  if (!data) return error ? <LoadError message={error} onRetry={reload} /> : <PageLoader />;

  const act = (operation: () => Promise<unknown>, success?: string): void => {
    void run(operation, success ?? t('common.done')).then(reload);
  };
  // Les comptes à valider en premier : c'est ce qui attend une action.
  const order = { pending: 0, active: 1, disabled: 2 } as const;
  const users = [...data].sort((a, b) => order[a.status] - order[b.status] || a.name.localeCompare(b.name));

  // Communs aux deux présentations.
  const badges = (user: AdminUser): ReactNode => (
    <>
      <Badge variant="light" color={user.role === 'admin' ? 'violet' : 'gray'}>
        {t(`admin.users.role.${user.role}`)}
      </Badge>
      <Badge variant="light" color={STATUS_COLORS[user.status]}>
        {t(`admin.users.status.${user.status}`)}
      </Badge>
    </>
  );
  const actions = (user: AdminUser): ReactNode => (
    <Group gap="xs" justify="flex-end" wrap="nowrap">
      {user.status === 'pending' && (
        <Button size="compact-sm" color="green" onClick={() => act(() => api.admin.users.update(user.id, { status: 'active' }))} data-testid="approve">
          {t('admin.users.approve')}
        </Button>
      )}
      <UserMenu user={user} self={user.id === me.id} act={act} />
    </Group>
  );

  return (
    <Stack gap="md">
      <Group justify="space-between">
        <Title order={3}>{t('admin.users')}</Title>
        <Button leftSection={<IconPlus size={16} />} onClick={() => setCreating(true)} data-testid="new-user">
          {t('admin.users.new')}
        </Button>
      </Group>

      {mobile ? (
        <div data-testid="user-list">
          {users.map((user) => (
            <Group key={user.id} className="admin-row" wrap="nowrap" align="flex-start" gap="sm" data-testid="user-row" data-email={user.email}>
              <Stack gap={4} style={{ flex: 1, minWidth: 0 }}>
                <Text size="sm" fw={600}>
                  {user.name}
                </Text>
                <Text size="xs" c="dimmed" style={{ overflowWrap: 'anywhere' }}>
                  {user.email}
                </Text>
                {!user.hasPassword && (
                  <Text size="xs" c="dimmed">
                    {t('admin.users.noPassword')}
                  </Text>
                )}
                <Group gap={6}>{badges(user)}</Group>
              </Stack>
              {actions(user)}
            </Group>
          ))}
        </div>
      ) : (
        <Table.ScrollContainer minWidth={640}>
          <Table verticalSpacing="xs" highlightOnHover>
            <Table.Thead>
              <Table.Tr>
                <Table.Th>{t('common.name')}</Table.Th>
                <Table.Th>{t('common.email')}</Table.Th>
                <Table.Th>{t('admin.users.role')}</Table.Th>
                <Table.Th>{t('admin.users.status')}</Table.Th>
                <Table.Th w={150} />
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {users.map((user) => (
                <Table.Tr key={user.id} data-testid="user-row" data-email={user.email}>
                  <Table.Td>
                    <Text size="sm" fw={600}>
                      {user.name}
                    </Text>
                  </Table.Td>
                  <Table.Td>
                    <Text size="sm">{user.email}</Text>
                    {!user.hasPassword && (
                      <Text size="xs" c="dimmed">
                        {t('admin.users.noPassword')}
                      </Text>
                    )}
                  </Table.Td>
                  <Table.Td>
                    <Badge variant="light" color={user.role === 'admin' ? 'violet' : 'gray'}>
                      {t(`admin.users.role.${user.role}`)}
                    </Badge>
                  </Table.Td>
                  <Table.Td>
                    <Badge variant="light" color={STATUS_COLORS[user.status]}>
                      {t(`admin.users.status.${user.status}`)}
                    </Badge>
                  </Table.Td>
                  <Table.Td>{actions(user)}</Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </Table.ScrollContainer>
      )}

      {creating && (
        <CreateUser
          onClose={() => setCreating(false)}
          onDone={() => {
            setCreating(false);
            reload();
          }}
        />
      )}
    </Stack>
  );
}

function UserMenu({ user, self, act }: { user: AdminUser; self: boolean; act: (operation: () => Promise<unknown>, success?: string) => void }) {
  const { t } = useI18n();
  return (
    <Menu position="bottom-end" withinPortal>
      <Menu.Target>
        <ActionIcon variant="subtle" color="gray" aria-label={user.name} data-testid="user-menu">
          <IconDots size={18} />
        </ActionIcon>
      </Menu.Target>
      <Menu.Dropdown>
        {user.status === 'active' && (
          <Menu.Item onClick={() => act(() => api.admin.users.invite(user.id), t('admin.users.inviteSent'))}>{t('admin.users.invite')}</Menu.Item>
        )}
        {!self && user.role === 'tech' && (
          <Menu.Item onClick={() => act(() => api.admin.users.update(user.id, { role: 'admin' }))}>{t('admin.users.makeAdmin')}</Menu.Item>
        )}
        {!self && user.role === 'admin' && (
          <Menu.Item onClick={() => act(() => api.admin.users.update(user.id, { role: 'tech' }))}>{t('admin.users.makeTech')}</Menu.Item>
        )}
        {!self && user.status !== 'disabled' && (
          <Menu.Item color="red" onClick={() => act(() => api.admin.users.update(user.id, { status: 'disabled' }))}>
            {t('admin.users.disable')}
          </Menu.Item>
        )}
        {user.status === 'disabled' && (
          <Menu.Item onClick={() => act(() => api.admin.users.update(user.id, { status: 'active' }))}>{t('admin.users.enable')}</Menu.Item>
        )}
      </Menu.Dropdown>
    </Menu>
  );
}

function CreateUser({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { t, locale } = useI18n();
  const run = useRun();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<Role>('tech');
  const [userLocale, setUserLocale] = useState<Locale>(locale);
  const [busy, setBusy] = useState(false);

  const submit = async (): Promise<void> => {
    setBusy(true);
    const ok = await run(() => api.admin.users.create({ name: name.trim(), email: email.trim(), role, locale: userLocale }), t('admin.users.created'));
    setBusy(false);
    if (ok) onDone();
  };

  return (
    <Modal opened onClose={onClose} title={t('admin.users.new')} centered>
      <Stack gap="sm">
        <TextInput label={t('common.name')} value={name} onChange={(event) => setName(event.currentTarget.value)} maxLength={LIMITS.name} required data-autofocus data-testid="user-name" />
        <TextInput label={t('common.email')} type="email" value={email} onChange={(event) => setEmail(event.currentTarget.value)} required data-testid="user-email" />
        <Select
          label={t('admin.users.role')}
          data={[
            { value: 'tech', label: t('admin.users.role.tech') },
            { value: 'admin', label: t('admin.users.role.admin') },
          ]}
          value={role}
          onChange={(value) => setRole((value as Role | null) ?? 'tech')}
          allowDeselect={false}
        />
        <Select
          label={t('settings.language')}
          data={LOCALES.map((value) => ({ value, label: LOCALE_NAMES[value] }))}
          value={userLocale}
          onChange={(value) => setUserLocale((value as Locale | null) ?? 'fr')}
          allowDeselect={false}
        />
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button onClick={() => void submit()} loading={busy} disabled={name.trim() === '' || !email.includes('@')} data-testid="user-save">
            {t('common.add')}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
