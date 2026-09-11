/**
 * The rules a stage move has to satisfy (FR-04.1, FR-04.2, FR-04.5).
 *
 * Pure functions over a stage definition and a deal, deliberately: they are the
 * part of FR-04 with the most acceptance criteria, and a unit test that needs
 * no database is the difference between checking all of them and checking the
 * two that were easy to set up.
 */
export interface StageDefinition {
  readonly id: string;
  readonly key: string;
  readonly name: string;
  readonly probability: number;
  readonly kind: 'open' | 'won' | 'lost';
  readonly requiredFields: readonly string[];
  readonly checklist: readonly string[];
  readonly stagnationDays: number | null;
}

export interface DealState {
  readonly amount: number;
  readonly expectedClose: string | null;
  readonly lossReasonId: string | null;
  readonly competitorId: string | null;
  readonly competitor: string | null;
  readonly poNumber: string | null;
  readonly signedDocumentId: string | null;
  readonly customFields: Readonly<Record<string, unknown>>;
}

export interface MissingItem {
  readonly kind: 'field' | 'checklist' | 'evidence';
  readonly key: string;
  readonly detail: string;
}

/** Public field name → how to read it off the deal. */
const FIELD_READERS: Readonly<Record<string, (deal: DealState) => unknown>> = {
  amount: (deal) => (deal.amount > 0 ? deal.amount : null),
  expected_close: (deal) => deal.expectedClose,
  loss_reason_id: (deal) => deal.lossReasonId,
  competitor: (deal) => deal.competitorId ?? deal.competitor,
  po_number: (deal) => deal.poNumber,
};

/**
 * What is stopping this deal from entering `target`.
 *
 * Returns everything that is missing rather than the first problem: FR-04.1
 * asks for "the list of missing items", and a UI that reveals one blocker at a
 * time makes a stage move a guessing game.
 *
 * The required fields belong to the stage being ENTERED, not the one being
 * left. That is what the seeded configuration means — "Proposal Sent requires
 * amount and expected_close" is a statement about what a proposal needs, and
 * checking the departing stage would let a deal reach Proposal Sent with no
 * amount and then be stuck there.
 */
export function missingForStage(
  target: StageDefinition,
  deal: DealState,
  checklistConfirmed: readonly string[],
): MissingItem[] {
  const missing: MissingItem[] = [];

  for (const field of target.requiredFields) {
    const reader = FIELD_READERS[field];
    const value = reader
      ? reader(deal)
      : // An unrecognised required field is looked up as a custom field before
        // being treated as unsatisfiable — FR-12.4 lets an admin add one and
        // name it in a stage's exit criteria.
        deal.customFields[field];

    if (value === null || value === undefined || value === '') {
      missing.push({
        kind: 'field',
        key: field,
        detail: `${humanise(field)} is required before a deal enters ${target.name}.`,
      });
    }
  }

  const confirmed = new Set(checklistConfirmed);
  for (const item of target.checklist) {
    if (!confirmed.has(item)) {
      missing.push({
        kind: 'checklist',
        key: item,
        detail: item,
      });
    }
  }

  missing.push(...missingCloseEvidence(target, deal));

  return missing;
}

/**
 * FR-04.5's close gating, as its own function because it is also a database
 * constraint (`chk_opp_won_evidence`, `chk_opp_lost_competitor`).
 *
 * Checked here so the caller gets a field-level list; checked there so a path
 * that skipped this one still cannot write the row.
 */
export function missingCloseEvidence(
  target: StageDefinition,
  deal: DealState,
): MissingItem[] {
  const missing: MissingItem[] = [];

  if (target.kind === 'lost') {
    if (!deal.lossReasonId) {
      missing.push({
        kind: 'evidence',
        key: 'lossReasonId',
        detail: 'Closed Lost requires a loss reason.',
      });
    }
    if (!deal.competitorId && !deal.competitor) {
      missing.push({
        kind: 'evidence',
        key: 'competitorId',
        detail: 'Closed Lost requires the competitor, or "none" written in.',
      });
    }
  }

  if (target.kind === 'won' && !deal.signedDocumentId && !deal.poNumber) {
    missing.push({
      kind: 'evidence',
      key: 'signedDocumentId',
      detail: 'Closed Won requires a signed document or a PO number.',
    });
  }

  return missing;
}

/**
 * The forecast category a stage implies (FR-04.6).
 *
 * Derived from probability rather than configured per stage: the FRD's stage
 * table gives probabilities and not categories, and two sources for the same
 * judgement would eventually disagree. An owner can override the result — that
 * is what `forecast_overridden` records — and the override survives later stage
 * moves.
 */
export function forecastCategoryFor(
  stage: StageDefinition,
): 'pipeline' | 'best_case' | 'commit' | 'omitted' {
  if (stage.kind === 'lost') return 'omitted';
  if (stage.kind === 'won') return 'commit';
  if (stage.probability >= 80) return 'commit';
  if (stage.probability >= 45) return 'best_case';
  return 'pipeline';
}

/**
 * Whether a deal has gone stale in its current stage (FR-04.4).
 *
 * Measured from the last activity, falling back to when it entered the stage: a
 * deal nobody has touched since it arrived is exactly the case the flag is for,
 * and treating a null last-activity as "fresh" would hide the worst offenders.
 */
export function isStale(
  stage: StageDefinition,
  lastActivityAt: Date | null,
  stageEnteredAt: Date,
  now: Date,
): boolean {
  if (stage.stagnationDays === null) return false;
  const since = lastActivityAt ?? stageEnteredAt;
  const days = (now.getTime() - since.getTime()) / 86_400_000;
  return days > stage.stagnationDays;
}

function humanise(field: string): string {
  return field
    .split('_')
    .map((part, index) =>
      index === 0 ? part.charAt(0).toUpperCase() + part.slice(1) : part,
    )
    .join(' ');
}
