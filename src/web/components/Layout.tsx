// Cadre des écrans du quotidien : en-tête (état de la synchro, réglages) et, en bas, les trois
// gestes d'un technicien : la liste, le scanner, ses outils.

import { ActionIcon, Anchor, AppShell, Badge, Container, Group, Loader, Text, UnstyledButton } from '@mantine/core';
import { IconCloudCheck, IconCloudOff, IconCloudX, IconList, IconQrcode, IconSettings, IconTool, IconUserCircle } from '@tabler/icons-react';
import type { ReactNode } from 'react';
import { Link, Outlet, useLocation } from 'react-router';

import { useI18n } from '../i18n/index.ts';
import { useAuth, useMe } from '../state/auth.tsx';
import { useSyncInfo } from '../state/sync.tsx';
import { InstallPrompt } from './InstallPrompt.tsx';

export function SyncBadge() {
  const { t, tn } = useI18n();
  const { status, pending, issues, storageError } = useSyncInfo();
  const alarm = issues.length > 0 || storageError || status === 'error' || status === 'auth';
  const color = alarm ? 'red' : status === 'offline' || pending > 0 ? 'orange' : 'green';
  const label = storageError ? t('sync.storageError') : pending > 0 ? tn('sync.pending', pending) : t(`sync.${status}`);

  let icon: ReactNode;
  if (status === 'syncing') icon = <Loader size={16} color={color} />;
  else if (status === 'offline') icon = <IconCloudOff size={20} />;
  else if (status === 'idle') icon = <IconCloudCheck size={20} />;
  else icon = <IconCloudX size={20} />;

  return (
    <UnstyledButton
      component={Link}
      to="/sync"
      aria-label={`${t('sync.title')} : ${label}`}
      data-testid="sync-badge"
      data-status={status}
      data-pending={pending}
      data-issues={issues.length}
      data-storage-error={storageError}
    >
      <Group gap={4} wrap="nowrap" c={color}>
        {icon}
        {(pending > 0 || issues.length > 0) && (
          <Badge size="sm" color={color} variant="filled" circle>
            {pending + issues.length}
          </Badge>
        )}
        {storageError && (
          <Text size="xs" fw={700}>
            !
          </Text>
        )}
        {status === 'offline' && pending === 0 && (
          <Text size="xs" fw={600} visibleFrom="xs">
            {t('sync.offline')}
          </Text>
        )}
      </Group>
    </UnstyledButton>
  );
}

function NavButton({ to, icon, label, active, primary }: { to: string; icon: ReactNode; label: string; active: boolean; primary?: boolean }) {
  return (
    <UnstyledButton
      component={Link}
      to={to}
      aria-current={active ? 'page' : undefined}
      style={{
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 2,
        color: primary ? 'var(--mantine-color-white)' : active ? 'var(--mantine-primary-color-filled)' : 'var(--mantine-color-dimmed)',
        background: primary ? 'var(--mantine-primary-color-filled)' : undefined,
      }}
      data-testid={`nav-${to}`}
    >
      {icon}
      <Text size="xs" fw={active || primary ? 700 : 500}>
        {label}
      </Text>
    </UnstyledButton>
  );
}

export function Layout() {
  const { t } = useI18n();
  const me = useMe();
  const { config } = useAuth();
  const location = useLocation();
  const mine = new URLSearchParams(location.search).get('mine') === '1';
  const onList = location.pathname === '/';

  return (
    <AppShell header={{ height: 52 }} footer={{ height: 64 }} padding="md">
      <AppShell.Header>
        <Group h="100%" px="md" justify="space-between" wrap="nowrap">
          <Anchor component={Link} to="/" underline="never" c="inherit">
            <Group gap={8} wrap="nowrap">
              <IconTool size={20} />
              <Text fw={700}>{config?.appName ?? 'Outils'}</Text>
            </Group>
          </Anchor>
          <Group gap="sm" wrap="nowrap">
            <SyncBadge />
            {me.role === 'admin' && (
              <ActionIcon component={Link} to="/admin" variant="subtle" color="gray" size="lg" aria-label={t('nav.admin')} data-testid="nav-admin">
                <IconSettings size={20} />
              </ActionIcon>
            )}
            <ActionIcon component={Link} to="/settings" variant="subtle" color="gray" size="lg" aria-label={t('nav.settings')} data-testid="nav-settings">
              <IconUserCircle size={20} />
            </ActionIcon>
          </Group>
        </Group>
      </AppShell.Header>

      <AppShell.Main>
        <Container size="sm" p={0}>
          <Outlet />
        </Container>
      </AppShell.Main>

      {onList && <InstallPrompt />}

      <AppShell.Footer>
        <Container size="sm" p={0} h="100%">
          <Group h="100%" grow gap={0} wrap="nowrap">
            <NavButton to="/" icon={<IconList size={22} />} label={t('nav.tools')} active={onList && !mine} />
            <NavButton to="/scan" icon={<IconQrcode size={26} />} label={t('nav.scan')} active={location.pathname === '/scan'} primary />
            <NavButton to="/?mine=1" icon={<IconUserCircle size={22} />} label={t('nav.mine')} active={onList && mine} />
          </Group>
        </Container>
      </AppShell.Footer>
    </AppShell>
  );
}
