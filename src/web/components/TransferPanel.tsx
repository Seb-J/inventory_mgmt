// Bouton de transfert d'une fiche outil. Tant que l'outil n'est pas arrivé à destination, le bouton
// reste rouge : il rappelle que l'outil est attendu ailleurs, que la demande soit validée ou non.
// L'étape (demandé, validé, en route) se lit dans son libellé, et garde sa propre couleur dans le
// détail qui s'ouvre au clic comme dans le calendrier des admins.

import { Anchor, Badge, Button, Group, Modal, Stack, Text, Textarea, TextInput } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconTruck } from '@tabler/icons-react';
import { useState } from 'react';
import { Link } from 'react-router';

import { LIMITS } from '../../shared/types.ts';
import type { Id, ToolDTO, TransferDTO, TransferState } from '../../shared/types.ts';
import { useI18n } from '../i18n/index.ts';
import { formatDay, todayIso } from '../lib/format.ts';
import { useMe } from '../state/auth.tsx';
import { useEngine } from '../state/sync.tsx';
import type { Catalog } from '../state/sync.tsx';
import { Field, locationPath } from './common.tsx';
import { TreeSelect } from './TreeSelect.tsx';

/** Couleur du rappel « attendu ailleurs » sur la fiche et dans la liste, tant que le transfert est en cours. */
export const TRANSFER_PENDING_COLOR = 'red';

/** Couleur de chaque étape, là où on suit l'avancement : détail du transfert, écrans d'administration. */
export const TRANSFER_COLORS: Record<TransferState, string> = {
  requested: 'red',
  approved: 'green',
  in_transit: 'blue',
  done: 'gray',
  cancelled: 'gray',
};

export function TransferPanel({ tool, transfer, catalog }: { tool: ToolDTO; transfer: TransferDTO | undefined; catalog: Catalog }) {
  const { t, locale } = useI18n();
  const me = useMe();
  const engine = useEngine();
  const [opened, setOpened] = useState(false);
  const [destination, setDestination] = useState<Id | null>(null);
  const [date, setDate] = useState(() => todayIso(1));
  const [remark, setRemark] = useState('');
  const [error, setError] = useState<string | null>(null);

  const state = transfer?.state ?? 'none';
  const active = transfer !== undefined && transfer.state !== 'done' && transfer.state !== 'cancelled';

  const submit = (): void => {
    if (!destination || !date) {
      setError(t('error.invalid'));
      return;
    }
    if (destination === tool.locationId) {
      setError(t('error.same_location'));
      return;
    }
    engine.enqueue({ type: 'transfer_request', toolId: tool.id, toLocationId: destination, plannedDate: date, remark: remark.trim() });
    notifications.show({ color: 'green', message: t('transfer.requested') });
    setOpened(false);
    setDestination(null);
    setRemark('');
    setError(null);
  };

  return (
    <>
      <Button
        variant={active ? 'filled' : 'default'}
        color={active ? TRANSFER_PENDING_COLOR : 'gray'}
        leftSection={<IconTruck size={18} />}
        onClick={() => setOpened(true)}
        fullWidth
        data-testid="transfer-button"
        data-state={state}
      >
        {transfer && transfer.state !== 'done' && transfer.state !== 'cancelled'
          ? t(`transfer.button.${transfer.state}`)
          : t('transfer.button.none')}
      </Button>

      <Modal opened={opened} onClose={() => setOpened(false)} title={transfer ? t('transfer.details') : t('transfer.request.title')} centered>
        {transfer ? (
          <Stack gap="xs">
            <Field label={t('transfer.state')}>
              <Badge color={TRANSFER_COLORS[transfer.state]} data-testid="transfer-state">
                {t(`transfer.state.${transfer.state}`)}
              </Badge>
            </Field>
            <Field label={t('transfer.from')}>
              <Text size="sm">{locationPath(catalog, transfer.fromLocationId)}</Text>
            </Field>
            <Field label={t('transfer.destination')}>
              <Text size="sm" fw={600}>
                {locationPath(catalog, transfer.toLocationId)}
              </Text>
            </Field>
            <Field label={t('transfer.date')}>
              <Text size="sm">{formatDay(transfer.plannedDate, locale)}</Text>
            </Field>
            <Field label={t('transfer.requestedBy')}>
              <Text size="sm">{catalog.userNames.get(transfer.requestedBy) ?? '?'}</Text>
            </Field>
            {transfer.remark && (
              <Field label={t('transfer.remark')}>
                <Text size="sm" style={{ whiteSpace: 'pre-wrap' }}>
                  {transfer.remark}
                </Text>
              </Field>
            )}
            {me.role === 'admin' && (
              <Anchor component={Link} to="/admin/transfers" size="sm" mt="xs">
                {t('admin.transfers')} →
              </Anchor>
            )}
          </Stack>
        ) : (
          <Stack gap="sm">
            <TreeSelect
              tree={catalog.locations}
              value={destination}
              onChange={(value) => {
                setDestination(value);
                setError(null);
              }}
              label={t('transfer.destination')}
              confirmNonLeaf
              required
              testId="transfer-destination"
            />
            <TextInput
              type="date"
              label={t('transfer.date')}
              value={date}
              min={todayIso()}
              onChange={(event) => setDate(event.currentTarget.value)}
              required
              data-testid="transfer-date"
            />
            <Textarea
              label={t('transfer.remark')}
              value={remark}
              onChange={(event) => setRemark(event.currentTarget.value)}
              maxLength={LIMITS.remark}
              autosize
              minRows={2}
              data-testid="transfer-remark"
            />
            {error && (
              <Text size="sm" c="red">
                {error}
              </Text>
            )}
            <Group justify="flex-end">
              <Button variant="default" onClick={() => setOpened(false)}>
                {t('common.cancel')}
              </Button>
              <Button onClick={submit} data-testid="transfer-submit">
                {t('transfer.request.submit')}
              </Button>
            </Group>
          </Stack>
        )}
      </Modal>
    </>
  );
}
