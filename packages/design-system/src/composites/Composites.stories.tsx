import type { Meta, StoryObj } from '@storybook/react';
import { Inbox, Phone, Plus, UserPlus } from 'lucide-react';
import { useState } from 'react';
import { Button } from '../primitives/Button.js';
import { Input } from '../primitives/Input.js';
import { CommandPalette } from './CommandPalette.js';
import { Menu, ToastProvider, useToast } from './Feedback.js';
import { CurrencyInput, DatePicker, DateRangePicker, FileDropzone, PhoneInput, TagInput } from './Inputs.js';
import {
  Breadcrumb,
  Card,
  CardBody,
  CardHeader,
  Dialog,
  DialogContent,
  DialogTrigger,
  Drawer,
  EmptyState,
  ErrorState,
  FormField,
  Pagination,
  Stepper,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from './Layout.js';
import { RichTextEditor } from './RichTextEditor.js';

const meta: Meta = { title: 'Composites/Overview' };
export default meta;
type Story = StoryObj;

export const Forms: Story = {
  render: function Render() {
    const [amount, setAmount] = useState<number | null>(2450000);
    const [currency, setCurrency] = useState('INR');
    const [phone, setPhone] = useState<string | null>('+919845000001');
    const [date, setDate] = useState<string | null>('2026-09-30');
    const [tags, setTags] = useState<string[]>(['hot', 'uae']);
    const [range, setRange] = useState({ from: '2026-07-01' as string | null, to: '2026-09-30' as string | null });
    return (
      <div className="grid max-w-lg gap-4">
        <FormField label="Company" required error="Provide a contact name or a company name.">
          <Input />
        </FormField>
        <FormField label="Amount" help="Converted to INR for reporting">
          <CurrencyInput value={amount} onChange={setAmount} currency={currency} onCurrencyChange={setCurrency} />
        </FormField>
        <FormField label="Phone">
          <PhoneInput value={phone} onChange={setPhone} />
        </FormField>
        <FormField label="Expected close">
          <DatePicker value={date} onChange={setDate} timeZone="Asia/Kolkata" />
        </FormField>
        <FormField label="Tags">
          <TagInput value={tags} onChange={setTags} suggestions={['partner', 'gem']} />
        </FormField>
        <DateRangePicker value={range} onChange={setRange} presets={[{ label: 'This quarter', range: { from: '2026-07-01', to: '2026-09-30' } }]} />
        <FileDropzone onFiles={() => undefined} accept=".csv,.xlsx" hint="CSV or XLSX, up to 10 MB" />
      </div>
    );
  },
};

export const Surfaces: Story = {
  render: () => (
    <div className="flex flex-col gap-4">
      <Breadcrumb items={[{ label: 'Deals', href: '#' }, { label: 'Fleet platform rebuild' }]} />
      <Stepper
        current="proposal_sent"
        steps={[
          { key: 'discovery', label: 'Discovery' },
          { key: 'scoping', label: 'Scoping' },
          { key: 'proposal_sent', label: 'Proposal Sent' },
          { key: 'negotiation', label: 'Negotiation' },
          { key: 'won', label: 'Closed Won', tone: 'won' },
        ]}
      />
      <Card className="max-w-md">
        <CardHeader title="Qualification" description="BANT must be complete to qualify" actions={<Button size="sm">Edit</Button>} />
        <CardBody>
          <Tabs defaultValue="overview">
            <TabsList aria-label="Record sections">
              <TabsTrigger value="overview">Overview</TabsTrigger>
              <TabsTrigger value="timeline" count={12}>
                Timeline
              </TabsTrigger>
            </TabsList>
            <TabsContent value="overview" className="pt-3 text-sm">
              Budget ₹25L · Authority CTO
            </TabsContent>
            <TabsContent value="timeline" className="pt-3 text-sm">
              12 activities
            </TabsContent>
          </Tabs>
        </CardBody>
      </Card>
      <Pagination hasPrevious={false} hasNext onPrevious={() => undefined} onNext={() => undefined} summary="50 of 300" />
    </div>
  ),
};

export const States: Story = {
  render: () => (
    <div className="grid max-w-2xl grid-cols-2 gap-4">
      <Card>
        <EmptyState icon={Inbox} title="No unassigned leads" description="New inbound leads land here until a rule assigns them." action={<Button variant="primary" leadingIcon={Plus}>New lead</Button>} />
      </Card>
      <Card>
        <ErrorState description="The leads list could not be loaded." requestId="01a09f1b-ce91-75eb" onRetry={() => undefined} />
      </Card>
    </div>
  ),
};

export const Overlays: Story = {
  render: function Render() {
    const [drawer, setDrawer] = useState(false);
    const [palette, setPalette] = useState(false);
    return (
      <div className="flex gap-2">
        <Dialog>
          <DialogTrigger asChild>
            <Button>Open dialog</Button>
          </DialogTrigger>
          <DialogContent title="Move to Proposal Sent" description="These exit criteria are not met yet" footer={<Button variant="primary">Save and move</Button>}>
            <ul className="list-disc pl-5 text-sm">
              <li>Amount</li>
              <li>Expected close date</li>
            </ul>
          </DialogContent>
        </Dialog>
        <Button onClick={() => setDrawer(true)}>Open drawer</Button>
        <Drawer open={drawer} onOpenChange={setDrawer} title="Zenith Pharma" description="Lead · New">
          <div className="p-4 text-sm">Quick view</div>
        </Drawer>
        <Button onClick={() => setPalette(true)}>Command palette</Button>
        <CommandPalette
          open={palette}
          onOpenChange={setPalette}
          items={[
            { id: 'go-leads', group: 'Navigate', label: 'Leads', icon: UserPlus, onSelect: () => undefined, shortcut: 'G L' },
            { id: 'log-call', group: 'Actions', label: 'Log a call', icon: Phone, onSelect: () => undefined },
          ]}
        />
        <Menu trigger={<Button>Menu</Button>} items={[{ key: 'a', label: 'Assign' }, { key: 'd', label: 'Delete', danger: true, separatorBefore: true }]} />
      </div>
    );
  },
};

function ToastDemo() {
  const toast = useToast();
  return (
    <Button onClick={() => toast({ title: 'Stage change failed', description: 'Amount is required for Proposal Sent.', tone: 'danger', action: { label: 'Retry', onClick: () => undefined } })}>
      Show toast
    </Button>
  );
}

export const Toasts: Story = {
  render: () => (
    <ToastProvider>
      <ToastDemo />
    </ToastProvider>
  ),
};

export const Editor: Story = {
  render: function Render() {
    const [html, setHtml] = useState('<p>Spoke to the CTO about the fleet rebuild.</p>');
    return (
      <div className="max-w-lg">
        <RichTextEditor
          aria-label="Note"
          value={html}
          onChange={(next) => setHtml(next)}
          searchMentions={async (q) => [{ id: 'u1', label: 'Priya Nair' }, { id: 'u2', label: 'Omar Haddad' }].filter((u) => u.label.toLowerCase().includes(q.toLowerCase()))}
        />
      </div>
    );
  },
};
