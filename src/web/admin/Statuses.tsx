// Statuts des outils : libellé, couleur, statut par défaut, et case « alerte mail » qui décide
// si un passage à ce statut prévient les destinataires configurés. Tableau sur ordinateur, fiches sur téléphone.

import { ActionIcon, Button, ColorSwatch, Group, Radio, Select, Stack, Switch, Table, TextInput, Title } from '@mantine/core';
import { IconPlus, IconTrash } from '@tabler/icons-react';
import { useEffect, useState } from 'react';

import { LIMITS } from '../../shared/types.ts';
import type { StatusDTO } from '../../shared/types.ts';
import { api } from '../api.ts';
import { useI18n } from '../i18n/index.ts';
import { useCatalog } from '../state/sync.tsx';
import type { Catalog } from '../state/sync.tsx';
import { useIsMobile, useRun } from './hooks.ts';

const COLORS = ['green', 'lime', 'yellow', 'orange', 'red', 'pink', 'grape', 'violet', 'blue', 'cyan', 'teal', 'gray'];

function ColorSelect({ value, onChange, label }: { value: string; onChange: (value: string) => void; label?: string }) {
  return (
    <Select
      aria-label={label}
      data={COLORS}
      value={value}
      onChange={(next) => next && onChange(next)}
      allowDeselect={false}
      w={130}
      leftSection={<ColorSwatch color={`var(--mantine-color-${value}-6)`} size={14} />}
      renderOption={({ option }) => (
        <Group gap="xs">
          <ColorSwatch color={`var(--mantine-color-${option.value}-6)`} size={14} />
          {option.label}
        </Group>
      )}
    />
  );
}

function StatusRow({ status, mobile }: { status: StatusDTO; mobile: boolean }) {
  const { t } = useI18n();
  const run = useRun();
  const [name, setName] = useState(status.name);
  // Affichage immédiat du réglage, sans attendre l'aller-retour avec le serveur.
  const [emailAlert, setEmailAlert] = useState(status.emailAlert);
  const [color, setColor] = useState(status.color);
  useEffect(() => setEmailAlert(status.emailAlert), [status.emailAlert]);
  useEffect(() => setColor(status.color), [status.color]);

  const save = (patch: Parameters<typeof api.admin.statuses.update>[1]): void => {
    void run(() => api.admin.statuses.update(status.id, patch)).then((ok) => {
      // Refusé par le serveur : on revient à ce qui est réellement enregistré.
      if (!ok) {
        setEmailAlert(status.emailAlert);
        setColor(status.color);
      }
    });
  };

  // Les mêmes réglages dans les deux présentations ; sur téléphone, chacun porte son libellé.
  const nameInput = (
    <TextInput
      value={name}
      onChange={(event) => setName(event.currentTarget.value)}
      onBlur={() => {
        if (name.trim() !== '' && name.trim() !== status.name) save({ name: name.trim() });
        else setName(status.name);
      }}
      maxLength={LIMITS.name}
      aria-label={t('common.name')}
      style={mobile ? { flex: 1 } : undefined}
    />
  );
  const colorSelect = (
    <ColorSelect
      value={color}
      onChange={(next) => {
        setColor(next);
        save({ color: next });
      }}
      label={t('admin.statuses.color')}
    />
  );
  const alertSwitch = (
    <Switch
      checked={emailAlert}
      onChange={(event) => {
        const next = event.currentTarget.checked;
        setEmailAlert(next);
        save({ emailAlert: next });
      }}
      aria-label={t('admin.statuses.alert')}
      label={mobile ? t('admin.statuses.alert') : undefined}
      data-testid="status-alert"
    />
  );
  const defaultRadio = (
    <Radio
      checked={status.isDefault}
      onChange={() => save({ isDefault: true })}
      aria-label={t('admin.statuses.default')}
      label={mobile ? t('admin.statuses.default') : undefined}
      name="default-status"
    />
  );
  const remove = (
    <ActionIcon
      variant="subtle"
      color="red"
      disabled={status.isDefault}
      onClick={() => void run(() => api.admin.statuses.remove(status.id), t('common.done'))}
      aria-label={t('common.delete')}
    >
      <IconTrash size={16} />
    </ActionIcon>
  );

  if (mobile) {
    return (
      <Stack gap="xs" className="admin-row" data-testid="status-row" data-name={status.name}>
        <Group gap="xs" wrap="nowrap">
          {nameInput}
          {remove}
        </Group>
        <Group gap="md" justify="space-between">
          {colorSelect}
          {alertSwitch}
          {defaultRadio}
        </Group>
      </Stack>
    );
  }
  return (
    <Table.Tr data-testid="status-row" data-name={status.name}>
      <Table.Td>{nameInput}</Table.Td>
      <Table.Td>{colorSelect}</Table.Td>
      <Table.Td>{alertSwitch}</Table.Td>
      <Table.Td>{defaultRadio}</Table.Td>
      <Table.Td>{remove}</Table.Td>
    </Table.Tr>
  );
}

export function AdminStatuses() {
  const { t } = useI18n();
  const catalog = useCatalog() as Catalog;
  const run = useRun();
  const mobile = useIsMobile();
  const [name, setName] = useState('');
  const [color, setColor] = useState('blue');

  const add = async (): Promise<void> => {
    const ok = await run(() => api.admin.statuses.create({ name: name.trim(), color, emailAlert: false }), t('common.done'));
    if (ok) setName('');
  };

  return (
    <Stack gap="md" maw={760}>
      <Title order={3}>{t('admin.statuses')}</Title>
      {mobile ? (
        <div data-testid="status-list">
          {catalog.snapshot.statuses.map((status) => (
            <StatusRow key={`${status.id}:${status.name}`} status={status} mobile />
          ))}
        </div>
      ) : (
        <Table verticalSpacing="xs">
          <Table.Thead>
            <Table.Tr>
              <Table.Th>{t('common.name')}</Table.Th>
              <Table.Th>{t('admin.statuses.color')}</Table.Th>
              <Table.Th>{t('admin.statuses.alert')}</Table.Th>
              <Table.Th>{t('admin.statuses.default')}</Table.Th>
              <Table.Th w={40} />
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {catalog.snapshot.statuses.map((status) => (
              <StatusRow key={`${status.id}:${status.name}`} status={status} mobile={false} />
            ))}
          </Table.Tbody>
        </Table>
      )}

      <form
        onSubmit={(event) => {
          event.preventDefault();
          void add();
        }}
      >
        <Group gap="xs" align="flex-end">
          <TextInput
            label={t('admin.statuses.new')}
            value={name}
            onChange={(event) => setName(event.currentTarget.value)}
            maxLength={LIMITS.name}
            w={{ base: '100%', sm: 260 }}
            data-testid="status-name"
          />
          <ColorSelect value={color} onChange={setColor} label={t('admin.statuses.color')} />
          <Button type="submit" leftSection={<IconPlus size={16} />} disabled={name.trim() === ''} data-testid="status-add">
            {t('common.add')}
          </Button>
        </Group>
      </form>
    </Stack>
  );
}
