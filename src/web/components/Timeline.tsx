// Historique d'un outil : qui l'a pris, rangé, déposé, les changements de statut, les transferts
// et les commentaires, dans un seul fil. Hors réseau, on montre le dernier fil connu.

import { ActionIcon, Box, Group, Paper, Stack, Text, Textarea, ThemeIcon, Title } from '@mantine/core';
import {
  IconArchive,
  IconArrowBackUp,
  IconHandGrab,
  IconMapPin,
  IconMessage,
  IconPlus,
  IconSend,
  IconStethoscope,
  IconTruck,
} from '@tabler/icons-react';
import { useEffect, useState, useSyncExternalStore } from 'react';
import type { ReactNode } from 'react';

import { LIMITS } from '../../shared/types.ts';
import type { EventDTO, Timeline as TimelineData, ToolDTO } from '../../shared/types.ts';
import { api } from '../api.ts';
import { useI18n } from '../i18n/index.ts';
import type { I18n } from '../i18n/index.ts';
import { formatDateTime, formatDay, relativeTime } from '../lib/format.ts';
import { useCatalog, useEngine } from '../state/sync.tsx';
import { cacheTimeline, loadCachedTimeline } from '../sync/browser.ts';

const QUICK_EMOJIS = ['👍', '⚠️', '🔧', '🔋', '✅', '❌'];
const LATE_AFTER = 2 * 60 * 1000;

function describe(event: EventDTO, refs: TimelineData['refs'], i18n: I18n): { icon: ReactNode; color: string; text: string } {
  const { t } = i18n;
  const p = event.payload;
  const user = (id: string | null | undefined): string => (id ? (refs.users[id] ?? '?') : '?');
  const place = (id: string | undefined): string => (id ? (refs.locations[id] ?? '?') : '?');
  const status = (id: string | undefined): string => (id ? (refs.statuses[id] ?? '?') : '?');
  const date = p.plannedDate ? formatDay(p.plannedDate, i18n.locale) : '?';

  switch (event.type) {
    case 'created':
      return { icon: <IconPlus size={14} />, color: 'gray', text: t('event.created') };
    case 'taken':
      return {
        icon: <IconHandGrab size={14} />,
        color: 'blue',
        text: p.fromHolderId ? t('event.takenFrom', { name: user(p.fromHolderId) }) : t('event.taken'),
      };
    case 'returned':
      return {
        icon: <IconArrowBackUp size={14} />,
        color: 'green',
        text: p.fromHolderId && p.fromHolderId !== event.actorId ? t('event.returnedFor', { name: user(p.fromHolderId) }) : t('event.returned'),
      };
    case 'deposited':
      return { icon: <IconMapPin size={14} />, color: 'grape', text: t('event.deposited', { to: place(p.toLocationId) }) };
    case 'status_changed':
      return {
        icon: <IconStethoscope size={14} />,
        color: 'orange',
        text: t('event.status_changed', { from: status(p.fromStatusId), to: status(p.toStatusId) }),
      };
    case 'location_set':
      return {
        icon: <IconMapPin size={14} />,
        color: 'grape',
        text: t('event.location_set', { from: place(p.fromLocationId), to: place(p.toLocationId) }),
      };
    case 'transfer_requested':
      return { icon: <IconTruck size={14} />, color: 'red', text: t('event.transfer_requested', { to: place(p.toLocationId), date }) };
    case 'transfer_approved':
      return { icon: <IconTruck size={14} />, color: 'green', text: t('event.transfer_approved', { date }) };
    case 'transfer_rescheduled':
      return { icon: <IconTruck size={14} />, color: 'yellow', text: t('event.transfer_rescheduled', { date }) };
    case 'transfer_started':
      return { icon: <IconTruck size={14} />, color: 'blue', text: t('event.transfer_started') };
    case 'transfer_done':
      return { icon: <IconTruck size={14} />, color: 'gray', text: t('event.transfer_done', { to: place(p.toLocationId) }) };
    case 'transfer_cancelled':
      return { icon: <IconTruck size={14} />, color: 'gray', text: t('event.transfer_cancelled') };
    case 'archived':
      return { icon: <IconArchive size={14} />, color: 'gray', text: t('event.archived') };
    case 'restored':
      return { icon: <IconArchive size={14} />, color: 'gray', text: t('event.restored') };
    case 'comment':
      return { icon: <IconMessage size={14} />, color: 'cyan', text: p.text ?? '' };
  }
}

