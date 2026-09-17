import { Badge, Button, Card, CardHeader, Dialog, DialogContent, FormField, Input, Select, Switch, useToast } from '@medro/design-system';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { getRouteApi } from '@tanstack/react-router';
import { Plus } from 'lucide-react';
import { useState } from 'react';
import { api, describeError } from '../../../shared/api/client';
import type { MessageKey } from '../../../shared/i18n/messages';
import { useT } from '../../../shared/i18n/useT';
import {
  CREATABLE_FIELD_TYPES,
  CUSTOM_FIELD_OBJECTS,
  adminPicklistValuesQuery,
  customFieldsQuery,
  picklistsQuery,
  toKey,
  type CreatableFieldType,
  type CustomField,
  type CustomFieldObject,
} from '../api';

const route = getRouteApi('/app/settings/fields');

const OBJECT_LABEL: Record<CustomFieldObject, MessageKey> = {
  lead: 'settings.fields.object.lead',
  contact: 'settings.fields.object.contact',
  account: 'settings.fields.object.account',
  opportunity: 'settings.fields.object.opportunity',
};

const TYPE_LABEL: Record<CreatableFieldType, MessageKey> = {
  text: 'settings.fields.type.text',
  number: 'settings.fields.type.number',
  currency: 'settings.fields.type.currency',
  date: 'settings.fields.type.date',
  checkbox: 'settings.fields.type.checkbox',
  url: 'settings.fields.type.url',
};

