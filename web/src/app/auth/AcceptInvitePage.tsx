import { zodResolver } from '@hookform/resolvers/zod';
import { Button, FormField, Input, useToast } from '@medro/design-system';
import { setPasswordFormSchema, type SetPasswordForm } from '@medro/shared';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { AlertTriangle } from 'lucide-react';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { api, describeError } from '../../shared/api/client';
import { useT } from '../../shared/i18n/useT';

/** FR-01.6: an invited user sets a password; the server applies the policy and the breach check. */
export function AcceptInvitePage() {
  const t = useT();
  const toast = useToast();
  const navigate = useNavigate();
  const { token } = useSearch({ from: '/auth/accept-invite' });
  const [formError, setFormError] = useState<string | null>(token ? null : t('auth.invite.missingToken'));

  const form = useForm<SetPasswordForm>({
    resolver: zodResolver(setPasswordFormSchema),
    defaultValues: { password: '', confirm: '' },
  });

  const onSubmit = form.handleSubmit(async ({ password }) => {
    setFormError(null);
    try {
      await api.post('/api/v1/auth/accept-invite', { body: { token, password } });
      toast({ title: t('auth.invite.success'), tone: 'success' });
      await navigate({ to: '/login', search: {} });
    } catch (error) {
      const described = describeError(error);
      const passwordError = described.fieldErrors?.password;
      if (passwordError) form.setError('password', { message: passwordError });
      else setFormError(described.detail ?? described.title);
    }
  });

  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4" aria-labelledby="invite-title">
      <div>
        <h1 id="invite-title" className="text-xl font-semibold text-fg">
          {t('auth.invite.title')}
        </h1>
        <p className="mt-1 text-sm text-fg-muted">{t('auth.invite.subtitle')}</p>
      </div>
      {formError ? (
        <div role="alert" className="flex items-start gap-2 rounded-md border border-danger-border bg-danger-bg px-3 py-2 text-sm text-danger-fg">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
          {formError}
        </div>
      ) : null}
      <FormField label={t('auth.invite.password')} required help={t('auth.invite.help')} error={form.formState.errors.password?.message}>
        <Input type="password" autoComplete="new-password" {...form.register('password')} />
      </FormField>
      <FormField label={t('auth.invite.confirm')} required error={form.formState.errors.confirm?.message}>
        <Input type="password" autoComplete="new-password" {...form.register('confirm')} />
      </FormField>
      <Button type="submit" variant="primary" loading={form.formState.isSubmitting} disabled={!token} className="w-full">
        {t('auth.invite.submit')}
      </Button>
    </form>
  );
}
