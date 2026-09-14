import type { SecurityPrincipal } from '../../../../shared-kernel/security/principal.js';

/**
 * SQL building blocks shared by dashboards and reports.
 *
 * Every value is a bind parameter. Column names are passed in from code, never
 * from a request, which is why they can be interpolated.
 */
export class SqlParams {
  readonly values: unknown[] = [];

  add(value: unknown, cast?: string): string {
    this.values.push(value);
    return cast ? `$${this.values.length}::${cast}` : `$${this.values.length}`;
  }
}

/**
 * The record ACL for a report (TAD 2.5 check 2), resolved from `report.read`.
 *
 * A rep's report is their own numbers; a manager's is the team's or everyone's.
 * Aggregates are filtered on the same owner columns as the rows they summarise,
 * so a total can never include a record its reader could not open.
 */
export interface ReportScope {
  /** `own`: only this owner. */
  readonly ownerOnly: string | null;
  /** `team`: this team, or records the reader owns. */
  readonly team: string | null;
  readonly self: string;
}

export function reportScope(scope: string, principal: SecurityPrincipal): ReportScope {
  if (scope === 'all') return { ownerOnly: null, team: null, self: principal.userId };
  // A reader with team scope but no team still sees their own — never nothing,
  // and never everything.
  if (scope === 'team' && principal.teamId) {
    return { ownerOnly: null, team: principal.teamId, self: principal.userId };
  }
  return { ownerOnly: principal.userId, team: null, self: principal.userId };
}

export function aclSql(
  p: SqlParams,
  scope: ReportScope,
  ownerColumn: string,
  teamColumn: string | null,
): string {
  if (scope.ownerOnly) return `${ownerColumn} = ${p.add(scope.ownerOnly, 'uuid')}`;
  if (scope.team) {
    return teamColumn
      ? `(${ownerColumn} = ${p.add(scope.self, 'uuid')} OR ${teamColumn} = ${p.add(scope.team, 'uuid')})`
      : `${ownerColumn} = ${p.add(scope.self, 'uuid')}`;
  }
  return 'true';
}

export interface ReportFilters {
  readonly from: string;
  readonly to: string;
  readonly ownerId?: string | undefined;
  readonly pipelineId?: string | undefined;
  readonly territoryId?: string | undefined;
  readonly sourceId?: string | undefined;
  readonly businessLine?: string | undefined;
}

export interface FilterColumns {
  readonly owner?: string;
  readonly pipeline?: string;
  readonly territory?: string;
  readonly source?: string;
  readonly businessLine?: string;
}

/**
 * The request's filters as predicates. A filter the report has no column for is
 * ignored rather than rejected — a territory filter on the MRR report is a
 * dashboard-wide filter that does not apply there, not a malformed request.
 */
export function filterSql(p: SqlParams, f: ReportFilters, columns: FilterColumns): string {
  const parts: string[] = [];
  if (f.ownerId && columns.owner) parts.push(`${columns.owner} = ${p.add(f.ownerId, 'uuid')}`);
  if (f.pipelineId && columns.pipeline) {
    parts.push(`${columns.pipeline} = ${p.add(f.pipelineId, 'uuid')}`);
  }
  if (f.territoryId && columns.territory) {
    parts.push(`${columns.territory} = ${p.add(f.territoryId, 'uuid')}`);
  }
  if (f.sourceId && columns.source) parts.push(`${columns.source} = ${p.add(f.sourceId, 'uuid')}`);
  if (f.businessLine && columns.businessLine) {
    parts.push(`${columns.businessLine} = ${p.add(f.businessLine, 'business_line')}`);
  }
  return parts.length > 0 ? parts.join(' AND ') : 'true';
}

export function between(p: SqlParams, column: string, f: ReportFilters): string {
  return `${column} BETWEEN ${p.add(f.from, 'date')} AND ${p.add(f.to, 'date')}`;
}

/**
 * RFC 4180 CSV, with spreadsheet formula injection neutralised.
 *
 * A lead's company name is attacker-controlled — it arrives from a web form —
 * and `=HYPERLINK(...)` in a cell executes when someone opens the export in
 * Excel. A leading apostrophe makes it text.
 */
export function toCsv(columns: readonly string[], rows: ReadonlyArray<Record<string, unknown>>): string {
  const cell = (value: unknown): string => {
    if (value === null || value === undefined) return '';
    let text = value instanceof Date ? value.toISOString() : String(value);
    if (/^[=+\-@\t\r]/.test(text) && typeof value === 'string') text = `'${text}`;
    return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };

  return [
    columns.map(cell).join(','),
    ...rows.map((row) => columns.map((column) => cell(row[column])).join(',')),
  ].join('\r\n');
}
