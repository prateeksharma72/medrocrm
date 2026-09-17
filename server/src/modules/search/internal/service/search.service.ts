import { Injectable } from '@nestjs/common';
import { TenantDb } from '../../../../shared-kernel/db/tenant-db.js';
import { ForbiddenError } from '../../../../shared-kernel/errors/problem.js';
import type { SecurityPrincipal } from '../../../../shared-kernel/security/principal.js';
import { AccessService } from '../../../identity/index.js';

/**
 * Global search (FR-12.1): leads, contacts, accounts, opportunities and notes,
 * grouped, with typeahead.
 *
 * Postgres FTS plus trigram (ADR-09). Each group is one query that ANDs in the
 * reader's record ACL, so a result the reader cannot open is never returned —
 * not returned and then hidden. A group the reader has no read permission for
 * is omitted, not an error: a search box is not the place to explain RBAC.
 *
 * Notes have no owner of their own. A note is visible exactly when the record
 * it hangs off is, so its predicate is the parent's.
 */
export const SEARCH_TYPES = ['lead', 'contact', 'account', 'opportunity', 'note'] as const;
export type SearchType = (typeof SEARCH_TYPES)[number];

export interface SearchHit {
  readonly id: string;
  readonly type: SearchType;
  readonly title: string;
  readonly subtitle: string | null;
  readonly relatedType?: string;
  readonly relatedId?: string;
}

export type SearchResult = Partial<Record<SearchType, SearchHit[]>>;

interface Scope {
  readonly ownerOnly: string | null;
  readonly team: string | null;
  readonly self: string;
}

/** The record types a note can hang off, each searched under its own read permission. */
type ParentType = Exclude<SearchType, 'note'>;

/**
 * Turns free text into a prefix tsquery: `acme ind` → `acme:* & ind:*`.
 *
 * Tokens are reduced to letters and digits, so nothing the user types can reach
 * tsquery's own syntax (`!`, `|`, `<->`, parentheses) and make it throw.
 */
export function toPrefixQuery(q: string): string | null {
  const tokens = q
    .normalize('NFKC')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((token) => token.length > 0)
    .slice(0, 6)
    .map((token) => token.slice(0, 40));
  return tokens.length > 0 ? tokens.map((token) => `${token}:*`).join(' & ') : null;
}

@Injectable()
export class SearchService {
  constructor(
    private readonly db: TenantDb,
    private readonly access: AccessService,
  ) {}

