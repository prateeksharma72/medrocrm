/**
 * Public surface of the `lead` module — FR-02.
 *
 * Owns: Lead, LeadSource, ScoringRule, AssignmentRule, SlaPolicy, dedupe index.
 * Publishes: LeadCreated, LeadUpdated, LeadAssigned, LeadScored,
 *            LeadStatusChanged, LeadConverted, SlaBreached (TAD Appendix B).
 * Consumes:  EngagementRecorded, ProductEventReceived.
 *
 * Other modules may import ONLY from this file. Everything under `internal/`
 * is private and eslint-plugin-boundaries fails the build on a deep import.
 */
export {};
