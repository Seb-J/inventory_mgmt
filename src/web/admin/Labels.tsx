// Étiquettes à imprimer. Le QR encode l'adresse complète de la fiche (l'appareil photo du
// téléphone l'ouvre directement) ; sous le QR, seuls le nom et le mini-code sont imprimés.

import { Box, Button, Checkbox, Group, SegmentedControl, Stack, Text, Title } from '@mantine/core';
import { IconPrinter } from '@tabler/icons-react';
import QRCode from 'qrcode';
import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router';

import { normalizeCode, scanUrl } from '../../shared/codes.ts';
import { flatten, subtreeIds } from '../../shared/tree.ts';
import { EmptyState, locationPath } from '../components/common.tsx';
import { TreeSelect } from '../components/TreeSelect.tsx';
import { useI18n } from '../i18n/index.ts';
import { useAuth } from '../state/auth.tsx';
import { useCatalog } from '../state/sync.tsx';
import type { Catalog } from '../state/sync.tsx';

type Size = 's' | 'm' | 'l';
/** Côté du QR, en millimètres. */
const QR_MM: Record<Size, number> = { s: 16, m: 20, l: 32 };

interface LabelItem {
  key: string;
  kind: 'tool' | 'location';
  code: string;
  name: string;
  detail: string;
}

function QrSvg({ text, mm }: { text: string; mm: number }) {
  const [svg, setSvg] = useState('');
  useEffect(() => {
    let cancelled = false;
    // Marge blanche incluse (2 modules) : indispensable pour que le QR soit lisible une fois découpé.
    QRCode.toString(text, { type: 'svg', margin: 2, errorCorrectionLevel: 'M' })
      .then((markup) => {
        if (!cancelled) setSvg(markup);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [text]);
  // Le SVG vient de la bibliothèque de QR, à partir d'une adresse que nous construisons nous-mêmes.
  return <div style={{ width: `${mm}mm`, height: `${mm}mm`, flexShrink: 0 }} dangerouslySetInnerHTML={{ __html: svg }} data-qr={text} />;
}

export function AdminLabels() {
  const { t } = useI18n();
  const catalog = useCatalog() as Catalog;
  const { config } = useAuth();
  const [params, setParams] = useSearchParams();
  const [size, setSize] = useState<Size>('m');
  const [withChildren, setWithChildren] = useState(false);

  const toolCodes = params.get('t');
  const locationCode = params.get('l');
  const baseUrl = config?.publicUrl ?? window.location.origin;
  const uppercase = config?.qrUppercase ?? true;

  const items = useMemo<LabelItem[]>(() => {
    const list: LabelItem[] = [];
    for (const raw of (toolCodes ?? '').split(',')) {
      const tool = catalog.toolByCode.get(normalizeCode(raw) ?? '');
      if (tool) list.push({ key: `t-${tool.id}`, kind: 'tool', code: tool.code, name: tool.name, detail: locationPath(catalog, tool.locationId) });
    }
    const place = catalog.locationByCode.get(normalizeCode(locationCode ?? '') ?? '');
    if (place) {
      const wanted = withChildren ? subtreeIds(catalog.locations, place.id) : new Set([place.id]);
      for (const { node } of flatten(catalog.locations)) {
        if (wanted.has(node.id)) {
          list.push({ key: `l-${node.id}`, kind: 'location', code: node.code, name: node.name, detail: locationPath(catalog, node.id) });
        }
      }
    }
    return list;
  }, [catalog, toolCodes, locationCode, withChildren]);

  const selectedLocation = catalog.locationByCode.get(normalizeCode(locationCode ?? '') ?? '')?.id ?? null;
  const setLocation = (id: string | null): void => {
    setParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        const code = id ? catalog.locations.byId.get(id)?.code : undefined;
        if (code) next.set('l', code);
        else next.delete('l');
        return next;
      },
      { replace: true },
    );
  };

  return (
    <Stack gap="md">
      <Stack gap="md" className="no-print">
        <Group justify="space-between">
          <Title order={3}>{t('admin.labels')}</Title>
          <Button leftSection={<IconPrinter size={16} />} onClick={() => window.print()} disabled={items.length === 0} data-testid="print">
            {t('common.print')}
          </Button>
        </Group>
        <Text size="sm" c="dimmed">
          {t('admin.labels.hint')}
        </Text>
        <Group gap="md" align="flex-end">
          <div>
            <Text size="sm" fw={500} mb={4}>
              {t('admin.labels.size')}
            </Text>
            <SegmentedControl
              value={size}
              onChange={(value) => setSize(value as Size)}
              data={[
                { value: 's', label: t('admin.labels.size.s') },
                { value: 'm', label: t('admin.labels.size.m') },
                { value: 'l', label: t('admin.labels.size.l') },
              ]}
            />
          </div>
          <Box w={{ base: '100%', sm: 280 }}>
            <TreeSelect tree={catalog.locations} value={selectedLocation} onChange={setLocation} label={t('admin.labels.locations')} clearable />
          </Box>
          <Checkbox
            label={t('admin.labels.withChildren')}
            checked={withChildren}
            onChange={(event) => setWithChildren(event.currentTarget.checked)}
            disabled={!selectedLocation}
          />
        </Group>
      </Stack>

      {items.length === 0 ? (
        <EmptyState>{t('admin.labels.empty')}</EmptyState>
      ) : (
        <div className="labels" data-testid="labels">
          {items.map((item) => (
            <div key={item.key} className={`label label-${size}`} data-testid="label" data-code={item.code} data-kind={item.kind}>
              <QrSvg text={scanUrl(baseUrl, item.kind, item.code, uppercase)} mm={QR_MM[size]} />
              <div className="label-text">
                {size !== 's' && (
                  <div className="label-name">
                    {item.kind === 'location' ? '⌖ ' : ''}
                    {item.name}
                  </div>
                )}
                {size === 'l' && <div>{item.detail}</div>}
                <div className="label-code">{item.code}</div>
              </div>
            </div>
          ))}
        </div>
      )}
    </Stack>
  );
}