  async search(
    principal: SecurityPrincipal,
    q: string,
    options: { types?: readonly SearchType[] | undefined; limit?: number | undefined } = {},
  ): Promise<SearchResult> {
    const tsquery = toPrefixQuery(q);
    if (!tsquery) return {};

    const text = q.trim().slice(0, 200);
    const email = /^[^\s@]+@[^\s@]+$/.test(text) ? text.toLowerCase() : null;
    const limit = Math.min(Math.max(options.limit ?? 5, 1), 20);
    const types = new Set(options.types ?? SEARCH_TYPES);

    const scopes = {
      lead: this.scopeFor(principal, 'lead.read'),
      contact: this.scopeFor(principal, 'contact.read'),
      account: this.scopeFor(principal, 'account.read'),
      opportunity: this.scopeFor(principal, 'deal.read'),
    };
    const canReadNotes = this.scopeFor(principal, 'activity.read') !== null;

    /**
     * How many candidate ids to ask a search_*_ids function for. It ranks the
     * whole tenant, and the record ACL is applied afterwards as crm_app — so a
     * reader who sees everything needs exactly `limit`, and anyone narrower
     * needs a window wide enough that their own rows are still in it.
     */
    const windowFor = (type: SearchType): number => {
      const scope = type === 'note' ? null : scopes[type];
      return scope && !scope.ownerOnly && !scope.team ? limit : CANDIDATE_WINDOW;
    };

    return this.db.read('search.global', async ({ client }) => {
      const result: SearchResult = {};
      const run = async (type: SearchType, sql: string, params: unknown[]) => {
        const rows = await client.query<SearchHit>(sql, params);
        result[type] = rows.rows.map((row) => ({ ...row, type }));
      };

      /**
       * Exact first, fuzzy only to fill the gap.
       *
       * The token match (and an email match) is answered by the GIN index in a
       * few milliseconds. The trigram fallback is what catches a typo, and it is
       * expensive: a short query shares trigrams with thousands of names, each
       * rechecked on the heap — 80–95 ms per group at 50k leads, measured. OR-ing
       * the two paid that on every keystroke; running it only when the exact
       * pass came back short pays it only when someone actually misspelt.
       */
      const twoPhase = async (
        type: SearchType,
        exact: (p: unknown[]) => string,
        fuzzy: (p: unknown[]) => string,
      ) => {
        const exactParams: unknown[] = [tsquery, email, limit, windowFor(type)];
        const found = (await client.query<SearchHit>(exact(exactParams), exactParams)).rows;
        let hits = found;
        if (found.length < limit) {
          const fuzzyParams: unknown[] = [text, found.map((hit) => hit.id), limit - found.length];
          const extra = (await client.query<SearchHit>(fuzzy(fuzzyParams), fuzzyParams)).rows;
          hits = [...found, ...extra];
        }
        result[type] = hits.map((row) => ({ ...row, type }));
      };

      const LEAD_NAME = `(coalesce(l.first_name, '') || ' ' || coalesce(l.last_name, ''))`;
      const CONTACT_NAME = `(coalesce(c.first_name, '') || ' ' || coalesce(c.last_name, ''))`;

      if (types.has('lead') && scopes.lead) {
        const scope = scopes.lead;
        const select = `SELECT l.id,
                  coalesce(nullif(trim(concat_ws(' ', l.first_name, l.last_name)), ''), l.company, '') AS title,
                  l.company AS subtitle
             FROM lead l
            WHERE l.tenant_id = current_setting('app.tenant_id')::uuid
              AND l.deleted_at IS NULL AND l.merged_into_id IS NULL`;
        await twoPhase(
          'lead',
          (p) => `WITH hits AS MATERIALIZED (SELECT h.id, h.rank FROM search_lead_ids($1, $4) h)
            ${select.replace('FROM lead l', 'FROM lead l LEFT JOIN hits ON hits.id = l.id')}
              AND (l.id = ANY(ARRAY(SELECT id FROM hits))
                   OR ($2::citext IS NOT NULL AND l.id IN (
                         SELECT e.lead_id FROM lead_email e
                          WHERE e.tenant_id = current_setting('app.tenant_id')::uuid
                            AND e.email = $2::citext)))
              AND ${acl(p, scope, 'l.owner_id', 'l.owner_team_id')}
            ORDER BY coalesce(hits.rank, 0) DESC, l.created_at DESC
            LIMIT $3`,
          (p) => `${select}
              AND (l.company % $1 OR ${LEAD_NAME} % $1)
              AND NOT (l.id = ANY($2::uuid[]))
              AND ${acl(p, scope, 'l.owner_id', 'l.owner_team_id')}
            ORDER BY greatest(similarity(coalesce(l.company, ''), $1), similarity(${LEAD_NAME}, $1)) DESC
            LIMIT $3`,
        );
      }

      if (types.has('contact') && scopes.contact) {
        const scope = scopes.contact;
        const select = `SELECT c.id, trim(concat_ws(' ', c.first_name, c.last_name)) AS title,
                  concat_ws(' · ', c.title, a.name) AS subtitle
             FROM contact c
             JOIN account a ON a.id = c.account_id
            WHERE c.tenant_id = current_setting('app.tenant_id')::uuid
              AND c.deleted_at IS NULL`;
        await twoPhase(
          'contact',
          (p) => `WITH hits AS MATERIALIZED (SELECT h.id, h.rank FROM search_contact_ids($1, $4) h)
            ${select.replace('FROM contact c', 'FROM contact c LEFT JOIN hits ON hits.id = c.id')}
              AND (c.id = ANY(ARRAY(SELECT id FROM hits))
                   OR ($2::citext IS NOT NULL AND c.id IN (
                         SELECT e.contact_id FROM contact_email e
                          WHERE e.tenant_id = current_setting('app.tenant_id')::uuid
                            AND e.email = $2::citext)))
              AND ${acl(p, scope, 'c.owner_id', 'c.owner_team_id')}
            ORDER BY coalesce(hits.rank, 0) DESC, c.created_at DESC
            LIMIT $3`,
          (p) => `${select}
              AND ${CONTACT_NAME} % $1
              AND NOT (c.id = ANY($2::uuid[]))
              AND ${acl(p, scope, 'c.owner_id', 'c.owner_team_id')}
            ORDER BY similarity(${CONTACT_NAME}, $1) DESC
            LIMIT $3`,
        );
      }

      if (types.has('account') && scopes.account) {
        const scope = scopes.account;
        const select = `SELECT a.id, a.name AS title, concat_ws(' · ', a.industry, a.hq_country) AS subtitle
             FROM account a
            WHERE a.tenant_id = current_setting('app.tenant_id')::uuid
              AND a.deleted_at IS NULL`;
        await twoPhase(
          'account',
          // $2 (the email) is unused here; accounts have domains, not addresses.
          (p) => `WITH hits AS MATERIALIZED (SELECT h.id, h.rank FROM search_account_ids($1, $4) h)
            ${select.replace('FROM account a', 'FROM account a JOIN hits ON hits.id = a.id')}
              AND ($2::text IS NULL OR true)
              AND ${accountAcl(p, scope, 'a')}
            ORDER BY hits.rank DESC, a.created_at DESC
            LIMIT $3`,
          (p) => `${select}
              AND a.name % $1
              AND NOT (a.id = ANY($2::uuid[]))
              AND ${accountAcl(p, scope, 'a')}
            ORDER BY similarity(a.name, $1) DESC
            LIMIT $3`,
        );
      }

      if (types.has('opportunity') && scopes.opportunity) {
        const scope = scopes.opportunity;
        const select = `SELECT o.id, o.name AS title, concat_ws(' · ', a.name, s.name) AS subtitle
             FROM opportunity o
             JOIN account a ON a.id = o.account_id
             JOIN stage s ON s.id = o.stage_id
            WHERE o.tenant_id = current_setting('app.tenant_id')::uuid
              AND o.deleted_at IS NULL`;
        await twoPhase(
          'opportunity',
          (p) => `WITH hits AS MATERIALIZED (SELECT h.id, h.rank FROM search_opportunity_ids($1, $4) h)
            ${select.replace('FROM opportunity o', 'FROM opportunity o JOIN hits ON hits.id = o.id')}
              AND ($2::text IS NULL OR true)
              AND ${acl(p, scope, 'o.owner_id', 'o.owner_team_id')}
            ORDER BY hits.rank DESC, o.created_at DESC
            LIMIT $3`,
          (p) => `${select}
              AND o.name % $1
              AND NOT (o.id = ANY($2::uuid[]))
              AND ${acl(p, scope, 'o.owner_id', 'o.owner_team_id')}
            ORDER BY similarity(o.name, $1) DESC
            LIMIT $3`,
        );
      }

      if (types.has('note') && canReadNotes) {
        const p: unknown[] = [tsquery, limit, windowFor('note')];
        const parent = (type: ParentType, table: string, owner: string, team: string) => {
          const scope = scopes[type];
          if (!scope) return 'false';
          const visible =
            type === 'account' ? accountAcl(p, scope, 'x') : acl(p, scope, `x.${owner}`, `x.${team}`);
          return `(n.related_type = '${type}' AND EXISTS (
                     SELECT 1 FROM ${table} x
                      WHERE x.id = n.related_id AND x.deleted_at IS NULL AND ${visible}))`;
        };

        await run(
          'note',
          `WITH hits AS MATERIALIZED (SELECT h.id, h.rank FROM search_note_ids($1, $3) h)
           SELECT n.id,
                  left(trim(regexp_replace(regexp_replace(n.body_html, '<[^>]+>', ' ', 'g'), '\\s+', ' ', 'g')), 120) AS title,
                  NULL AS subtitle,
                  n.related_type::text AS "relatedType", n.related_id AS "relatedId"
             FROM note n
             JOIN hits ON hits.id = n.id
            WHERE n.tenant_id = current_setting('app.tenant_id')::uuid
              AND n.deleted_at IS NULL
              AND (${parent('lead', 'lead', 'owner_id', 'owner_team_id')}
                   OR ${parent('contact', 'contact', 'owner_id', 'owner_team_id')}
                   OR ${parent('account', 'account', 'owner_id', 'owner_team_id')}
                   OR ${parent('opportunity', 'opportunity', 'owner_id', 'owner_team_id')})
            ORDER BY hits.rank DESC, n.created_at DESC
            LIMIT $2`,
          p,
        );
      }

      return result;
    });
  }

