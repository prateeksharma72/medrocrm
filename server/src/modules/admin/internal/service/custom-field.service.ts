import { Injectable } from '@nestjs/common';
import { and, asc, eq, isNull } from 'drizzle-orm';
import { AuditWriter } from '../../../../shared-kernel/audit/audit.writer.js';
import { TenantDb } from '../../../../shared-kernel/db/tenant-db.js';
import {
  ConflictError,
  NotFoundError,
  ValidationError,
} from '../../../../shared-kernel/errors/problem.js';
import { newId, type Uuid } from '../../../../shared-kernel/ids/uuidv7.js';
import {
  sqlTypeFor,
  validateCustomFields,
  type CustomFieldDefinition,
  type CustomFieldType,
} from '../../../../shared-kernel/custom-fields/engine.js';
import {
  customFieldDefinition,
  picklist,
  picklistValue,
} from '../domain/admin.schema.js';

/**
 * Custom field definitions (FR-12.4).
 *
 * "Adding a field makes it available in list views, filters, imports, API and
 * reports without deployment." This service is what makes that true: it owns
 * the definitions, and every other module asks it for the compiled validator
 * and the filter types rather than knowing anything about custom fields itself.
 *
 * Picklist-backed fields resolve their allowed values here, at read time, so
 * retiring a picklist value takes effect on the next write without touching the
 * field definition.
 */
export interface CreateCustomFieldInput {
  readonly objectType: string;
  readonly key: string;
  readonly label: string;
  readonly fieldType: CustomFieldType;
  readonly required?: boolean;
  readonly config?: Record<string, unknown>;
  readonly helpText?: string | null;
}

@Injectable()
export class CustomFieldService {
  /** The objects that may carry custom fields. */
  private static readonly OBJECT_TYPES = new Set([
    'lead', 'account', 'contact', 'opportunity', 'activity', 'task', 'quote',
  ]);

  private static readonly FIELD_TYPES = new Set<CustomFieldType>([
    'text', 'number', 'currency', 'date', 'picklist',
    'multi_picklist', 'checkbox', 'url', 'lookup',
  ]);

  constructor(
    private readonly db: TenantDb,
    private readonly audit: AuditWriter,
  ) {}

  /**
   * The definitions for one object, with picklist options resolved.
   *
   * Read fresh rather than cached across requests: FR-12.4 says a new field is
   * available without a deployment, so a cache that outlives the change would
   * turn a config edit into a restart.
   */
  async definitionsFor(objectType: string): Promise<CustomFieldDefinition[]> {
    return this.db.read('customField.definitions', async ({ db }) => {
      const rows = await db
        .select()
        .from(customFieldDefinition)
        .where(
          and(
            eq(customFieldDefinition.objectType, objectType),
            eq(customFieldDefinition.active, true),
            isNull(customFieldDefinition.deletedAt),
          ),
        )
        .orderBy(asc(customFieldDefinition.position));

      const definitions: CustomFieldDefinition[] = [];

      for (const row of rows) {
        const config = (row.config ?? {}) as Record<string, unknown>;
        let options: string[] | undefined;

        if (row.fieldType === 'picklist' || row.fieldType === 'multi_picklist') {
          const picklistKey = config.picklistKey;
          if (typeof picklistKey === 'string') {
            options = await this.activeValues(db, picklistKey);
          }
        }

        definitions.push({
          key: row.key,
          label: row.label,
          fieldType: row.fieldType as CustomFieldType,
          required: row.required,
          config: {
            ...(config as object),
            ...(options ? { options } : {}),
          },
        });
      }

      return definitions;
    });
  }

  /**
   * Validates a write's custom fields against the current definitions.
   *
   * The one entry point every module uses, so `custom_fields` cannot be written
   * unvalidated from anywhere. Returns the parsed object to store.
   */
  async validate(
    objectType: string,
    value: unknown,
  ): Promise<Record<string, unknown>> {
    const definitions = await this.definitionsFor(objectType);
    return validateCustomFields(value, definitions);
  }

  /** `cf.<key>` → SQL comparison type, for the shared ListQueryBuilder. */
  async filterTypesFor(
    objectType: string,
  ): Promise<Record<string, 'text' | 'numeric' | 'boolean' | 'date'>> {
    const definitions = await this.definitionsFor(objectType);
    return Object.fromEntries(
      definitions.map((definition) => [
        definition.key,
        sqlTypeFor(definition.fieldType),
      ]),
    );
  }

  async list(objectType?: string): Promise<
    Array<{
      id: string;
      objectType: string;
      key: string;
      label: string;
      fieldType: string;
      required: boolean;
      config: unknown;
      position: number;
      active: boolean;
      helpText: string | null;
    }>
  > {
    return this.db.read('customField.list', async ({ db }) => {
      const where = objectType
        ? and(
            eq(customFieldDefinition.objectType, objectType),
            isNull(customFieldDefinition.deletedAt),
          )
        : isNull(customFieldDefinition.deletedAt);

      return db
        .select({
          id: customFieldDefinition.id,
          objectType: customFieldDefinition.objectType,
          key: customFieldDefinition.key,
          label: customFieldDefinition.label,
          fieldType: customFieldDefinition.fieldType,
          required: customFieldDefinition.required,
          config: customFieldDefinition.config,
          position: customFieldDefinition.position,
          active: customFieldDefinition.active,
          helpText: customFieldDefinition.helpText,
        })
        .from(customFieldDefinition)
        .where(where)
        .orderBy(
          asc(customFieldDefinition.objectType),
          asc(customFieldDefinition.position),
        );
    });
  }

