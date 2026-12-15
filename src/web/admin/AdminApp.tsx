// Administration : fiches, utilisateurs, référentiels, transferts. Pensée d'abord pour l'ordinateur,
// utilisable sur téléphone : le menu se replie derrière un bouton et les tableaux deviennent des listes.

import { AppShell, Burger, Group, NavLink, ScrollArea, Text } from '@mantine/core';
import { useDisclosure } from '@mantine/hooks';
import {
  IconArrowLeft,
  IconBell,
  IconCalendarEvent,
  IconCategory,
  IconMail,
  IconMapPin,
  IconStethoscope,
  IconTag,
  IconTool,
  IconUsers,
} from '@tabler/icons-react';
import type { ReactNode } from 'react';
import { Link, Navigate, Outlet, Route, Routes, useLocation } from 'react-router';

import { SyncBadge } from '../components/Layout.tsx';
import { Notice } from '../components/common.tsx';
import { useI18n } from '../i18n/index.ts';
import type { Key } from '../i18n/index.ts';
import { useAuth, useMe } from '../state/auth.tsx';
import { useCatalog } from '../state/sync.tsx';
import { AdminAlerts } from './Alerts.tsx';
import { AdminEmails } from './Emails.tsx';
import { AdminLabels } from './Labels.tsx';
import { AdminStatuses } from './Statuses.tsx';
import { AdminTools } from './Tools.tsx';
import { AdminTransfers } from './Transfers.tsx';
import { AdminTree } from './Tree.tsx';
import { AdminUsers } from './Users.tsx';

const SECTIONS: Array<{ path: string; label: Key; icon: ReactNode }> = [
  { path: 'tools', label: 'admin.tools', icon: <IconTool size={18} /> },
  { path: 'transfers', label: 'admin.transfers', icon: <IconCalendarEvent size={18} /> },
  { path: 'users', label: 'admin.users', icon: <IconUsers size={18} /> },
  { path: 'locations', label: 'admin.locations', icon: <IconMapPin size={18} /> },
  { path: 'categories', label: 'admin.categories', icon: <IconCategory size={18} /> },
  { path: 'statuses', label: 'admin.statuses', icon: <IconStethoscope size={18} /> },
  { path: 'alerts', label: 'admin.alerts', icon: <IconBell size={18} /> },
  { path: 'labels', label: 'admin.labels', icon: <IconTag size={18} /> },
  { path: 'emails', label: 'admin.emails', icon: <IconMail size={18} /> },
];

function AdminLayout() {
  const { t } = useI18n();
  const { config } = useAuth();
  const catalog = useCatalog();
  const location = useLocation();
  const [opened, { toggle, close }] = useDisclosure(false);

  return (
    <AppShell header={{ height: 52 }} navbar={{ width: 220, breakpoint: 'sm', collapsed: { mobile: !opened } }} padding={{ base: 'sm', sm: 'md' }}>
      <AppShell.Header>
        <Group h="100%" px="md" justify="space-between" wrap="nowrap">
          <Group gap="sm" wrap="nowrap">
            <Burger opened={opened} onClick={toggle} hiddenFrom="sm" size="sm" aria-label="Menu" />
            <Text fw={700}>
              {config?.appName ?? 'Outils'} · {t('nav.admin')}
            </Text>
          </Group>
          <SyncBadge />
        </Group>
      </AppShell.Header>

      <AppShell.Navbar p="xs">
        <AppShell.Section grow component={ScrollArea}>
          {SECTIONS.map((section) => (
            <NavLink
              key={section.path}
              component={Link}
              to={`/admin/${section.path}`}
              label={t(section.label)}
              leftSection={section.icon}
              active={location.pathname.startsWith(`/admin/${section.path}`)}
              onClick={close}
              data-testid={`admin-nav-${section.path}`}
            />
          ))}
        </AppShell.Section>
        <AppShell.Section>
          <NavLink component={Link} to="/" label={t('admin.backToApp')} leftSection={<IconArrowLeft size={18} />} />
        </AppShell.Section>
      </AppShell.Navbar>

      <AppShell.Main>{catalog ? <Outlet /> : <Notice>{t('list.noCatalog')}</Notice>}</AppShell.Main>
    </AppShell>
  );
}

export default function AdminApp() {
  const me = useMe();
  if (me.role !== 'admin') return <Navigate to="/" replace />;
  return (
    <Routes>
      <Route element={<AdminLayout />}>
        <Route index element={<Navigate to="tools" replace />} />
        <Route path="tools" element={<AdminTools />} />
        <Route path="transfers" element={<AdminTransfers />} />
        <Route path="users" element={<AdminUsers />} />
        <Route path="locations" element={<AdminTree kind="locations" />} />
        <Route path="categories" element={<AdminTree kind="categories" />} />
        <Route path="statuses" element={<AdminStatuses />} />
        <Route path="alerts" element={<AdminAlerts />} />
        <Route path="labels" element={<AdminLabels />} />
        <Route path="emails" element={<AdminEmails />} />
        <Route path="*" element={<Navigate to="tools" replace />} />
      </Route>
    </Routes>
  );
}
