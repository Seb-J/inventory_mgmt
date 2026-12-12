// Proposition d'installer l'application, tant qu'elle ne l'est pas. Elle ne s'affiche que sur la
// liste des outils : jamais par-dessus une fiche ou le scanner, où elle gênerait un geste en cours.

import { Affix, Box, Button, CloseButton, Group, Paper, Stack, Text, ThemeIcon } from '@mantine/core';
import { IconDownload, IconShare2 } from '@tabler/icons-react';
import { useState } from 'react';

import { useI18n } from '../i18n/index.ts';
import { dismissInstall, promptInstall, useInstall } from '../install.ts';

export function InstallPrompt() {
  const { t } = useI18n();
  const { mode, suggested } = useInstall();
  const [busy, setBusy] = useState(false);
  if (mode === null || !suggested) return null;

  const install = async (): Promise<void> => {
    setBusy(true);
    try {
      await promptInstall();
    } finally {
      setBusy(false);
    }
  };

  return (
    // Au-dessus de la barre du bas, sous les fenêtres modales. Seule la carte capte les clics.
    <Affix position={{ bottom: 76, left: 0, right: 0 }} zIndex={150} style={{ pointerEvents: 'none' }}>
      <Box px="sm">
        <Paper
          role="dialog"
          aria-labelledby="install-title"
          withBorder
          shadow="lg"
          radius="md"
          p="sm"
          maw={440}
          mx="auto"
          style={{ pointerEvents: 'auto' }}
          data-testid="install-prompt"
          data-mode={mode}
        >
          <Group align="flex-start" wrap="nowrap" gap="sm">
            <ThemeIcon variant="light" size="lg" radius="md">
              <IconDownload size={20} />
            </ThemeIcon>
            <Stack gap={4} style={{ flex: 1, minWidth: 0 }}>
              <Text fw={700} id="install-title">
                {t('install.title')}
              </Text>
              <Text size="sm" c="dimmed">
                {t('install.benefit')}
              </Text>
              {mode === 'ios' && (
                <Group gap={6} wrap="nowrap" align="flex-start" mt={2}>
                  <IconShare2 size={18} style={{ flexShrink: 0, marginTop: 2 }} />
                  <Text size="sm">{t('install.ios')}</Text>
                </Group>
              )}
              <Group gap="xs" mt={6}>
                {mode === 'prompt' && (
                  <Button size="xs" onClick={() => void install()} loading={busy} data-testid="install-accept">
                    {t('install.action')}
                  </Button>
                )}
                <Button size="xs" variant="default" onClick={dismissInstall} data-testid="install-later">
                  {mode === 'prompt' ? t('install.later') : t('install.understood')}
                </Button>
              </Group>
            </Stack>
            <CloseButton aria-label={t('common.close')} onClick={dismissInstall} />
          </Group>
        </Paper>
      </Box>
    </Affix>
  );
}