  /**
   * Creates a definition (FR-12.4).
   *
   * The config is validated here, at definition time, rather than at write
   * time. A picklist field pointing at a picklist that does not exist would
   * otherwise reject every write to the object with an error about the field
   * rather than about the misconfiguration.
   */
  async create(input: CreateCustomFieldInput): Promise<string> {
    this.assertValidDefinition(input);

    return this.db.transaction('customField.create', async (tx) => {
      const existing = await tx.db
        .select({ id: customFieldDefinition.id })
        .from(customFieldDefinition)
        .where(
          and(
            eq(customFieldDefinition.objectType, input.objectType),
            eq(customFieldDefinition.key, input.key),
          ),
        )
        .limit(1);

      if (existing[0]) {
        throw new ConflictError(
          `${input.objectType} already has a custom field "${input.key}".`,
        );
      }

      if (input.fieldType === 'picklist' || input.fieldType === 'multi_picklist') {
        const key = (input.config ?? {}).picklistKey;
        if (typeof key !== 'string') {
          throw new ValidationError([
            {
              field: 'config.picklistKey',
              code: 'missing_picklist',
              detail: 'A picklist field must name the picklist it draws from.',
            },
          ]);
        }
        const lists = await tx.db
          .select({ id: picklist.id })
          .from(picklist)
          .where(eq(picklist.key, key))
          .limit(1);
        if (!lists[0]) {
          throw new ValidationError([
            {
              field: 'config.picklistKey',
              code: 'unknown_picklist',
              detail: `No picklist with key "${key}".`,
            },
          ]);
        }
      }

      const now = new Date();
      const id = newId();

      await tx.db.insert(customFieldDefinition).values({
        id,
        tenantId: tx.context.tenantId,
        objectType: input.objectType,
        key: input.key,
        label: input.label,
        fieldType: input.fieldType,
        required: input.required ?? false,
        config: input.config ?? {},
        helpText: input.helpText ?? null,
        position: 0,
        active: true,
        createdAt: now,
        updatedAt: now,
        createdBy: tx.context.userId,
        updatedBy: tx.context.userId,
      });

      // FR-16.1: every configuration change is audited.
      await this.audit.write(tx, {
        action: 'create',
        objectType: 'custom_field_definition',
        objectId: id,
        after: {
          objectType: input.objectType,
          key: input.key,
          fieldType: input.fieldType,
          required: input.required ?? false,
        },
      });

      return id;
    });
  }

  /**
   * Retires a definition.
   *
   * Soft, and it does not touch stored values. A record that already carries
   * the field keeps it — deleting the data because an admin removed the field
   * from a layout would be a silent, unrecoverable loss.
   */
  async deactivate(id: Uuid): Promise<void> {
    await this.db.transaction('customField.deactivate', async (tx) => {
      const rows = await tx.db
        .select()
        .from(customFieldDefinition)
        .where(eq(customFieldDefinition.id, id))
        .limit(1);

      const definition = rows[0];
      if (!definition) throw new NotFoundError('Custom field', id);

      const now = new Date();
      await tx.db
        .update(customFieldDefinition)
        .set({ active: false, deletedAt: now, updatedAt: now, updatedBy: tx.context.userId })
        .where(eq(customFieldDefinition.id, id));

      await this.audit.write(tx, {
        action: 'delete',
        objectType: 'custom_field_definition',
        objectId: id,
        before: { key: definition.key, active: definition.active },
        after: { active: false },
      });
    });
  }

  private assertValidDefinition(input: CreateCustomFieldInput): void {
    const errors = [];

    if (!CustomFieldService.OBJECT_TYPES.has(input.objectType)) {
      errors.push({
        field: 'objectType',
        code: 'unknown_object_type',
        detail: `Custom fields are not supported on "${input.objectType}".`,
      });
    }

    if (!CustomFieldService.FIELD_TYPES.has(input.fieldType)) {
      errors.push({
        field: 'fieldType',
        code: 'unknown_field_type',
        detail: `Unknown field type "${input.fieldType}".`,
      });
    }

    // Same rule as `chk_custom_field_key`. Checked here too so the caller gets
    // a field-level error rather than a constraint violation.
    if (!/^[a-z][a-z0-9_]{0,62}$/.test(input.key)) {
      errors.push({
        field: 'key',
        code: 'invalid_key',
        detail:
          'A key must start with a letter and contain only lowercase letters, digits and underscores.',
      });
    }

    if (errors.length > 0) throw new ValidationError(errors);
  }

  private async activeValues(
    db: Parameters<Parameters<TenantDb['read']>[1]>[0]['db'],
    picklistKey: string,
  ): Promise<string[]> {
    const rows = await db
      .select({ value: picklistValue.value })
      .from(picklistValue)
      .innerJoin(picklist, eq(picklist.id, picklistValue.picklistId))
      .where(and(eq(picklist.key, picklistKey), eq(picklistValue.active, true)))
      .orderBy(asc(picklistValue.position));

    return rows.map((row) => row.value);
  }
}
