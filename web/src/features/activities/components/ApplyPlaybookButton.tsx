import { Button, Menu, type MenuItem } from '@medro/design-system';
import { useQuery } from '@tanstack/react-query';
import { ListChecks } from 'lucide-react';
import { useCan } from '../../../shared/auth/me';
import { useT } from '../../../shared/i18n/useT';
import { playbooksQuery, type RelatedType } from '../api';
import { useApplyPlaybook } from '../mutations';

/**
 * FR-05.5: applying a playbook drops its whole set of follow-ups onto the
 * record. Only the playbooks that apply to this object are offered — a lead
 * playbook on a deal would create tasks nobody asked for.
 */
export function ApplyPlaybookButton({ relatedType, relatedId }: { relatedType: RelatedType; relatedId: string }) {
  const t = useT();
  const can = useCan();
  const playbooks = useQuery(playbooksQuery);
  const apply = useApplyPlaybook();

  if (!can('task.write')) return null;

  const available = (playbooks.data ?? []).filter((playbook) => playbook.appliesTo === relatedType);
  if (available.length === 0) return null;

  const items: MenuItem[] = available.map((playbook) => ({
    key: playbook.key,
    label: playbook.name,
    onSelect: () => apply.mutate({ playbookKey: playbook.key, relatedType, relatedId }),
  }));

  return (
    <Menu
      items={items}
      label={t('tasks.playbook')}
      trigger={
        <Button variant="secondary" leadingIcon={ListChecks} loading={apply.isPending}>
          {t('tasks.playbook')}
        </Button>
      }
    />
  );
}
