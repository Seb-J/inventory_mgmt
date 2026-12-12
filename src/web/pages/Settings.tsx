// Réglages personnels : langue, nom affiché, installation, déconnexion.

import { Button, Group, Modal, Paper, Select, Stack, Text, TextInput, Title } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconDownload, IconLogout } from '@tabler/icons-react';
import { useState } from 'react';

import { LIMITS, LOCALES } from '../../shared/types.ts';
import type { Locale } from '../../shared/types.ts';
import { api, errorMessage } from '../api.ts';
import { LOCALE_NAMES, setLocale, useI18n } from '../i18n/index.ts';
import { promptInstall, useInstall } from '../install.ts';
import { useAuth, useMe } from '../state/auth.tsx';
import { useEngine, useSyncInfo } from '../state/sync.tsx';

export function SettingsPage() {
  const { t, locale } = useI18n();
  const me = useMe();
  const { setMe, logout } = useAuth();
  const engine = useEngine();
  const { pending } = useSyncInfo();
  const install = useInstall();
  const [name, setName] = useState(me.name);
  const [saving, setSaving] = useState(false);
  const [confirmLogout, setConfirmLogout] = useState(false);
  const [leaving, setLeaving] = useState(false);

  const changeLocale = (value: string | null): void => {
    if (!value) return;
    setLocale(value as Locale);
    // La langue est aussi enregistrée sur le compte (mails) ; sans réseau, elle reste au moins sur l'appareil.
    api
      .updateMe({ locale: value as Locale })
      .then(({ user }) => setMe(user))
      .catch(() => undefined);
  };

  const saveName = async (): Promise<void> => {
    setSaving(true);
    try {
      const { user } = await api.updateMe({ name: name.trim() });
      setMe(user);
      void engine.sync();
      notifications.show({ color: 'green', message: t('common.saved') });
    } catch (error) {
      notifications.show({ color: 'red', message: errorMessage(error) });
    } finally {
      setSaving(false);
    }
  };

  const doLogout = async (): Promise<void> => {
    const closed = await logout();
    if (!closed) notifications.show({ color: 'orange', message: t('settings.logoutOffline'), autoClose: 8000 });
  };

  const askLogout = async (): Promise<void> => {
    setLeaving(true);
    if (pending > 0) {
      // Dernière chance d'envoyer ce qui attend avant de vider l'appareil, sans faire attendre
      // indéfiniment sur un réseau qui traîne.
      await Promise.race([engine.sync(), new Promise((resolve) => setTimeout(resolve, 4000))]);
      if (engine.pendingCount() > 0) {
        setLeaving(false);
        setConfirmLogout(true);
        return;
      }
    }
    await doLogout();
  };

  return (
    <Stack gap="md" data-testid="settings-page">
      <Title order={3}>{t('nav.settings')}</Title>

      <Paper withBorder p="sm" radius="md">
        <Stack gap="sm">
          <Select
            label={t('settings.language')}
            data={LOCALES.map((value) => ({ value, label: LOCALE_NAMES[value] }))}
            value={locale}
            onChange={changeLocale}
            allowDeselect={false}
            data-testid="language"
          />
        </Stack>
      </Paper>

      <Paper withBorder p="sm" radius="md">
        <Stack gap="sm">
          <Title order={5}>{t('settings.account')}</Title>
          <Text size="sm" c="dimmed">
            {me.email}
          </Text>
          <Group align="flex-end" wrap="nowrap" gap="xs">
            <TextInput
              label={t('common.name')}
              value={name}
              onChange={(event) => setName(event.currentTarget.value)}
              maxLength={LIMITS.name}
              style={{ flex: 1 }}
            />
            <Button onClick={() => void saveName()} loading={saving} disabled={name.trim() === '' || name.trim() === me.name}>
              {t('common.save')}
            </Button>
          </Group>
        </Stack>
      </Paper>

      {/* L'installation reste offerte ici quand la proposition de la liste a été reportée. */}
      {install.mode === 'prompt' ? (
        <Button variant="light" leftSection={<IconDownload size={18} />} onClick={() => void promptInstall()} data-testid="settings-install">
          {t('install.title')}
        </Button>
      ) : (
        !install.installed && (
          <Text size="sm" c="dimmed" data-testid="settings-install-hint">
            {install.mode === 'ios' ? t('install.ios') : t('settings.install')}
          </Text>
        )
      )}

      <Button variant="default" color="red" leftSection={<IconLogout size={18} />} onClick={() => void askLogout()} loading={leaving} data-testid="logout">
        {t('settings.logout')}
      </Button>

      <Modal opened={confirmLogout} onClose={() => setConfirmLogout(false)} title={t('settings.logout')} centered>
        <Text size="sm">{t('settings.logoutPending')}</Text>
        <Group justify="flex-end" mt="md">
          <Button variant="default" onClick={() => setConfirmLogout(false)}>
            {t('common.cancel')}
          </Button>
          <Button color="red" onClick={() => void doLogout()}>
            {t('settings.logoutAnyway')}
          </Button>
        </Group>
      </Modal>
    </Stack>
  );
}
