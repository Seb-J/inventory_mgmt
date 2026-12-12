// Écran de scan. Deux usages : ouvrir la fiche d'un outil (ou la page d'un lieu), ou, depuis une
// fiche, désigner le lieu où l'on dépose l'outil (?for=<outil>). Dans ce second cas le scan du
// lieu est obligatoire : il prouve qu'on est bien sur place.

import { Stack, Title } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useCallback } from 'react';
import { useNavigate, useSearchParams } from 'react-router';

import { parseScan } from '../../shared/codes.ts';
import { Notice } from '../components/common.tsx';
import { Scanner } from '../components/Scanner.tsx';
import { useI18n } from '../i18n/index.ts';
import { useCatalog } from '../state/sync.tsx';

export function ScanPage() {
  const { t } = useI18n();
  const catalog = useCatalog();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const depositTool = params.get('for');
  const toolName = depositTool ? catalog?.view.toolsById.get(depositTool)?.name : undefined;

  const onDetect = useCallback(
    (text: string) => {
      if (!catalog) return;
      const warn = (message: string): void => {
        notifications.show({ color: 'orange', message, autoClose: 3500 });
      };
      const target = parseScan(text);
      if (!target) {
        warn(t('scan.notQr'));
        return;
      }
      const tool = target.kind !== 'location' ? catalog.toolByCode.get(target.code) : undefined;
      const place = target.kind !== 'tool' ? catalog.locationByCode.get(target.code) : undefined;

      if (depositTool) {
        if (place) {
          navigator.vibrate?.(60);
          navigate(`/l/${place.code}?tool=${encodeURIComponent(depositTool)}`, { replace: true });
        } else warn(tool ? t('scan.expectedLocation') : t('scan.unknown', { code: target.code }));
        return;
      }

      if (tool) {
        navigator.vibrate?.(60);
        navigate(`/t/${tool.code}`);
      } else if (place) {
        navigator.vibrate?.(60);
        navigate(`/l/${place.code}`);
      } else warn(t('scan.unknown', { code: target.code }));
    },
    [catalog, depositTool, navigate, t],
  );

  if (!catalog) return <Notice>{t('list.noCatalog')}</Notice>;

  return (
    <Stack gap="md">
      {toolName && (
        <Title order={4} data-testid="deposit-target">
          {t('tool.deposit')} : {toolName}
        </Title>
      )}
      <Scanner hint={depositTool ? t('scan.hintLocation') : t('scan.hint')} onDetect={onDetect} />
    </Stack>
  );
}
