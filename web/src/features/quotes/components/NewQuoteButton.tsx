import { Button, Combobox, Dialog, DialogContent, FormField, Input } from '@medro/design-system';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { Plus } from 'lucide-react';
import { useState } from 'react';
import { useCan } from '../../../shared/auth/me';
import { useT } from '../../../shared/i18n/useT';
import { priceBookQuery } from '../api';
import { useCreateQuote } from '../mutations';

/**
 * FR-07.1: a quote starts from a deal, and the API needs at least one line — so
 * the first line is asked for here rather than creating an empty quote nobody
 * can send.
 */
export function NewQuoteButton({ opportunityId }: { opportunityId: string }) {
  const t = useT();
  const can = useCan();
  const navigate = useNavigate();
  const create = useCreateQuote();
  const [open, setOpen] = useState(false);
  const priceBook = useQuery({ ...priceBookQuery(), enabled: open });
  const [productId, setProductId] = useState<string | null>(null);
  const [description, setDescription] = useState('');
  const [quantity, setQuantity] = useState('1');
  const [rate, setRate] = useState('');

  if (!can('quote.write')) return null;

  const ready = Boolean(productId) || (description.trim() !== '' && rate.trim() !== '');

  const submit = () => {
    create.mutate(
      {
        opportunityId,
        lines: [
          {
            ...(productId ? { productId } : {}),
            ...(description.trim() ? { description: description.trim() } : {}),
            quantity: Number(quantity) || 1,
            ...(rate.trim() ? { unitRate: Number(rate) } : {}),
          },
        ],
      },
      {
        onSuccess: (result) => {
          setOpen(false);
          void navigate({ to: '/quotes/$quoteId', params: { quoteId: result.quoteId } });
        },
      },
    );
  };

  return (
    <>
      <Button size="sm" leadingIcon={Plus} onClick={() => setOpen(true)}>
        {t('quotes.new')}
      </Button>

      <Dialog open={open} onOpenChange={setOpen}>
        {open ? (
          <DialogContent
            size="sm"
            title={t('quotes.new')}
            description={t('quotes.newHelp')}
            footer={
              <>
                <Button onClick={() => setOpen(false)}>{t('common.cancel')}</Button>
                <Button variant="primary" disabled={!ready} loading={create.isPending} onClick={submit}>
                  {t('quotes.createDraft')}
                </Button>
              </>
            }
          >
            <div className="flex flex-col gap-3">
              <FormField label={t('quotes.line.product')}>
                <Combobox
                  value={productId}
                  onChange={(value, option) => {
                    setProductId(value);
                    const entry = (priceBook.data ?? []).find((item) => (item.productId ?? item.id) === value);
                    if (option) setDescription((current) => current || option.label);
                    if (entry) setRate(String(Number(entry.rate)));
                  }}
                  options={(priceBook.data ?? []).map((entry) => ({ value: entry.productId ?? entry.id, label: entry.name }))}
                  loading={priceBook.isPending}
                  clearable
                  searchPlaceholder={t('quotes.line.searchProducts')}
                />
              </FormField>
              <FormField label={t('quotes.line.description')} help={t('quotes.line.orDescription')}>
                <Input value={description} onChange={(event) => setDescription(event.target.value)} />
              </FormField>
              <div className="grid grid-cols-2 gap-3">
                <FormField label={t('quotes.line.qty')}>
                  <Input value={quantity} inputMode="decimal" className="tabular" onChange={(event) => setQuantity(event.target.value)} />
                </FormField>
                <FormField label={t('quotes.line.rate')}>
                  <Input value={rate} inputMode="decimal" className="tabular" onChange={(event) => setRate(event.target.value)} />
                </FormField>
              </div>
            </div>
          </DialogContent>
        ) : null}
      </Dialog>
    </>
  );
}
