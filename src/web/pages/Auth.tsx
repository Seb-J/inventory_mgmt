// Connexion, création de compte, mot de passe oublié, choix d'un mot de passe par lien.

import { Alert, Anchor, Button, Center, Paper, PasswordInput, SegmentedControl, Stack, Text, TextInput, Title } from '@mantine/core';
import { IconTool } from '@tabler/icons-react';
import { useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';

import { LIMITS, LOCALES } from '../../shared/types.ts';
import type { Locale } from '../../shared/types.ts';
import { api, errorMessage } from '../api.ts';
import { setLocale, useI18n } from '../i18n/index.ts';
import { useAuth } from '../state/auth.tsx';

function AuthShell({ title, children }: { title: string; children: ReactNode }) {
  const { locale } = useI18n();
  const { config } = useAuth();
  return (
    <Center mih="100dvh" p="md">
      <Stack w="100%" maw={380} gap="md">
        <Stack align="center" gap={4}>
          <IconTool size={40} color="var(--mantine-primary-color-filled)" />
          <Text fw={700} size="lg">
            {config?.appName ?? 'Outils'}
          </Text>
        </Stack>
        <Paper withBorder p="lg" radius="md">
          <Stack gap="sm">
            <Title order={3}>{title}</Title>
            {children}
          </Stack>
        </Paper>
        <SegmentedControl
          size="xs"
          value={locale}
          onChange={(value) => setLocale(value as Locale)}
          data={LOCALES.map((value) => ({ value, label: value.toUpperCase() }))}
          aria-label="Langue / Language / Taal"
        />
      </Stack>
    </Center>
  );
}

function useSubmit(action: () => Promise<void>): { busy: boolean; error: string | null; submit: (event: FormEvent) => void } {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    action()
      .catch((caught: unknown) => setError(errorMessage(caught)))
      .finally(() => setBusy(false));
  };
  return { busy, error, submit };
}

export function LoginPage() {
  const { t } = useI18n();
  const { login, expired, config } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const { busy, error, submit } = useSubmit(() => login(email, password));

  return (
    <AuthShell title={t('auth.login.title')}>
      {expired && <Alert color="yellow">{t('auth.expired')}</Alert>}
      <form onSubmit={submit}>
        <Stack gap="sm">
          <TextInput
            label={t('common.email')}
            type="email"
            autoComplete="username"
            value={email}
            onChange={(event) => setEmail(event.currentTarget.value)}
            required
            data-testid="email"
          />
          <PasswordInput
            label={t('auth.password')}
            autoComplete="current-password"
            value={password}
            onChange={(event) => setPassword(event.currentTarget.value)}
            required
            data-testid="password"
          />
          {error && (
            <Text size="sm" c="red" data-testid="form-error">
              {error}
            </Text>
          )}
          <Button type="submit" loading={busy} size="md" data-testid="submit">
            {t('auth.login.submit')}
          </Button>
          <Text size="xs" c="dimmed" ta="center">
            {t('auth.login.stay')}
          </Text>
        </Stack>
      </form>
      <Stack gap={4} align="center">
        <Anchor component={Link} to="/forgot" size="sm">
          {t('auth.login.forgot')}
        </Anchor>
        {config?.registrationOpen !== false && (
          <Anchor component={Link} to="/register" size="sm">
            {t('auth.login.register')}
          </Anchor>
        )}
      </Stack>
    </AuthShell>
  );
}

export function RegisterPage() {
  const { t, locale } = useI18n();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [done, setDone] = useState(false);
  const { busy, error, submit } = useSubmit(async () => {
    await api.register({ name: name.trim(), email, locale });
    setDone(true);
  });

  return (
    <AuthShell title={t('auth.register.title')}>
      {done ? (
        <Alert color="green" data-testid="register-done">
          {t('auth.register.done')}
        </Alert>
      ) : (
        <form onSubmit={submit}>
          <Stack gap="sm">
            <TextInput
              label={t('common.name')}
              autoComplete="name"
              value={name}
              onChange={(event) => setName(event.currentTarget.value)}
              maxLength={LIMITS.name}
              required
              data-testid="name"
            />
            <TextInput
              label={t('common.email')}
              type="email"
              autoComplete="username"
              value={email}
              onChange={(event) => setEmail(event.currentTarget.value)}
              required
              data-testid="email"
            />
            <Text size="xs" c="dimmed">
              {t('auth.register.how')}
            </Text>
            {error && (
              <Text size="sm" c="red" data-testid="form-error">
                {error}
              </Text>
            )}
            <Button type="submit" loading={busy} size="md" data-testid="submit">
              {t('auth.register.submit')}
            </Button>
          </Stack>
        </form>
      )}
      <Anchor component={Link} to="/login" size="sm" ta="center">
        {t('auth.haveAccount')}
      </Anchor>
    </AuthShell>
  );
}

export function ForgotPage() {
  const { t } = useI18n();
  const [email, setEmail] = useState('');
  const [done, setDone] = useState(false);
  const { busy, error, submit } = useSubmit(async () => {
    await api.forgot(email);
    setDone(true);
  });

  return (
    <AuthShell title={t('auth.forgot.title')}>
      {done ? (
        <Alert color="green" data-testid="forgot-done">
          {t('auth.forgot.done')}
        </Alert>
      ) : (
        <form onSubmit={submit}>
          <Stack gap="sm">
            <TextInput
              label={t('common.email')}
              type="email"
              autoComplete="username"
              value={email}
              onChange={(event) => setEmail(event.currentTarget.value)}
              required
              data-testid="email"
            />
            {error && (
              <Text size="sm" c="red" data-testid="form-error">
                {error}
              </Text>
            )}
            <Button type="submit" loading={busy} size="md" data-testid="submit">
              {t('auth.forgot.submit')}
            </Button>
          </Stack>
        </form>
      )}
      <Anchor component={Link} to="/login" size="sm" ta="center">
        {t('common.back')}
      </Anchor>
    </AuthShell>
  );
}

export function ResetPage() {
  const { t } = useI18n();
  const { token = '' } = useParams();
  const [params] = useSearchParams();
  const [password, setPassword] = useState('');
  const [done, setDone] = useState(false);
  const { busy, error, submit } = useSubmit(async () => {
    await api.reset(token, password);
    setDone(true);
  });

  return (
    <AuthShell title={t('auth.reset.title')}>
      {done ? (
        <>
          <Alert color="green" data-testid="reset-done">
            {t('auth.reset.done')}
          </Alert>
          <Button component={Link} to="/login" size="md">
            {t('auth.login.submit')}
          </Button>
        </>
      ) : (
        <form onSubmit={submit}>
          <Stack gap="sm">
            {params.get('invite') === '1' && <Text size="sm">{t('auth.reset.welcome')}</Text>}
            <PasswordInput
              label={t('auth.reset.new')}
              description={t('auth.register.hint')}
              autoComplete="new-password"
              value={password}
              onChange={(event) => setPassword(event.currentTarget.value)}
              minLength={LIMITS.passwordMin}
              required
              data-testid="password"
            />
            {error && (
              <Text size="sm" c="red" data-testid="form-error">
                {error}
              </Text>
            )}
            <Button type="submit" loading={busy} size="md" data-testid="submit">
              {t('common.save')}
            </Button>
          </Stack>
        </form>
      )}
    </AuthShell>
  );
}
