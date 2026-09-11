/**
 * The Account 360 panel port (FR-03.3).
 *
 * "Account page shows contacts, opportunities, activity timeline, emails,
 * quotes, subscriptions, documents" — which is to say the 360 view is mostly
 * made of other modules' data, and `account` may read none of their tables
 * (ADR-03).
 *
 * So the modules that own that data register a provider here and the account
 * module composes what it is given. The dependency points one way — `pipeline`
 * knows about `account`, because an opportunity has an account_id; `account`
 * knows only this interface — which is what stops the two modules importing
 * each other in a cycle.
 *
 * It also makes Day 4 additive: `activity` registers a `timeline` panel and the
 * 360 view gains a tab without the account module changing at all.
 *
 * The contract lives in `dto/` rather than `internal/` so the composition root
 * can name the token; the boundary rules let bootstrap import a module's
 * contracts, never its internals.
 */
export interface AccountPanel {
  /** The tab this fills: `opportunities`, `timeline`, `quotes`, `documents`. */
  readonly key: string;
  readonly items: readonly unknown[];
  /** Optional headline figures the tab shows above its list. */
  readonly summary?: Readonly<Record<string, unknown>>;
}

export interface AccountPanelProvider {
  readonly key: string;

  /** One account's slice of this panel. */
  panelFor(accountId: string): Promise<AccountPanel>;

  /**
   * Open pipeline value per account, for the hierarchy roll-up (FR-03.1).
   *
   * Optional because only the pipeline provider can answer it; a timeline or
   * document provider has no value to roll up.
   */
  openValueFor?(
    accountIds: readonly string[],
  ): Promise<Readonly<Record<string, number>>>;
}

/**
 * DI token for the provider array.
 *
 * Bound in the composition root to whatever modules are present, so a build
 * without `pipeline` still renders a 360 view — with one fewer tab.
 */
export const ACCOUNT_PANELS = Symbol.for('medro.account.panels');