/** FR-12.4 custom fields and FR-16.1 picklists. */
export function FieldsPage() {
  const t = useT();
  const toast = useToast();
  const queryClient = useQueryClient();
  const search = route.useSearch();
  const navigate = route.useNavigate();
  const objectType = search.object ?? 'lead';
  const fields = useQuery(customFieldsQuery(objectType));
  const [creating, setCreating] = useState(false);
  const [retiring, setRetiring] = useState<CustomField | null>(null);

  const retire = useMutation({
    mutationFn: (id: string) => api.delete('/api/v1/admin/fields/{id}', { path: { id } }),
    onSuccess: () => {
      toast({ title: t('settings.fields.retired'), tone: 'success' });
      void queryClient.invalidateQueries({ queryKey: ['admin', 'fields'] });
      void queryClient.invalidateQueries({ queryKey: ['fields'] });
      setRetiring(null);
    },
    onError: (error) => toast({ title: describeError(error).title, tone: 'danger' }),
  });

  const active = (fields.data ?? []).filter((field) => field.active);

  return (
    <div className="flex flex-col gap-4 px-6 pb-6 pt-4">
      <div>
        <h1 className="text-3xl font-semibold tracking-tight text-fg">{t('settings.fields.title')}</h1>
        <p className="mt-1 text-sm text-fg-muted">{t('settings.fields.help')}</p>
      </div>

      <Card className="max-w-4xl">
        <CardHeader
          title={t('settings.fields.customFields')}
          actions={
            <div className="flex flex-wrap items-center gap-2">
              <div className="w-40">
                <Select
                  value={objectType}
                  onValueChange={(value) => void navigate({ search: (previous) => ({ ...previous, object: value as CustomFieldObject }), replace: true })}
                  aria-label={t('settings.fields.object')}
                  options={CUSTOM_FIELD_OBJECTS.map((object) => ({ value: object, label: t(OBJECT_LABEL[object]) }))}
                />
              </div>
              <Button size="sm" variant="primary" leadingIcon={Plus} onClick={() => setCreating(true)}>
                {t('settings.fields.new')}
              </Button>
            </div>
          }
        />
        {!fields.isPending && active.length === 0 ? (
          <p className="px-4 pb-4 text-sm text-fg-muted">{t('settings.fields.none')}</p>
        ) : (
          <ul aria-label={t('settings.fields.customFields')} className="flex flex-col px-4 pb-4">
            {active.map((field) => (
              <li key={field.id} className="flex flex-wrap items-center gap-3 border-b border-line py-2.5 last:border-b-0">
                <div className="min-w-0 flex-1">
                  <span className="block text-sm font-medium text-fg">{field.label}</span>
                  <span className="block tabular text-xs text-fg-secondary">{field.key}</span>
                </div>
                <Badge tone="neutral">{TYPE_LABEL[field.fieldType as CreatableFieldType] ? t(TYPE_LABEL[field.fieldType as CreatableFieldType]) : field.fieldType}</Badge>
                {field.required ? <Badge tone="info">{t('settings.fields.required')}</Badge> : null}
                <Button size="sm" variant="ghost" aria-label={t('settings.fields.retireField', { label: field.label })} onClick={() => setRetiring(field)}>
                  {t('settings.fields.retire')}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <PicklistsCard />

      {creating ? <FieldDialog objectType={objectType} onClose={() => setCreating(false)} /> : null}
      {retiring ? (
        <Dialog open onOpenChange={(open) => (open ? undefined : setRetiring(null))}>
          <DialogContent
            size="sm"
            title={t('settings.fields.retireTitle', { label: retiring.label })}
            description={t('settings.fields.retireHelp')}
            footer={
              <>
                <Button onClick={() => setRetiring(null)}>{t('common.cancel')}</Button>
                <Button variant="danger" loading={retire.isPending} onClick={() => retire.mutate(retiring.id)}>
                  {t('settings.fields.retire')}
                </Button>
              </>
            }
          >
            <p className="tabular text-xs text-fg-secondary">{retiring.key}</p>
          </DialogContent>
        </Dialog>
      ) : null}
    </div>
  );
}

function FieldDialog({ objectType, onClose }: { objectType: CustomFieldObject; onClose: () => void }) {
  const t = useT();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [label, setLabel] = useState('');
  const [key, setKey] = useState('');
  const [keyEdited, setKeyEdited] = useState(false);
  const [fieldType, setFieldType] = useState<CreatableFieldType>('text');
  const [required, setRequired] = useState(false);
  const [helpText, setHelpText] = useState('');
  const effectiveKey = keyEdited ? key : toKey(label, 'field');

  const create = useMutation({
    mutationFn: () =>
      api.post('/api/v1/admin/fields', {
        body: { objectType, key: effectiveKey, label: label.trim(), fieldType, required, ...(helpText.trim() ? { helpText: helpText.trim() } : {}) },
      }),
    onSuccess: () => {
      toast({ title: t('settings.fields.created'), tone: 'success' });
      void queryClient.invalidateQueries({ queryKey: ['admin', 'fields'] });
      void queryClient.invalidateQueries({ queryKey: ['fields'] });
      onClose();
    },
  });
  const problem = create.isError ? describeError(create.error) : null;

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent
        title={t('settings.fields.newTitle')}
        description={t(OBJECT_LABEL[objectType])}
        footer={
          <>
            <Button onClick={onClose}>{t('common.cancel')}</Button>
            <Button variant="primary" loading={create.isPending} disabled={!label.trim() || !effectiveKey} onClick={() => create.mutate()}>
              {t('settings.fields.create')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <FormField label={t('settings.fields.label')} required error={problem?.fieldErrors?.label}>
            <Input value={label} maxLength={120} onChange={(event) => setLabel(event.target.value)} />
          </FormField>
          <FormField label={t('settings.fields.key')} help={t('settings.fields.keyHelp')} error={problem?.fieldErrors?.key}>
            <Input
              value={effectiveKey}
              maxLength={63}
              className="font-mono"
              onChange={(event) => {
                setKeyEdited(true);
                setKey(event.target.value);
              }}
            />
          </FormField>
          <FormField label={t('settings.fields.type')}>
            <Select
              value={fieldType}
              onValueChange={(value) => setFieldType(value as CreatableFieldType)}
              options={CREATABLE_FIELD_TYPES.map((type) => ({ value: type, label: t(TYPE_LABEL[type]) }))}
            />
          </FormField>
          <FormField label={t('settings.fields.required')} inline>
            <Switch checked={required} onCheckedChange={setRequired} />
          </FormField>
          <FormField label={t('settings.fields.helpText')}>
            <Input value={helpText} maxLength={500} onChange={(event) => setHelpText(event.target.value)} />
          </FormField>
          {problem && !problem.fieldErrors ? (
            <p role="alert" className="text-sm text-danger-fg">
              {problem.detail ?? problem.title}
            </p>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function PicklistsCard() {
  const t = useT();
  const toast = useToast();
  const queryClient = useQueryClient();
  const search = route.useSearch();
  const navigate = route.useNavigate();
  const picklists = useQuery(picklistsQuery);
  const key = search.picklist ?? picklists.data?.[0]?.key;
  const values = useQuery({ ...adminPicklistValuesQuery(key ?? ''), enabled: Boolean(key) });
  const [label, setLabel] = useState('');

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['admin', 'picklists'] });
    void queryClient.invalidateQueries({ queryKey: ['picklists'] });
  };

  const add = useMutation({
    mutationFn: () => api.post('/api/v1/admin/picklists/{key}/values', { path: { key: key! }, body: { value: toKey(label, 'value'), label: label.trim() } }),
    onSuccess: () => {
      toast({ title: t('settings.picklists.added'), tone: 'success' });
      setLabel('');
      refresh();
    },
    onError: (error) => toast({ title: describeError(error).detail ?? describeError(error).title, tone: 'danger' }),
  });

  const retire = useMutation({
    mutationFn: (id: string) => api.delete('/api/v1/admin/picklists/values/{id}', { path: { id } }),
    onSuccess: () => {
      toast({ title: t('settings.picklists.retired'), tone: 'success' });
      refresh();
    },
    onError: (error) => toast({ title: describeError(error).detail ?? describeError(error).title, tone: 'danger' }),
  });

  return (
    <Card className="max-w-4xl">
      <CardHeader
        title={t('settings.picklists.title')}
        description={t('settings.picklists.help')}
        actions={
          <div className="w-56">
            <Select
              value={key}
              onValueChange={(value) => void navigate({ search: (previous) => ({ ...previous, picklist: value }), replace: true })}
              aria-label={t('settings.picklists.picklist')}
              options={(picklists.data ?? []).map((list) => ({ value: list.key, label: list.label }))}
            />
          </div>
        }
      />
      <div className="flex flex-col gap-3 px-4 pb-4">
        {(values.data ?? []).length === 0 && !values.isPending ? <p className="text-sm text-fg-muted">{t('settings.picklists.empty')}</p> : null}
        <ul aria-label={t('settings.picklists.values')} className="flex flex-col">
          {(values.data ?? []).map((value) => (
            <li key={value.id} className="flex items-center gap-3 border-b border-line py-2 last:border-b-0">
              <span className="min-w-0 flex-1 truncate text-sm text-fg">{value.label}</span>
              <span className="tabular text-xs text-fg-secondary">{value.value}</span>
              <Button size="sm" variant="ghost" aria-label={t('settings.picklists.retireValue', { label: value.label })} onClick={() => retire.mutate(value.id)}>
                {t('settings.fields.retire')}
              </Button>
            </li>
          ))}
        </ul>
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (label.trim() && key) add.mutate();
          }}
        >
          <div className="min-w-0 flex-1">
            <FormField label={t('settings.picklists.newValue')}>
              <Input value={label} maxLength={120} onChange={(event) => setLabel(event.target.value)} />
            </FormField>
          </div>
          <Button type="submit" leadingIcon={Plus} loading={add.isPending} disabled={!label.trim() || !key}>
            {t('settings.picklists.add')}
          </Button>
        </form>
      </div>
    </Card>
  );
}
