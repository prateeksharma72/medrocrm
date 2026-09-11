import { describe, expect, it } from 'vitest';
import {
  forecastCategoryFor,
  isStale,
  missingCloseEvidence,
  missingForStage,
  type DealState,
  type StageDefinition,
} from './stage-rules.js';

/**
 * FR-04.1, FR-04.4, FR-04.5, FR-04.6 — the stage rules, without a database.
 *
 * These are the parts of FR-04 with the most acceptance criteria and the least
 * I/O, so they are unit tests: setting up a deal state costs one object literal
 * rather than three inserts, which is the difference between covering every
 * criterion and covering the two that were convenient.
 */
const stage = (overrides: Partial<StageDefinition> = {}): StageDefinition => ({
  id: 'stage-1',
  key: 'proposal_sent',
  name: 'Proposal Sent',
  probability: 45,
  kind: 'open',
  requiredFields: [],
  checklist: [],
  stagnationDays: 14,
  ...overrides,
});

const deal = (overrides: Partial<DealState> = {}): DealState => ({
  amount: 500_000,
  expectedClose: '2026-12-31',
  lossReasonId: null,
  competitorId: null,
  competitor: null,
  poNumber: null,
  signedDocumentId: null,
  customFields: {},
  ...overrides,
});

describe('stage rules', () => {
  // --- FR-04.1 required fields and checklists ------------------------------

  it('FR-04.1: a satisfied stage has nothing missing', () => {
    const missing = missingForStage(
      stage({ requiredFields: ['amount', 'expected_close'] }),
      deal(),
      [],
    );
    expect(missing).toEqual([]);
  });

  it('FR-04.1: a missing required field is reported with its name', () => {
    const missing = missingForStage(
      stage({ requiredFields: ['amount'] }),
      deal({ amount: 0 }),
      [],
    );

    expect(missing).toHaveLength(1);
    expect(missing[0]).toMatchObject({ kind: 'field', key: 'amount' });
    expect(missing[0]?.detail).toMatch(/Proposal Sent/);
  });

  it('FR-04.1: every missing item is returned, not just the first', () => {
    const missing = missingForStage(
      stage({
        requiredFields: ['amount', 'expected_close'],
        checklist: ['Quote sent', 'Follow-up exists'],
      }),
      deal({ amount: 0, expectedClose: null }),
      [],
    );

    expect(missing).toHaveLength(4);
  });

  it('FR-04.1: an unconfirmed checklist item blocks the move', () => {
    const missing = missingForStage(
      stage({ checklist: ['Quote sent'] }),
      deal(),
      [],
    );
    expect(missing[0]).toMatchObject({ kind: 'checklist', key: 'Quote sent' });
  });

  it('FR-04.1: confirming the checklist clears it', () => {
    const missing = missingForStage(
      stage({ checklist: ['Quote sent'] }),
      deal(),
      ['Quote sent'],
    );
    expect(missing).toEqual([]);
  });

  it('FR-04.1: confirming a DIFFERENT item does not clear the real one', () => {
    const missing = missingForStage(
      stage({ checklist: ['Quote sent'] }),
      deal(),
      ['Something else'],
    );
    expect(missing).toHaveLength(1);
  });

  it('FR-12.4: a custom field may be named as a stage requirement', () => {
    const satisfied = missingForStage(
      stage({ requiredFields: ['tender_id'] }),
      deal({ customFields: { tender_id: 'GEM/2026/B/1234' } }),
      [],
    );
    expect(satisfied).toEqual([]);

    const unsatisfied = missingForStage(
      stage({ requiredFields: ['tender_id'] }),
      deal({ customFields: {} }),
      [],
    );
    expect(unsatisfied).toHaveLength(1);
  });

  // --- FR-04.5 close evidence ----------------------------------------------

  it('FR-04.5: Closed Won needs a signed document or a PO number', () => {
    const missing = missingCloseEvidence(stage({ kind: 'won' }), deal());
    expect(missing.map((item) => item.key)).toEqual(['signedDocumentId']);
  });

  it('FR-04.5: either piece of evidence is enough for Closed Won', () => {
    expect(
      missingCloseEvidence(stage({ kind: 'won' }), deal({ poNumber: 'PO-1' })),
    ).toEqual([]);
    expect(
      missingCloseEvidence(
        stage({ kind: 'won' }),
        deal({ signedDocumentId: 'doc-1' }),
      ),
    ).toEqual([]);
  });

  it('FR-04.5: Closed Lost needs a reason AND a competitor', () => {
    const missing = missingCloseEvidence(stage({ kind: 'lost' }), deal());
    expect(missing.map((item) => item.key)).toEqual([
      'lossReasonId',
      'competitorId',
    ]);
  });

  it('FR-04.5: a written-in competitor satisfies the competitor requirement', () => {
    const missing = missingCloseEvidence(
      stage({ kind: 'lost' }),
      deal({ lossReasonId: 'reason-1', competitor: 'None — no decision' }),
    );
    expect(missing).toEqual([]);
  });

  it('FR-04.5: an open stage needs no close evidence at all', () => {
    expect(missingCloseEvidence(stage({ kind: 'open' }), deal())).toEqual([]);
  });

  // --- FR-04.6 forecast category -------------------------------------------

  it('FR-04.6: a high-probability stage defaults to commit', () => {
    expect(forecastCategoryFor(stage({ probability: 85 }))).toBe('commit');
  });

  it('FR-04.6: a mid-probability stage defaults to best case', () => {
    expect(forecastCategoryFor(stage({ probability: 45 }))).toBe('best_case');
  });

  it('FR-04.6: an early stage defaults to pipeline', () => {
    expect(forecastCategoryFor(stage({ probability: 10 }))).toBe('pipeline');
  });

  it('FR-04.6: a lost stage is omitted, whatever its probability', () => {
    expect(forecastCategoryFor(stage({ kind: 'lost', probability: 90 }))).toBe(
      'omitted',
    );
  });

  it('FR-04.6: a won stage is commit', () => {
    expect(forecastCategoryFor(stage({ kind: 'won', probability: 100 }))).toBe(
      'commit',
    );
  });

  // --- FR-04.4 stagnation ---------------------------------------------------

  const now = new Date('2026-09-11T00:00:00Z');
  const daysAgo = (days: number): Date =>
    new Date(now.getTime() - days * 86_400_000);

  it('FR-04.4: a deal silent longer than the threshold is stale', () => {
    expect(isStale(stage(), daysAgo(20), daysAgo(30), now)).toBe(true);
  });

  it('FR-04.4: a recently touched deal is not', () => {
    expect(isStale(stage(), daysAgo(2), daysAgo(30), now)).toBe(false);
  });

  it('FR-04.4: a deal with no activity is measured from when it entered the stage', () => {
    expect(isStale(stage(), null, daysAgo(20), now)).toBe(true);
    expect(isStale(stage(), null, daysAgo(2), now)).toBe(false);
  });

  it('FR-04.4: a stage with no threshold never goes stale', () => {
    expect(isStale(stage({ stagnationDays: null }), null, daysAgo(400), now)).toBe(
      false,
    );
  });

  it('FR-04.4: the MedroWorks trial threshold is tighter than the services one', () => {
    const trial = stage({ stagnationDays: 7 });
    const services = stage({ stagnationDays: 14 });

    expect(isStale(trial, daysAgo(9), daysAgo(9), now)).toBe(true);
    expect(isStale(services, daysAgo(9), daysAgo(9), now)).toBe(false);
  });
});