  private scopeFor(principal: SecurityPrincipal, permission: string): Scope | null {
    try {
      const scope = this.access.requirePermission(principal, permission);
      if (scope === 'all') return { ownerOnly: null, team: null, self: principal.userId };
      if (scope === 'team' && principal.teamId) {
        return { ownerOnly: null, team: principal.teamId, self: principal.userId };
      }
      return { ownerOnly: principal.userId, team: null, self: principal.userId };
    } catch (error) {
      if (error instanceof ForbiddenError) return null;
      throw error;
    }
  }
}

/** Candidates fetched for a reader whose ACL is narrower than the tenant. */
const CANDIDATE_WINDOW = 1000;

function bind(params: unknown[], value: unknown): string {
  params.push(value);
  return `$${params.length}::uuid`;
}

function acl(params: unknown[], scope: Scope, owner: string, team: string): string {
  if (scope.ownerOnly) return `${owner} = ${bind(params, scope.ownerOnly)}`;
  if (scope.team) {
    return `(${owner} = ${bind(params, scope.self)} OR ${team} = ${bind(params, scope.team)})`;
  }
  return 'true';
}

/** FR-03.4: an account shared with the reader or their team is visible too. */
function accountAcl(params: unknown[], scope: Scope, alias: string): string {
  const base = acl(params, scope, `${alias}.owner_id`, `${alias}.owner_team_id`);
  if (base === 'true') return base;
  return `(${base} OR EXISTS (
            SELECT 1 FROM account_share sh
             WHERE sh.account_id = ${alias}.id
               AND (sh.user_id = ${bind(params, scope.self)}
                    ${scope.team ? `OR sh.team_id = ${bind(params, scope.team)}` : ''})))`;
}
