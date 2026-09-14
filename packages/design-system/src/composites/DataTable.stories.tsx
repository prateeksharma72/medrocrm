import type { Meta, StoryObj } from '@storybook/react';
import { Download, UserCheck } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Avatar, StatusPill } from '../primitives/Badge.js';
import { Button } from '../primitives/Button.js';
import { Input } from '../primitives/Input.js';
import { DataTable, type ColumnDef } from './DataTable.js';
import { FilterBar, type FilterField } from './FilterBar.js';

const meta: Meta = { title: 'Composites/DataTable' };
export default meta;
type Story = StoryObj;

interface Row {
  id: string;
  company: string;
  status: 'new' | 'contacted' | 'working' | 'qualified';
  score: number;
  owner: string;
  source: string;
}

const STATUSES = ['new', 'contacted', 'working', 'qualified'] as const;
const OWNERS = ['Priya Nair', 'Omar Haddad', 'Shami Sharma'];

function makeRows(count: number): Row[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `lead-${i}`,
    company: `Demo Company ${i + 1}`,
    status: STATUSES[i % STATUSES.length] ?? 'new',
    score: (i * 37) % 100,
    owner: OWNERS[i % OWNERS.length] ?? 'Unassigned',
    source: i % 2 ? 'Website' : 'Apollo UAE',
  }));
}

const fields: FilterField[] = [
  { key: 'status', label: 'Status', type: 'enum', options: STATUSES.map((s) => ({ value: s, label: s })) },
  { key: 'score', label: 'Score', type: 'number' },
  { key: 'company', label: 'Company', type: 'text' },
];

export const LeadsTable: Story = {
  render: function Render() {
    const [data, setData] = useState(() => makeRows(500));
    const [filter, setFilter] = useState('status:in:new|working,score:gte:60');
    const columns = useMemo<ColumnDef<Row, unknown>[]>(
      () => [
        {
          id: 'company',
          header: 'Company',
          accessorKey: 'company',
          size: 240,
          meta: {
            editor: ({ value, commit, cancel }) => (
              <Input
                aria-label="Company"
                defaultValue={String(value)}
                className="h-7"
                onKeyDown={(event) => {
                  if (event.key === 'Enter') commit((event.target as HTMLInputElement).value);
                  if (event.key === 'Escape') cancel();
                }}
                onBlur={(event) => commit(event.target.value)}
              />
            ),
          },
        },
        { id: 'status', header: 'Status', accessorKey: 'status', size: 130, cell: ({ getValue }) => <StatusPill kind="lead" value={getValue() as Row['status']} /> },
        {
          id: 'score',
          header: 'Score',
          accessorKey: 'score',
          size: 120,
          meta: { numeric: true },
          cell: ({ getValue }) => (
            <span className="flex items-center gap-2">
              <span className="h-1 w-12 overflow-hidden rounded-full bg-inset">
                <span className="block h-full bg-brand-500" style={{ width: `${getValue() as number}%` }} />
              </span>
              {getValue() as number}
            </span>
          ),
        },
        { id: 'source', header: 'Source', accessorKey: 'source', size: 140 },
        {
          id: 'owner',
          header: 'Owner',
          accessorKey: 'owner',
          size: 180,
          cell: ({ getValue }) => (
            <span className="flex items-center gap-2">
              <Avatar name={getValue() as string} size="xs" />
              {getValue() as string}
            </span>
          ),
        },
      ],
      [],
    );
    return (
      <div className="flex h-[36rem] flex-col gap-3">
        <FilterBar fields={fields} value={filter} onChange={setFilter} />
        <code className="font-mono text-xs text-fg-muted">?filter={filter}</code>
        <div className="flex min-h-0 flex-1 flex-col rounded-lg border border-line bg-surface">
          <DataTable
            ariaLabel="Leads"
            data={data}
            columns={columns}
            getRowId={(row) => row.id}
            selectable
            onCellEdit={async (row, columnId, value) => {
              setData((rows) => rows.map((r) => (r.id === row.id ? { ...r, [columnId]: value } : r)));
            }}
            bulkActions={() => (
              <>
                <Button size="sm" variant="ghost" leadingIcon={UserCheck}>
                  Assign
                </Button>
                <Button size="sm" variant="ghost" leadingIcon={Download}>
                  Export
                </Button>
              </>
            )}
          />
        </div>
      </div>
    );
  },
};

export const Loading: Story = {
  render: () => (
    <div className="flex h-96 flex-col rounded-lg border border-line bg-surface">
      <DataTable ariaLabel="Leads" data={[]} columns={[{ id: 'company', header: 'Company' }, { id: 'owner', header: 'Owner' }]} getRowId={() => ''} loading />
    </div>
  ),
};
