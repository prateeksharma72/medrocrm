import {
  IllegalTransitionError,
  ValidationError,
  type FieldError,
} from '../../../../shared-kernel/errors/problem.js';
import { LEAD_STATUSES, type LeadStatus } from '../../dto/lead-status.contract.js';

/**
 * The lead status machine (FR-02.6).
 *
 * "New → Contacted → Working → Qualified → Converted; plus Unqualified (with
 * reason) and Nurture (with revisit date). Illegal transitions (e.g. New →
 * Converted) are blocked."
 *
 * A table of allowed edges rather than a chain of `if`s, because the FRD's
 * requirement is about which moves are *refused*, and a table makes the refused
 * set readable and testable rather than implied by whatever the conditions
 * happen not to cover.
 */
// The vocabulary lives in dto/ (it is part of the module contract); the
// transition TABLE lives here, because which moves are legal is domain logic.
export { LEAD_STATUSES };
export type { LeadStatus };

/**
 * Allowed destinations from each status.
 *
 * Three shapes worth naming:
 *
 *   - **Forward one step at a time.** New cannot jump to Converted; that is the
 *     FRD's own example of an illegal move.
 *   - **Unqualified and Nurture are reachable from any live status** — a lead
 *     can turn out to be junk at any point — and both can come back to New,
 *     because a nurtured lead reopening is the whole point of nurture.
 *   - **Converted is terminal.** A converted lead has become a contact, an
 *     account and an opportunity; moving it back would leave those orphaned
 *     and the funnel double-counting.
 */
const TRANSITIONS: Readonly<Record<LeadStatus, readonly LeadStatus[]>> = {
  new: ['contacted', 'working', 'unqualified', 'nurture'],
  contacted: ['working', 'qualified', 'unqualified', 'nurture'],
  working: ['qualified', 'contacted', 'unqualified', 'nurture'],
  qualified: ['converted', 'working', 'unqualified', 'nurture'],
  // Terminal.
  converted: [],
  // Back into the funnel if it turns out to be real after all.
  unqualified: ['new', 'contacted', 'nurture'],
  // The scheduled reopen lands here (FR-02.6).
  nurture: ['new', 'contacted', 'working', 'unqualified'],
};

export interface StatusChangeInput {
  readonly from: LeadStatus;
  readonly to: LeadStatus;
  readonly unqualifiedReasonId?: string | null;
  readonly nurtureUntil?: string | null;
  /** BANT, checked only on the move to Qualified (FR-02.12). */
  readonly qualification?: {
    budget?: string | null;
    authority?: string | null;
    need?: string | null;
    timeline?: string | null;
  };
}

/**
 * Validates a transition, or throws.
 *
 * Every rule the FRD attaches to a status is checked here rather than in the
 * caller, so a bulk status change and a single edit cannot disagree about what
 * is legal — which they would if each re-implemented the checks.
 */
export function assertTransition(input: StatusChangeInput): void {
  const { from, to } = input;

  // A no-op move is allowed and does nothing. Refusing it would make an
  // idempotent retry of a status change fail, and the outbox guarantees
  // redelivery (ADR-03).
  if (from === to) return;

  const allowed = TRANSITIONS[from];
  if (!allowed.includes(to)) {
    throw new IllegalTransitionError('lead', from, to);
  }

  const errors: FieldError[] = [];

  // FR-02.6: "Unqualified requires a reason picklist."
  if (to === 'unqualified' && !input.unqualifiedReasonId) {
    errors.push({
      field: 'unqualifiedReasonId',
      code: 'reason_required',
      detail: 'Marking a lead Unqualified requires a reason.',
    });
  }

  // FR-02.6: "Nurture requires a date and auto-reopens as New on that date."
  if (to === 'nurture') {
    if (!input.nurtureUntil) {
      errors.push({
        field: 'nurtureUntil',
        code: 'revisit_date_required',
        detail: 'Moving a lead to Nurture requires a revisit date.',
      });
    } else if (!/^\d{4}-\d{2}-\d{2}$/.test(input.nurtureUntil)) {
      errors.push({
        field: 'nurtureUntil',
        code: 'invalid_date',
        detail: 'Expected a date as YYYY-MM-DD.',
      });
    }
  }

  // FR-02.12: "Moving lead to Qualified requires Budget, Authority, Need and
  // Timeline to be non-empty." Checked here rather than at the qualification
  // panel, because the panel is not the only way to reach Qualified — a bulk
  // status change is another.
  if (to === 'qualified') {
    const qualification = input.qualification ?? {};
    for (const field of ['budget', 'authority', 'need', 'timeline'] as const) {
      if (!qualification[field]?.trim()) {
        errors.push({
          field,
          code: 'bant_required',
          detail: `${capitalise(field)} must be completed before a lead can be Qualified.`,
        });
      }
    }
  }

  if (errors.length > 0) throw new ValidationError(errors);
}

/** The destinations a lead may move to, for the UI to render as options. */
export function allowedTransitionsFrom(status: LeadStatus): readonly LeadStatus[] {
  return TRANSITIONS[status];
}

/**
 * Statuses that still count as an open lead.
 *
 * Used by the assignment load cap (FR-02.7): a rep's "open leads" are the ones
 * still needing work, so a converted or unqualified lead does not count
 * against them forever.
 */
export const OPEN_LEAD_STATUSES: readonly LeadStatus[] = [
  'new',
  'contacted',
  'working',
  'qualified',
];

export function isOpen(status: LeadStatus): boolean {
  return OPEN_LEAD_STATUSES.includes(status);
}

function capitalise(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}
