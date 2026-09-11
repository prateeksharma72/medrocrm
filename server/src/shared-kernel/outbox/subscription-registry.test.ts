import { DomainEventType, type DomainEventTypeName } from '@medro/shared';
import { describe, expect, it } from 'vitest';
import { buildSubscriptionRegistry } from '../../bootstrap/subscriptions.js';
import {
  consumerGroup,
  queueNameFor,
  SubscriptionRegistry,
} from './subscription-registry.js';

describe('SubscriptionRegistry (ADR-03 fan-out)', () => {
  it('routes one event type to every subscribed group', () => {
    const registry = new SubscriptionRegistry()
      .register({ group: consumerGroup('lead'), eventTypes: ['x.Thing' as DomainEventTypeName] })
      .register({ group: consumerGroup('audit'), eventTypes: ['x.Thing' as DomainEventTypeName] })
      .seal();

    expect([...registry.subscribersOf('x.Thing')].sort()).toEqual([
      'audit',
      'lead',
    ]);
  });

  it('returns no subscribers for an event nobody listens to', () => {
    const registry = new SubscriptionRegistry().seal();
    // The relay relies on this: an unsubscribed event is marked published
    // rather than retried forever.
    expect(registry.subscribersOf('x.Unheard')).toEqual([]);
  });

  it('refuses registration after sealing, so nothing races the relay', () => {
    const registry = new SubscriptionRegistry().seal();
    expect(() =>
      registry.register({ group: consumerGroup('late'), eventTypes: ['x.Y' as DomainEventTypeName] }),
    ).toThrow(/after the registry is sealed/);
  });

  it('rejects a group name that would make an unsafe Redis key', () => {
    expect(() => consumerGroup('Bad Name')).toThrow(/Invalid consumer group/);
    expect(() => consumerGroup('')).toThrow(/Invalid consumer group/);
  });

  it('derives the queue name in exactly one place', () => {
    expect(queueNameFor(consumerGroup('automation'))).toBe('cg-automation');
  });

  describe('the real routing table', () => {
    const registry = buildSubscriptionRegistry();

    it('fans LeadConverted out to every module that reacts to it', () => {
      const groups = registry.subscribersOf(DomainEventType.LeadConverted);
      // FR-02.13: conversion creates an account, a contact and an opportunity,
      // writes the timeline, notifies the owner, and is auditable.
      expect(groups).toEqual(
        expect.arrayContaining([
          'account',
          'pipeline',
          'activity',
          'notification',
          'audit',
        ]),
      );
    });

    it('FR-08: automation subscribes only to events a trigger maps to', () => {
      // Narrower than "everything" on purpose. The visual builder is cut
      // (CLAUDE.md), so a rule can only trigger on the typed list — and
      // subscribing to events no rule can respond to would queue work for the
      // group to fetch, decode and discard.
      expect(registry.subscribersOf(DomainEventType.LeadCreated)).toContain(
        'automation',
      );
      expect(registry.subscribersOf(DomainEventType.SlaBreached)).toContain(
        'automation',
      );
      expect(registry.subscribersOf(DomainEventType.LeadConverted)).not.toContain(
        'automation',
      );
      expect(registry.subscribersOf(DomainEventType.LeadScored)).not.toContain(
        'automation',
      );
    });

    it('FR-14.1: audit subscribes to every event in the catalogue', () => {
      for (const type of Object.values(DomainEventType)) {
        expect(registry.subscribersOf(type)).toContain('audit');
      }
    });

    it('keeps notification as its own group so Slack cannot delay an audit write', () => {
      const groups = registry.subscribersOf(DomainEventType.SlaBreached);
      expect(groups).toContain('notification');
      expect(groups).toContain('audit');
    });
  });
});
