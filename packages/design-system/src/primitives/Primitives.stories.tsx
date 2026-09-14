import type { Meta, StoryObj } from '@storybook/react';
import { Plus, Search, Settings, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Avatar, AvatarStack, Badge, StatusPill } from './Badge.js';
import { Button, IconButton, Link } from './Button.js';
import { Icon, Spinner } from './Icon.js';
import { Checkbox, Input, Radio, RadioGroup, Switch, Textarea } from './Input.js';
import { Divider, Kbd, Skeleton } from './Kbd.js';
import { Combobox, MultiSelect, Select, type Option } from './Select.js';
import { Popover, PopoverContent, PopoverTrigger, Tooltip } from './Tooltip.js';

const meta: Meta = { title: 'Primitives/Overview' };
export default meta;
type Story = StoryObj;

const owners: Option[] = [
  { value: 'u1', label: 'Priya Nair', description: 'Sales Rep · India' },
  { value: 'u2', label: 'Omar Haddad', description: 'Sales Rep · UAE' },
  { value: 'u3', label: 'Shami Sharma', description: 'Founder' },
];

export const Buttons: Story = {
  render: () => (
    <div className="flex flex-wrap items-center gap-2">
      <Button variant="primary" leadingIcon={Plus}>
        New lead
      </Button>
      <Button>Secondary</Button>
      <Button variant="ghost">Ghost</Button>
      <Button variant="danger" leadingIcon={Trash2}>
        Delete
      </Button>
      <Button variant="primary" loading>
        Saving
      </Button>
      <Button size="sm">Small</Button>
      <IconButton icon={Settings} label="Settings" />
      <IconButton icon={Search} label="Search" shortcut="/" variant="secondary" />
      <Link href="#">A link</Link>
    </div>
  ),
};

export const TextFields: Story = {
  render: () => (
    <div className="grid max-w-md gap-3">
      <Input aria-label="Company" placeholder="Company name" />
      <Input aria-label="Search" leading={<Icon icon={Search} />} placeholder="Search leads" />
      <Input aria-label="Email" invalid defaultValue="not-an-email" />
      <Textarea aria-label="Notes" placeholder="Pain points…" />
    </div>
  ),
};

export const Choices: Story = {
  render: function Render() {
    const [owner, setOwner] = useState<string | null>('u1');
    const [tags, setTags] = useState<string[]>(['u2']);
    return (
      <div className="grid max-w-md gap-3">
        <Select aria-label="Status" options={[{ value: 'new', label: 'New' }, { value: 'working', label: 'Working' }]} value="new" />
        <Combobox aria-label="Owner" value={owner} onChange={setOwner} options={owners} clearable onCreate={() => undefined} />
        <MultiSelect aria-label="Watchers" value={tags} onChange={setTags} options={owners} />
        <div className="flex items-center gap-2 text-sm">
          <Checkbox id="story-hot" defaultChecked />
          <label htmlFor="story-hot">Hot lead</label>
        </div>
        <RadioGroup defaultValue="services" aria-label="Business line">
          <div className="flex items-center gap-2 text-sm">
            <Radio id="story-services" value="services" />
            <label htmlFor="story-services">Services</label>
          </div>
          <div className="flex items-center gap-2 text-sm">
            <Radio id="story-medroworks" value="medroworks" />
            <label htmlFor="story-medroworks">MedroWorks</label>
          </div>
        </RadioGroup>
        <div className="flex items-center gap-2 text-sm">
          <Switch id="story-density" defaultChecked />
          <label htmlFor="story-density">Compact density</label>
        </div>
      </div>
    );
  },
};

export const Status: Story = {
  render: () => (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-2">
        {(['new', 'contacted', 'working', 'qualified', 'converted', 'unqualified', 'nurture'] as const).map((value) => (
          <StatusPill key={value} kind="lead" value={value} />
        ))}
      </div>
      <div className="flex flex-wrap gap-2">
        <StatusPill kind="sla" value="ok" label="1h 12m left" />
        <StatusPill kind="sla" value="warn" label="18m left" />
        <StatusPill kind="sla" value="breached" label="Breached" />
        <StatusPill kind="deal" value="won" />
        <StatusPill kind="deal" value="lost" />
        <Badge tone="brand">Founding Partner</Badge>
        <Badge>Services</Badge>
      </div>
      <div className="flex items-center gap-3">
        <Avatar name="Priya Nair" />
        <Avatar name="Omar Haddad" size="md" />
        <AvatarStack names={['Priya Nair', 'Omar Haddad', 'Shami Sharma', 'Asha Rao']} />
      </div>
    </div>
  ),
};

export const Overlays: Story = {
  render: () => (
    <div className="flex items-center gap-3">
      <Tooltip content="Create lead" shortcut="C">
        <Button>Hover me</Button>
      </Tooltip>
      <Popover>
        <PopoverTrigger asChild>
          <Button>Score breakdown</Button>
        </PopoverTrigger>
        <PopoverContent>
          <p className="text-sm">ICP 40 · Engagement 22</p>
        </PopoverContent>
      </Popover>
    </div>
  ),
};

export const Misc: Story = {
  render: () => (
    <div className="flex max-w-md flex-col gap-3">
      <p className="text-sm">
        Press <Kbd>Ctrl</Kbd> <Kbd>K</Kbd> to open the command palette
      </p>
      <Divider />
      <Skeleton className="h-4 w-2/3" />
      <Skeleton className="h-4 w-1/2" />
      <Spinner />
    </div>
  ),
};
