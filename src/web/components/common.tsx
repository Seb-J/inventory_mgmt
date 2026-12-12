// Petites briques d'affichage partagées par les écrans.

import { Alert, Badge, Box, Center, Group, Loader, Stack, Text } from '@mantine/core';
import { IconAlertTriangle, IconTool } from '@tabler/icons-react';
import { useState } from 'react';
import type { ReactNode } from 'react';

import { pathLabel } from '../../shared/tree.ts';
import type { Id, StatusDTO, ToolDTO } from '../../shared/types.ts';
import { useI18n } from '../i18n/index.ts';
import { useMe } from '../state/auth.tsx';
import type { Catalog } from '../state/sync.tsx';

export function PageLoader() {
  return (
    <Center py="xl">
      <Loader />
    </Center>
  );
}

export function Notice({ children, color = 'yellow' }: { children: ReactNode; color?: string }) {
  return (
    <Alert color={color} icon={<IconAlertTriangle size={18} />} my="md">
      {children}
    </Alert>
  );
}

/** Photo ou vignette d'un outil ; un pictogramme si elle manque (ou n'est pas en cache hors réseau). */
export function ToolPhoto({ file, size, radius = 8, alt = '' }: { file: string | null; size: number | string; radius?: number; alt?: string }) {
  const [failed, setFailed] = useState<string | null>(null);
  const box = { width: size, height: size, borderRadius: radius, flexShrink: 0 } as const;
  if (!file || failed === file) {
    return (
      <Center style={{ ...box, background: 'var(--mantine-color-default-hover)' }} aria-hidden>
        <IconTool size={typeof size === 'number' ? Math.max(18, size * 0.45) : 48} color="var(--mantine-color-dimmed)" />
      </Center>
    );
  }
  return (
    <img
      src={`/media/${file}`}
      alt={alt}
      loading="lazy"
      decoding="async"
      onError={() => setFailed(file)}
      style={{ ...box, objectFit: 'cover', display: 'block' }}
    />
  );
}

export function StatusBadge({ status, size = 'sm' }: { status: StatusDTO | undefined; size?: string }) {
  if (!status) return null;
  return (
    <Badge color={status.color} variant="light" size={size}>
      {status.name}
    </Badge>
  );
}

/** « Libre », « Chez Untel » ou « C'est toi » : l'information principale d'une fiche. */
export function HolderBadge({ tool, catalog, size = 'sm' }: { tool: ToolDTO; catalog: Catalog; size?: string }) {
  const { t } = useI18n();
  const me = useMe();
  if (tool.holderId === null) {
    return (
      <Badge color="green" variant="light" size={size}>
        {t('tool.free')}
      </Badge>
    );
  }
  if (tool.holderId === me.id) {
    return (
      <Badge color="blue" variant="filled" size={size}>
        {t('tool.heldByMe')}
      </Badge>
    );
  }
  return (
    <Badge color="orange" variant="light" size={size}>
      {t('tool.heldBy', { name: catalog.userNames.get(tool.holderId) ?? '?' })}
    </Badge>
  );
}

export function locationPath(catalog: Catalog, locationId: Id): string {
  return pathLabel(catalog.locations, locationId) || '?';
}

/** Ligne « libellé : valeur » des fiches. */
export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Group gap="xs" wrap="nowrap" align="flex-start">
      <Text size="sm" c="dimmed" w={110} style={{ flexShrink: 0 }}>
        {label}
      </Text>
      <Box style={{ flex: 1, minWidth: 0 }}>{children}</Box>
    </Group>
  );
}

export function EmptyState({ children }: { children: ReactNode }) {
  return (
    <Stack align="center" py="xl" gap="xs">
      <Text c="dimmed" ta="center">
        {children}
      </Text>
    </Stack>
  );
}
