import { Badge, cn } from '@medro/design-system';
import { useRouter } from '@tanstack/react-router';
import { ChevronRight } from 'lucide-react';
import { useT } from '../../../shared/i18n/useT';
import { relatedHref, useMarkRead, type NotificationItem } from '../api';

/**
 * One notification. The whole row is one button: opening it marks it read and
 * goes to the record it is about, so there is no second control to miss.
 */
export function NotificationRow({ item, onOpen, compact = false }: { item: NotificationItem; onOpen?: () => void; compact?: boolean }) {
  const t = useT();
  const router = useRouter();
  const markRead = useMarkRead();
  const href = relatedHref(item.relatedType, item.relatedId);

  return (
    <button
      type="button"
      onClick={() => {
        if (!item.readAt) markRead.mutate({ ids: [item.id] });
        if (href) {
          onOpen?.();
          void router.navigate({ href });
        }
      }}
      className={cn(
        'flex w-full items-start gap-3 text-left transition-colors duration-fast hover:bg-hover',
        compact ? 'px-3 py-2' : 'px-4 py-3',
        !item.readAt && 'bg-selected',
      )}
    >
      <span aria-hidden className={cn('mt-1.5 size-1.5 shrink-0 rounded-full', item.readAt ? 'bg-transparent' : item.urgent ? 'bg-danger' : 'bg-brand-500')} />
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-medium text-fg">{item.title}</span>
          {item.urgent && !compact ? <Badge tone="danger">{t('notifications.urgent')}</Badge> : null}
          {item.readAt ? null : <span className="sr-only">{t('notifications.unread')}</span>}
        </span>
        {item.body ? <span className={cn('block text-sm text-fg-secondary', compact && 'line-clamp-2')}>{item.body}</span> : null}
        <span className="tabular mt-0.5 block text-xs text-fg-secondary">{t.relative(item.createdAt)}</span>
      </span>
      {href && !compact ? <ChevronRight className="mt-1 size-4 shrink-0 text-fg-muted" aria-hidden /> : null}
    </button>
  );
}
