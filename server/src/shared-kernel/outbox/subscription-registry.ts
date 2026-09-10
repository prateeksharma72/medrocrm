import type { DomainEventTypeName } from '@medro/shared';

/**
 * The fan-out routing table (ADR-03).
 *
 * RabbitMQ would have given us a fan-out exchange: producers publish once, the
 * broker copies the message to every bound queue. BullMQ has no exchange — a
 * job goes to exactly one queue — so the fan-out has to live somewhere, and the
 * choice is between doing it at publish time or at relay time.
 *
 * We do it at **relay time**, from this registry:
 *
 *   - The producer writes ONE outbox row and does not know or care who listens.
 *     A new subscriber is a registration here, not a change to the publisher —
 *     which is what keeps modules from learning about each other.
 *   - The relay reads a row, looks up the subscribed consumer groups, and
 *     enqueues one job per group onto `cg-<group>`.
 *
 * One queue per consumer group, not per event type, because a group needs its
 * events processed in a predictable order relative to each other and because
 * per-type queues would multiply into dozens of near-idle workers.
 *
 * A consumer group is usually a module (`cg-lead`, `cg-automation`), but not
 * always: notifications and audit are separate groups so a slow Slack call
 * cannot delay an audit write.
 */
export type ConsumerGroup = string & { readonly __brand: 'consumer-group' };

export function consumerGroup(name: string): ConsumerGroup {
  if (!/^[a-z][a-z0-9-]{1,30}$/.test(name)) {
    throw new Error(
      `Invalid consumer group "${name}": lowercase letters, digits and ` +
        'hyphens only (it becomes a Redis key).',
    );
  }
  return name as ConsumerGroup;
}

export interface Subscription {
  readonly group: ConsumerGroup;
  readonly eventTypes: readonly DomainEventTypeName[];
}

/**
 * Populated at boot by the composition root, from each module's declaration.
 * Frozen once the app starts: a registration racing the relay would mean
 * events silently skipping a subscriber.
 */
export class SubscriptionRegistry {
  private readonly routes = new Map<string, Set<ConsumerGroup>>();
  private readonly groups = new Set<ConsumerGroup>();
  private sealed = false;

  register(subscription: Subscription): this {
    if (this.sealed) {
      throw new Error(
        `Cannot register "${subscription.group}" after the registry is sealed. ` +
          'Subscriptions belong in the composition root, before boot.',
      );
    }
    this.groups.add(subscription.group);
    for (const type of subscription.eventTypes) {
      let subscribers = this.routes.get(type);
      if (!subscribers) {
        subscribers = new Set();
        this.routes.set(type, subscribers);
      }
      subscribers.add(subscription.group);
    }
    return this;
  }

  seal(): this {
    this.sealed = true;
    return this;
  }

  /**
   * The groups an event goes to. An event with no subscribers returns empty —
   * legitimate (nothing reacts to it yet), and the relay marks the row
   * published rather than leaving it to be retried forever.
   */
  subscribersOf(eventType: string): readonly ConsumerGroup[] {
    return [...(this.routes.get(eventType) ?? [])];
  }

  /** Every group, so the worker knows which queues to start. */
  allGroups(): readonly ConsumerGroup[] {
    return [...this.groups];
  }

  /** Diagnostics: what each group listens to, for the admin console. */
  describe(): Record<string, string[]> {
    const byGroup: Record<string, string[]> = {};
    for (const [type, subscribers] of this.routes) {
      for (const group of subscribers) {
        (byGroup[group] ??= []).push(type);
      }
    }
    return byGroup;
  }
}

/**
 * The queue name for a group. One place, so relay and worker cannot disagree.
 *
 * `cg-`, not `cg:`. BullMQ rejects a colon outright — it builds its own Redis
 * keys as `bull:<queue>:<id>`, so a colon in the queue name would make those
 * keys ambiguous. The design note describing these queues as `cg-<group>` was
 * written before anything constructed one; the separator is cosmetic and the
 * prefix still does its job of keeping consumer-group queues in one namespace.
 */
export function queueNameFor(group: ConsumerGroup): string {
  return `cg-${group}`;
}
