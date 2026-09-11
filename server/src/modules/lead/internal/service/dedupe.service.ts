import { Injectable } from '@nestjs/common';
import { TenantDb } from '../../../../shared-kernel/db/tenant-db.js';
import { fullNameOf } from '../domain/normalise.js';

/**
 * Duplicate detection (FR-02.4).
 *
 * "Duplicate detection at creation and import using email (exact), phone
 * (normalised E.164), company domain, and fuzzy name+company match; present
 * merge or link options."
 *
 * Four strategies, deliberately ordered by confidence, because the caller shows
 * the strongest match first and a user who sees a weak match at the top stops
 * trusting the feature:
 *
 *   exact email   — the same person, near certainly.
 *   exact phone   — the same person, unless a switchboard number was entered.
 *   company domain— the same *company*, not the same person. A "link", not a
 *                   "merge", which is why it scores lower.
 *   fuzzy name+company — the same person entered twice with a typo.
 *
 * The whole thing is one query. Four round trips on every lead create would be
 * four times the latency on the path FR-02.2 gives 60 seconds end to end, and
 * the union lets PostgreSQL use a different index per branch.
 */

export type DuplicateReason =
  | 'email'
  | 'phone'
  | 'company_domain'
  | 'fuzzy_name_company';

export interface DuplicateCandidate {
  readonly leadId: string;
  readonly firstName: string | null;
  readonly lastName: string | null;
  readonly company: string | null;
  readonly status: string;
  readonly ownerId: string | null;
  readonly createdAt: Date;
  readonly reason: DuplicateReason;
  /** 1.0 for an exact key; the trigram similarity for a fuzzy match. */
  readonly confidence: number;
}

export interface DedupeProbe {
  readonly emails: readonly string[];
  readonly phones: readonly string[];
  readonly companyDomain: string | null;
  readonly firstName: string | null;
  readonly lastName: string | null;
  readonly company: string | null;
  /** Excluded from the results — used when re-checking an existing lead. */
  readonly excludeLeadId?: string | null;
}

/** FR-02.4's threshold for "fuzzy name+company match". */
export const FUZZY_THRESHOLD = 0.6;

@Injectable()
export class DedupeService {
  constructor(private readonly db: TenantDb) {}

  /**
   * Candidate duplicates, strongest first.
   *
   * Returns an empty array when there is nothing to match on — a lead with
   * only a LinkedIn URL is not compared against everything in the database.
   */
  async findCandidates(probe: DedupeProbe): Promise<DuplicateCandidate[]> {
    const emails = probe.emails.filter(Boolean);
    const phones = probe.phones.filter(Boolean);
    const name = fullNameOf(probe.firstName, probe.lastName);
    const company = probe.company?.trim() ?? '';

    const hasFuzzyInput = name !== '' && company !== '';

    if (
      emails.length === 0 &&
      phones.length === 0 &&
      !probe.companyDomain &&
      !hasFuzzyInput
    ) {
      return [];
    }

    const result = await this.db.read('lead.dedupe', async ({ client }) =>
      client.query<{
        id: string;
        first_name: string | null;
        last_name: string | null;
        company: string | null;
        status: string;
        owner_id: string | null;
        created_at: Date;
        reason: DuplicateReason;
        confidence: string;
      }>(
        `
        WITH probe AS (
          SELECT
            $1::citext[] AS emails,
            $2::text[]   AS phones,
            $3::text     AS domain,
            $4::text     AS name,
            $5::text     AS company,
            $6::uuid     AS exclude_id
        ),
        matches AS (
          -- Exact email. The strongest signal there is.
          SELECT le.lead_id AS id, 'email'::text AS reason, 1.0::float AS confidence
            FROM lead_email le, probe p
           WHERE cardinality(p.emails) > 0
             AND le.email = ANY(p.emails)

          UNION ALL

          -- Exact phone, already normalised to E.164 by the caller.
          SELECT lp.lead_id, 'phone', 1.0
            FROM lead_phone lp, probe p
           WHERE cardinality(p.phones) > 0
             AND lp.e164 = ANY(p.phones)

          UNION ALL

          -- Same company. A weaker claim than the two above: it says these
          -- leads work together, not that they are the same person.
          SELECT l.id, 'company_domain', 0.7
            FROM lead l, probe p
           WHERE p.domain IS NOT NULL
             AND l.company_domain = p.domain
             AND l.deleted_at IS NULL

          UNION ALL

          -- Fuzzy name AND company, both over the threshold. Requiring both
          -- is what stops every "John" at different companies matching, and
          -- every employee of one company matching each other.
          SELECT l.id, 'fuzzy_name_company',
                 LEAST(
                   similarity(coalesce(l.first_name,'') || ' ' || coalesce(l.last_name,''), p.name),
                   similarity(coalesce(l.company,''), p.company)
                 )::float
            FROM lead l, probe p
           WHERE p.name <> '' AND p.company <> ''
             AND l.deleted_at IS NULL
             AND similarity(coalesce(l.first_name,'') || ' ' || coalesce(l.last_name,''), p.name) >= $7
             AND similarity(coalesce(l.company,''), p.company) >= $7
        ),
        ranked AS (
          -- One row per lead, keeping its strongest reason. A lead matching on
          -- both email and domain should appear once, as an email match.
          SELECT DISTINCT ON (m.id)
                 m.id, m.reason, m.confidence
            FROM matches m, probe p
           WHERE p.exclude_id IS NULL OR m.id <> p.exclude_id
           ORDER BY m.id, m.confidence DESC
        )
        SELECT l.id, l.first_name, l.last_name, l.company, l.status,
               l.owner_id, l.created_at, r.reason, r.confidence::text
          FROM ranked r
          JOIN lead l ON l.id = r.id
         WHERE l.deleted_at IS NULL
           -- A lead that already lost a merge is not a candidate; its survivor
           -- will have matched instead.
           AND l.merged_into_id IS NULL
         ORDER BY r.confidence DESC, l.created_at ASC
         LIMIT 25
        `,
        [
          emails,
          phones,
          probe.companyDomain,
          name,
          company,
          probe.excludeLeadId ?? null,
          FUZZY_THRESHOLD,
        ],
      ),
    );

    return result.rows.map((row) => ({
      leadId: row.id,
      firstName: row.first_name,
      lastName: row.last_name,
      company: row.company,
      status: row.status,
      ownerId: row.owner_id,
      createdAt: row.created_at,
      reason: row.reason,
      confidence: Number(row.confidence),
    }));
  }

  /**
   * True when a candidate is strong enough to block a non-manager's create.
   *
   * Only the exact keys block. A company-domain match is expected and normal —
   * five leads from one company is a good week, not a mistake — so blocking on
   * it would train users to click through the warning, which is worse than not
   * warning at all.
   */
  static isBlocking(candidate: DuplicateCandidate): boolean {
    return candidate.reason === 'email' || candidate.reason === 'phone';
  }
}
