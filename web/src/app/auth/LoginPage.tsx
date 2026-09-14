import { zodResolver } from '@hookform/resolvers/zod';
import { Button, FormField, Input } from '@medro/design-system';
import { loginRequestSchema, type LoginRequest } from '@medro/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { AlertTriangle } from 'lucide-react';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { api, ApiError } from '../../shared/api/client';
import { meQuery } from '../../shared/auth/me';
import { tokenStore, type TokenPair } from '../../shared/auth/tokens';
import { useT } from '../../shared/i18n/useT';

function deviceLabel(): string {
  const ua = navigator.userAgent;
  const browser = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  const os = /Windows/.test(ua) ? 'Windows' : /Mac OS X/.test(ua) ? 'macOS' : /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Linux/.test(ua) ? 'Linux' : 'unknown OS';
  return `${browser} on ${os}`;
}

export function LoginPage() {
  const t = useT();
  const navigate = useNavigate();
  const search = useSearch({ from: '/auth/login' });
  const queryClient = useQueryClient();
  const [formError, setFormError] = useState<string | null>(search.reason === 'expired' ? t('auth.login.sessionEnded') : null);

  const form = useForm<LoginRequest>({
    resolver: zodResolver(loginRequestSchema),
    defaultValues: { email: '', password: '' },
  });

  const onSubmit = form.handleSubmit(async (values) => {
    setFormError(null);
    try {
      const pair = (await api.post('/api/v1/auth/login', { body: { ...values, deviceLabel: deviceLabel() } })) as TokenPair;
      tokenStore.set(pair);
      await queryClient.fetchQuery(meQuery);
      await navigate({ to: search.next ?? '/' });
    } catch (error) {
      if (error instanceof ApiError && error.status === 429) {
        const minutes = Math.max(1, Math.round(Number(error.problem.detail?.match(/\d+/)?.[0] ?? 15)));
        setFormError(t('auth.login.locked', { minutes }));
      } else if (error instanceof ApiError && (error.status === 401 || error.status === 400)) {
        setFormError(t('auth.login.invalid'));
      } else {
        setFormError(t('error.network'));
      }
    }
  });

  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4" aria-labelledby="login-title">
      <div>
        <h1 id="login-title" className="text-xl font-semibold text-fg">
          {t('auth.login.title')}
        </h1>
        <p className="mt-1 text-sm text-fg-muted">{t('auth.login.subtitle')}</p>
      </div>

      {formError ? (
        <div role="alert" className="flex items-start gap-2 rounded-md border border-danger-border bg-danger-bg px-3 py-2 text-sm text-danger-fg">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
          {formError}
        </div>
      ) : null}

      <FormField label={t('auth.email')} required error={form.formState.errors.email?.message}>
        <Input type="email" autoComplete="username" {...form.register('email')} />
      </FormField>
      <FormField label={t('auth.password')} required error={form.formState.errors.password?.message}>
        <Input type="password" autoComplete="current-password" {...form.register('password')} />
      </FormField>

      <Button type="submit" variant="primary" loading={form.formState.isSubmitting} className="mt-1 w-full">
        {t('auth.login.submit')}
      </Button>
    </form>
  );
}
