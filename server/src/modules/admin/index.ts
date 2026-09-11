/**
 * Public surface of the `admin` module — FR-12.4, FR-16.1.
 *
 * Owns: CustomFieldDefinition, Picklist, PicklistValue, BusinessHours, Holiday,
 *       CurrencyRate, FeatureFlag.
 * Publishes: SchemaChanged, ImportCompleted (TAD Appendix B).
 * Consumes:  nothing.
 *
 * `CustomFieldService` is the important export. Every module that writes a
 * record carrying `custom_fields` validates through it, which is what makes
 * "adding a field makes it available in the API without deployment" (FR-12.4)
 * true everywhere rather than in whichever module remembered.
 *
 * `ConfigurationService` is exported for the two cross-module reads that are
 * genuinely needed: business hours drive SLA deadlines (FR-02.8) and the FX
 * rate is snapshotted onto an opportunity at write time (FR-04.2).
 */
export { AdminModule } from './internal/admin.module.js';
export { CustomFieldService } from './internal/service/custom-field.service.js';
export type { CreateCustomFieldInput } from './internal/service/custom-field.service.js';
export { ConfigurationService } from './internal/service/configuration.service.js';
export type { BusinessHoursRow } from './internal/service/configuration.service.js';
