import { Badge, Button, Card, CardHeader, DataTable, Dialog, DialogContent, FormField, Input, Select, useToast, type ColumnDef, type Tone } from '@medro/design-system';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, UserPlus } from 'lucide-react';
import { useMemo, useState } from 'react';
import { api, describeError } from '../../../shared/api/client';
import { useT } from '../../../shared/i18n/useT';
import { rolesQuery, teamsQuery, usersQuery, type AdminUser } from '../api';

const STATUS_TONE: Record<string, Tone> = { active: 'success', invited: 'info', deactivated: 'neutral', locked: 'danger' };

/** FR-01.6: invite, deactivate with a transfer, and teams (FR-01.4). */
export function UsersPage() {
  const t = useT();
  const users = useQuery(usersQuery);
  const roles = useQuery(rolesQuery);
  const teams = useQuery(teamsQuery);
  const [inviting, setInviting] = useState(false);
  const [deactivating, setDeactivating] = useState<AdminUser | null>(null);
  const [creatingTeam, setCreatingTeam] = useState(false);

  const columns = useMemo<ColumnDef<AdminUser, unknown>[]>(
    () => [
      {
        id: 'name',
        header: t('settings.users.col.name'),
        size: 280,
        enableSorting: false,
        cell: ({ row }) => (
          <span className="flex min-w-0 flex-col">
            <span className="truncate text-sm font-medium text-fg">{row.original.fullName}</span>
            <span className="truncate text-xs text-fg-secondary">{row.original.email}</span>
          </span>
        ),
      },
      {
        id: 'role',
        header: t('settings.users.col.role'),
        size: 160,
        enableSorting: false,
        cell: ({ row }) => roles.data?.find((role) => role.id === row.original.roleId)?.name ?? row.original.roleKey,
      },
      {
        id: 'team',
        header: t('settings.users.col.team'),
        size: 160,
        enableSorting: false,
        cell: ({ row }) =>
          row.original.teamId ? (teams.data?.find((team) => team.id === row.original.teamId)?.name ?? t('common.none')) : t('settings.teams.none'),
      },
      {
        id: 'status',
        header: t('settings.users.col.status'),
        size: 130,
        enableSorting: false,
        cell: ({ row }) => (
          <Badge tone={STATUS_TONE[row.original.status] ?? 'neutral'}>
            <span className="capitalize">{row.original.status.replace(/_/g, ' ')}</span>
          </Badge>
        ),
      },
      {
        id: 'lastLogin',
        header: t('settings.users.col.lastLogin'),
        size: 140,
        enableSorting: false,
        meta: { numeric: true },
        cell: ({ row }) => (
          <span className="text-fg-secondary">{row.original.lastLoginAt ? t.relative(row.original.lastLoginAt) : t('settings.users.never')}</span>
        ),
      },
      {
        id: 'actions',
        header: t('settings.users.col.actions'),
        size: 130,
        enableSorting: false,
        cell: ({ row }) =>
          row.original.status === 'deactivated' ? null : (
            <Button size="sm" variant="ghost" onClick={() => setDeactivating(row.original)}>
              {t('settings.users.deactivate')}
            </Button>
          ),
      },
    ],
    [t, roles.data, teams.data],
  );

  return (
    <div className="flex flex-col gap-4 px-6 pb-6 pt-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight text-fg">{t('settings.users.title')}</h1>
          <p className="mt-1 text-sm text-fg-muted">{t('settings.users.help')}</p>
        </div>
        <Button variant="primary" leadingIcon={UserPlus} onClick={() => setInviting(true)}>
          {t('settings.users.invite')}
        </Button>
      </div>

      <Card className="flex flex-col overflow-hidden">
        <DataTable
          className="min-h-[16rem]"
          ariaLabel={t('settings.users.title')}
          data={users.data ?? []}
          columns={columns}
          getRowId={(row) => row.id}
          loading={users.isPending}
        />
      </Card>

      <Card>
        <CardHeader
          title={t('settings.teams.title')}
          actions={
            <Button size="sm" leadingIcon={Plus} onClick={() => setCreatingTeam(true)}>
              {t('settings.teams.new')}
            </Button>
          }
        />
        <ul aria-label={t('settings.teams.title')} className="flex flex-col px-4 pb-4">
          {(teams.data ?? []).map((team) => (
            <li key={team.id} className="flex items-center justify-between gap-3 border-b border-line py-2.5 text-sm last:border-b-0">
              <span className="text-fg">{team.name}</span>
              <span className="text-fg-secondary">
                {team.managerId ? (users.data?.find((user) => user.id === team.managerId)?.fullName ?? t('common.none')) : t('settings.teams.noManager')}
              </span>
            </li>
          ))}
        </ul>
      </Card>

      {inviting ? <InviteDialog onClose={() => setInviting(false)} /> : null}
      {deactivating ? <DeactivateDialog user={deactivating} onClose={() => setDeactivating(null)} /> : null}
      {creatingTeam ? <TeamDialog onClose={() => setCreatingTeam(false)} /> : null}
    </div>
  );
}

