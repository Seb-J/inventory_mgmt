// Petits éléments communs aux écrans d'administration.

import { Button, Stack } from '@mantine/core';
import { IconRefresh } from '@tabler/icons-react';

import { Notice } from '../components/common.tsx';
import { useI18n } from '../i18n/index.ts';

/** Chargement raté : le message dit pourquoi, et un bouton relance sans recharger toute la page. */
export function LoadError({ message, onRetry }: { message: string; onRetry: () => void }) {
  const { t } = useI18n();
  return (
    <Stack gap={0} align="flex-start" data-testid="load-error">
      <Notice color="red">{message}</Notice>
      <Button variant="default" leftSection={<IconRefresh size={16} />} onClick={onRetry} data-testid="load-retry">
        {t('common.retry')}
      </Button>
    </Stack>
  );
}