function Row({ icon, color, title, meta, comment }: { icon: ReactNode; color: string; title: string; meta: string; comment?: boolean }) {
  return (
    <Group gap="sm" wrap="nowrap" align="flex-start">
      <ThemeIcon size={26} radius="xl" variant="light" color={color} mt={2}>
        {icon}
      </ThemeIcon>
      <Box style={{ flex: 1, minWidth: 0 }}>
        {comment ? (
          <Paper withBorder px="sm" py={6} radius="md">
            <Text size="sm" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
              {title}
            </Text>
          </Paper>
        ) : (
          <Text size="sm" fw={500} style={{ overflowWrap: 'anywhere' }}>
            {title}
          </Text>
        )}
        <Text size="xs" c="dimmed">
          {meta}
        </Text>
      </Box>
    </Group>
  );
}

export function ToolTimeline({ tool }: { tool: ToolDTO }) {
  const i18n = useI18n();
  const { t, td } = i18n;
  const engine = useEngine();
  const catalog = useCatalog();
  const outbox = useSyncExternalStore(engine.subscribe, () => engine.getState().outbox);
  const [data, setData] = useState<TimelineData | null>(null);
  const [live, setLive] = useState(false);
  const [failed, setFailed] = useState(false);
  const [comment, setComment] = useState('');
  const rev = catalog?.snapshot.rev ?? 0;

  useEffect(() => {
    let cancelled = false;
    void loadCachedTimeline(tool.id).then((cached) => {
      if (!cancelled && cached) setData((current) => current ?? cached);
    });
    api
      .timeline(tool.id)
      .then((fresh) => {
        if (cancelled) return;
        setData(fresh);
        setLive(true);
        setFailed(false);
        cacheTimeline(tool.id, fresh);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
    // Tout changement du catalogue peut concerner cet outil : on recharge son fil.
  }, [tool.id, rev]);

  const known = new Set(data?.events.map((e) => e.id));
  // Mes gestes pas encore confirmés par le serveur, les plus récents en haut.
  const pending = outbox.filter((a) => a.toolId === tool.id && !known.has(a.id)).reverse();

  const send = (): void => {
    const text = comment.trim();
    if (text === '') return;
    engine.enqueue({ type: 'comment', toolId: tool.id, text });
    setComment('');
  };

  return (
    <Stack gap="sm" data-testid="timeline">
      <Title order={4}>{t('timeline.title')}</Title>

      <Group gap={6}>
        {QUICK_EMOJIS.map((emoji) => (
          <ActionIcon key={emoji} variant="default" size="lg" onClick={() => setComment((c) => c + emoji)} aria-label={emoji}>
            <span style={{ fontSize: 18 }}>{emoji}</span>
          </ActionIcon>
        ))}
      </Group>
      <Group gap="xs" align="flex-end" wrap="nowrap">
        <Textarea
          placeholder={t('timeline.commentPlaceholder')}
          value={comment}
          onChange={(event) => setComment(event.currentTarget.value)}
          autosize
          minRows={1}
          maxRows={5}
          maxLength={LIMITS.comment}
          style={{ flex: 1 }}
          data-testid="comment-input"
        />
        <ActionIcon size="lg" onClick={send} disabled={comment.trim() === ''} aria-label={t('timeline.send')} data-testid="comment-send">
          <IconSend size={18} />
        </ActionIcon>
      </Group>

      {!live && failed && (
        <Text size="xs" c="dimmed">
          {data ? t('timeline.cached') : t('timeline.offline')}
        </Text>
      )}

      <Stack gap="sm">
        {pending.map((action) => (
          <Row
            key={action.id}
            icon={action.type === 'comment' ? <IconMessage size={14} /> : <IconHandGrab size={14} />}
            color="gray"
            title={action.type === 'comment' ? action.text : td(`action.${action.type}`, 'action.take')}
            meta={t('timeline.pending')}
            comment={action.type === 'comment'}
          />
        ))}
        {data?.events.map((event) => {
          const { icon, color, text } = describe(event, data.refs, i18n);
          const who = event.actorId ? (data.refs.users[event.actorId] ?? '?') : '';
          const late =
            event.recordedAt - event.occurredAt > LATE_AFTER
              ? ` (${t('event.late', { when: relativeTime(event.recordedAt, Date.now(), i18n.locale) })})`
              : '';
          return (
            <Row
              key={event.id}
              icon={icon}
              color={color}
              title={text}
              meta={`${who}${who ? ' · ' : ''}${formatDateTime(event.occurredAt, i18n.locale)}${late}`}
              comment={event.type === 'comment'}
            />
          );
        })}
        {data && data.events.length === 0 && pending.length === 0 && (
          <Text size="sm" c="dimmed">
            {t('timeline.empty')}
          </Text>
        )}
      </Stack>
    </Stack>
  );
}