function InviteDialog({ onClose }: { onClose: () => void }) {
  const t = useT();
  const queryClient = useQueryClient();
  const roles = useQuery(rolesQuery);
  const teams = useQuery(teamsQuery);
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [roleId, setRoleId] = useState<string | undefined>(undefined);
  const [teamId, setTeamId] = useState('none');

  const invite = useMutation({
    mutationFn: async () =>
      (await api.post('/api/v1/users', {
        body: { fullName: fullName.trim(), email: email.trim(), roleId: roleId!, ...(teamId !== 'none' ? { teamId } : {}) },
      })) as { user: AdminUser; inviteToken: string },
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['admin', 'users'] }),
  });

  const problem = invite.isError ? describeError(invite.error) : null;
  const link = invite.data ? `${window.location.origin}/accept-invite?token=${encodeURIComponent(invite.data.inviteToken)}` : null;

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent
        title={t('settings.users.inviteTitle')}
        description={t('settings.users.inviteHelp')}
        footer={
          link ? (
            <Button variant="primary" onClick={onClose}>
              {t('settings.users.done')}
            </Button>
          ) : (
            <>
              <Button onClick={onClose}>{t('common.cancel')}</Button>
              <Button variant="primary" loading={invite.isPending} disabled={!fullName.trim() || !email.trim() || !roleId} onClick={() => invite.mutate()}>
                {t('settings.users.sendInvite')}
              </Button>
            </>
          )
        }
      >
        {link ? (
          <div className="flex flex-col gap-3">
            <p role="status" className="text-sm text-fg">
              {t('settings.users.invited', { name: invite.data!.user.fullName })}
            </p>
            <FormField label={t('settings.users.inviteLink')} help={t('settings.users.inviteLinkHelp')}>
              <Input readOnly value={link} onFocus={(event) => event.currentTarget.select()} />
            </FormField>
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            <FormField label={t('settings.users.fullName')} required error={problem?.fieldErrors?.fullName}>
              <Input value={fullName} maxLength={200} onChange={(event) => setFullName(event.target.value)} />
            </FormField>
            <FormField label={t('settings.users.email')} required error={problem?.fieldErrors?.email}>
              <Input type="email" value={email} maxLength={320} onChange={(event) => setEmail(event.target.value)} />
            </FormField>
            <FormField label={t('settings.users.role')} required>
              <Select
                value={roleId}
                onValueChange={setRoleId}
                placeholder={t('settings.users.rolePlaceholder')}
                options={(roles.data ?? []).map((role) => ({ value: role.id, label: role.name }))}
              />
            </FormField>
            <FormField label={t('settings.users.team')}>
              <Select
                value={teamId}
                onValueChange={setTeamId}
                options={[{ value: 'none', label: t('settings.teams.none') }, ...(teams.data ?? []).map((team) => ({ value: team.id, label: team.name }))]}
              />
            </FormField>
            {problem && !problem.fieldErrors ? (
              <p role="alert" className="text-sm text-danger-fg">
                {problem.detail ?? problem.title}
              </p>
            ) : null}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function DeactivateDialog({ user, onClose }: { user: AdminUser; onClose: () => void }) {
  const t = useT();
  const toast = useToast();
  const queryClient = useQueryClient();
  const users = useQuery(usersQuery);
  const [target, setTarget] = useState<string | undefined>(undefined);

  const deactivate = useMutation({
    mutationFn: () => api.post('/api/v1/users/{id}/deactivate', { path: { id: user.id }, body: { transferToUserId: target! } }),
    onSuccess: () => {
      toast({ title: t('settings.users.deactivated', { name: user.fullName }), tone: 'success' });
      void queryClient.invalidateQueries({ queryKey: ['admin', 'users'] });
      onClose();
    },
  });
  const problem = deactivate.isError ? describeError(deactivate.error) : null;

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent
        size="sm"
        title={t('settings.users.deactivateTitle', { name: user.fullName })}
        description={t('settings.users.deactivateHelp')}
        footer={
          <>
            <Button onClick={onClose}>{t('common.cancel')}</Button>
            <Button variant="danger" loading={deactivate.isPending} disabled={!target} onClick={() => deactivate.mutate()}>
              {t('settings.users.deactivate')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <FormField label={t('settings.users.transferTo')} required>
            <Select
              value={target}
              onValueChange={setTarget}
              placeholder={t('settings.users.transferPlaceholder')}
              options={(users.data ?? [])
                .filter((candidate) => candidate.id !== user.id && candidate.status === 'active')
                .map((candidate) => ({ value: candidate.id, label: candidate.fullName }))}
            />
          </FormField>
          {problem ? (
            <p role="alert" className="text-sm text-danger-fg">
              {problem.detail ?? problem.title}
            </p>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function TeamDialog({ onClose }: { onClose: () => void }) {
  const t = useT();
  const toast = useToast();
  const queryClient = useQueryClient();
  const users = useQuery(usersQuery);
  const [name, setName] = useState('');
  const [managerId, setManagerId] = useState('none');

  const create = useMutation({
    mutationFn: () => api.post('/api/v1/teams', { body: { name: name.trim(), ...(managerId !== 'none' ? { managerId } : {}) } }),
    onSuccess: () => {
      toast({ title: t('settings.teams.created'), tone: 'success' });
      void queryClient.invalidateQueries({ queryKey: ['teams'] });
      onClose();
    },
  });
  const problem = create.isError ? describeError(create.error) : null;

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent
        size="sm"
        title={t('settings.teams.new')}
        footer={
          <>
            <Button onClick={onClose}>{t('common.cancel')}</Button>
            <Button variant="primary" loading={create.isPending} disabled={!name.trim()} onClick={() => create.mutate()}>
              {t('settings.teams.create')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <FormField label={t('settings.teams.name')} required>
            <Input value={name} maxLength={120} onChange={(event) => setName(event.target.value)} />
          </FormField>
          <FormField label={t('settings.teams.manager')}>
            <Select
              value={managerId}
              onValueChange={setManagerId}
              options={[
                { value: 'none', label: t('settings.teams.noManager') },
                ...(users.data ?? []).filter((user) => user.status === 'active').map((user) => ({ value: user.id, label: user.fullName })),
              ]}
            />
          </FormField>
          {problem ? (
            <p role="alert" className="text-sm text-danger-fg">
              {problem.detail ?? problem.title}
            </p>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}
