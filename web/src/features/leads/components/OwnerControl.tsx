import { Combobox } from '@medro/design-system';
import { useQuery } from '@tanstack/react-query';
import { useCan } from '../../../shared/auth/me';
import { useT } from '../../../shared/i18n/useT';
import { directoryQuery } from '../api';
import { useReassignLead } from '../mutations';
import { OwnerCell } from './cells';

/**
 * FR-02.7's manager override: the owner is a searchable picker for whoever
 * holds `deal.reassign`, and plain text for everyone else. Optimistic, with
 * rollback if the server refuses.
 */
export function OwnerControl({ leadId, ownerId }: { leadId: string; ownerId: string | null }) {
  const t = useT();
  const can = useCan();
  const people = useQuery(directoryQuery);
  const reassign = useReassignLead();

  if (!can('deal.reassign')) return <OwnerCell ownerId={ownerId} />;

  return (
    <Combobox
      className="w-56"
      value={ownerId}
      onChange={(value) => {
        if (value && value !== ownerId) reassign.mutate({ id: leadId, ownerId: value });
      }}
      options={(people.data ?? []).map((person) => ({ value: person.id, label: person.fullName }))}
      loading={people.isPending}
      placeholder={t('leads.unassigned')}
      searchPlaceholder={t('leads.owner.search')}
      aria-label={t('leads.owner.change')}
    />
  );
}
