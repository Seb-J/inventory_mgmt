// Page d'un lieu, ouverte en scannant son QR. On y dépose les outils qu'on laisse sur place :
// ils changent de lieu, ne sont plus au nom de personne, et un mail d'alerte part.

import { Badge, Button, Checkbox, Group, Paper, Stack, Text, Title, UnstyledButton } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconMapPin, IconMapPinShare } from '@tabler/icons-react';
import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';

import { normalizeCode } from '../../shared/codes.ts';
import { subtreeIds } from '../../shared/tree.ts';
import type { Id, LocationDTO, ToolDTO } from '../../shared/types.ts';
import { HolderBadge, locationPath, Notice, ToolPhoto } from '../components/common.tsx';
import { noteSheetLeft } from '../components/Scanner.tsx';
import { useI18n } from '../i18n/index.ts';
import { useMe } from '../state/auth.tsx';
import { useCatalog, useEngine } from '../state/sync.tsx';
import type { Catalog } from '../state/sync.tsx';

export function LocationPage() {
  const { code = '' } = useParams();
  const catalog = useCatalog();
  const { t } = useI18n();
  if (!catalog) return <Notice>{t('list.noCatalog')}</Notice>;
  const normalized = normalizeCode(code);
  const place = normalized ? catalog.locationByCode.get(normalized) : undefined;
  if (!place) return <Notice color="red">{t('location.notFound')}</Notice>;
  return <LocationSheet key={place.id} place={place} catalog={catalog} />;
}

function LocationSheet({ place, catalog }: { place: LocationDTO; catalog: Catalog }) {
  const { t, tn } = useI18n();
  const me = useMe();
  const engine = useEngine();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const requested = params.get('tool');

  // Même précaution que pour une fiche outil : de retour au scanner, ce lieu n'est pas rouvert aussitôt.
  useEffect(() => () => noteSheetLeft(place.code), [place.code]);

  // Candidats au dépôt : mes outils, plus celui désigné depuis sa fiche (même s'il n'est pas à mon nom).
  const candidates = useMemo(() => {
    const list: ToolDTO[] = catalog.view.tools.filter((tool) => tool.holderId === me.id);
    const extra = requested ? catalog.view.toolsById.get(requested) : undefined;
    if (extra && !list.some((tool) => tool.id === extra.id)) list.unshift(extra);
    return list;
  }, [catalog, me.id, requested]);

  const [checked, setChecked] = useState<Set<Id>>(() => new Set(requested ? [requested] : []));
  const selected = candidates.filter((tool) => checked.has(tool.id));

  const here = useMemo(() => {
    const ids = subtreeIds(catalog.locations, place.id);
    return catalog.view.tools.filter((tool) => ids.has(tool.locationId));
  }, [catalog, place.id]);

  const toggle = (id: Id): void => {
    setChecked((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const deposit = (): void => {
    for (const tool of selected) engine.enqueue({ type: 'deposit', toolId: tool.id, locationId: place.id });
    notifications.show({
      color: 'green',
      message: tn('location.deposited', selected.length, { place: locationPath(catalog, place.id) }),
    });
    navigator.vibrate?.(60);
    navigate('/', { replace: true });
  };

  return (
    <Stack gap="md" data-testid="location-sheet">
      <Group gap="sm" wrap="nowrap" align="flex-start">
        <IconMapPin size={28} />
        <div>
          <Title order={3}>{place.name}</Title>
          <Text size="sm" c="dimmed">
            {locationPath(catalog, place.id)} · <span style={{ fontFamily: 'monospace' }}>{place.code}</span>
          </Text>
        </div>
      </Group>

      <Paper withBorder p="sm" radius="md">
        <Stack gap="sm">
          <Title order={5}>{t('location.depositTitle')}</Title>
          {candidates.length === 0 ? (
            <Text size="sm" c="dimmed">
              {t('location.depositNone')}
            </Text>
          ) : (
            <>
              <Text size="sm" c="dimmed">
                {t('location.depositHint')}
              </Text>
              {candidates.map((tool) => (
                <Checkbox
                  key={tool.id}
                  checked={checked.has(tool.id)}
                  onChange={() => toggle(tool.id)}
                  size="md"
                  data-testid="deposit-check"
                  label={
                    <Group gap="xs" wrap="nowrap">
                      <ToolPhoto file={tool.thumb} size={36} />
                      <div>
                        <Text size="sm" fw={600}>
                          {tool.name}
                        </Text>
                        <Text size="xs" c="dimmed">
                          {locationPath(catalog, tool.locationId)}
                        </Text>
                      </div>
                    </Group>
                  }
                />
              ))}
              <Button
                size="lg"
                leftSection={<IconMapPinShare size={20} />}
                disabled={selected.length === 0}
                onClick={deposit}
                data-testid="deposit-confirm"
              >
                {tn('location.deposit', Math.max(selected.length, 1))}
              </Button>
            </>
          )}
        </Stack>
      </Paper>

      <Stack gap="xs">
        <Group gap="xs">
          <Title order={5}>{t('location.toolsHere')}</Title>
          <Badge variant="light" color="gray">
            {here.length}
          </Badge>
        </Group>
        {here.slice(0, 100).map((tool) => (
          <UnstyledButton key={tool.id} component={Link} to={`/t/${tool.code}`} className="tool-row">
            <Group gap="sm" wrap="nowrap">
              <ToolPhoto file={tool.thumb} size={36} />
              <Text size="sm" fw={500} style={{ flex: 1, minWidth: 0 }} lineClamp={1}>
                {tool.name}
              </Text>
              <HolderBadge tool={tool} catalog={catalog} />
            </Group>
          </UnstyledButton>
        ))}
      </Stack>
    </Stack>
  );
}
