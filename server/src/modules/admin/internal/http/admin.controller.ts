import { qs } from '../../../../shared-kernel/http/query-schemas.js';
import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import type { Uuid } from '../../../../shared-kernel/ids/uuidv7.js';
import { RequirePermission } from '../../../identity/index.js';
import { CustomFieldService } from '../service/custom-field.service.js';
import { ConfigurationService } from '../service/configuration.service.js';
import type { CustomFieldType } from '../../../../shared-kernel/custom-fields/engine.js';

/** NFR-04: every query is parsed. */
export const fieldListQuerySchema = qs.object({ objectType: qs.text(40) });

/**
 * `/api/v1/admin/*` — FR-12.4 and the FR-16.1 subset.
 *
 * Every route here requires `field.configure`, which FRD 3.3 gives to Super
 * Admin alone ("Configure pipelines/fields": Yes for Super Admin, Pipelines
 * only for Manager). Pipeline configuration is a separate permission and lives
 * on the pipeline module's controller, which is what lets a Manager hold one
 * without the other.
 */
export const createCustomFieldSchema = z.object({
  objectType: z.string().min(1).max(40),
  key: z.string().min(1).max(63),
  label: z.string().min(1).max(120),
  fieldType: z.enum([
    'text', 'number', 'currency', 'date', 'picklist',
    'multi_picklist', 'checkbox', 'url', 'lookup',
  ]),
  required: z.boolean().optional(),
  config: z.record(z.unknown()).optional(),
  helpText: z.string().max(500).nullish(),
});

export const addPicklistValueSchema = z.object({
  value: z.string().min(1).max(80),
  label: z.string().min(1).max(120),
  position: z.number().int().min(0).max(9999).optional(),
});

export const businessHoursSchema = z.object({
  week: z
    .array(
      z.object({
        dayOfWeek: z.number().int().min(1).max(7),
        // Wall-clock local time in the territory's zone (TAD 3.1).
        opensAt: z.string().regex(/^\d{2}:\d{2}(:\d{2})?$/),
        closesAt: z.string().regex(/^\d{2}:\d{2}(:\d{2})?$/),
      }),
    )
    .max(7),
});

export const holidaySchema = z.object({
  onDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  name: z.string().min(1).max(120),
});

export const currencyRateSchema = z.object({
  currency: z.string().length(3).toUpperCase(),
  rateToInr: z.number().positive(),
  effectiveFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});

@Controller('admin')
export class AdminController {
  constructor(
    @Inject(CustomFieldService) private readonly customFields: CustomFieldService,
    @Inject(ConfigurationService) private readonly configuration: ConfigurationService,
  ) {}

  // --- custom fields (FR-12.4) -------------------------------------------

  @Get('fields')
  @RequirePermission('field.configure')
  async listFields(@Query() query: Record<string, unknown>) {
    return this.customFields.list(fieldListQuerySchema.parse(query).objectType);
  }

  @Post('fields')
  @RequirePermission('field.configure')
  async createField(@Body() body: unknown): Promise<{ id: string }> {
    const input = createCustomFieldSchema.parse(body);
    const id = await this.customFields.create({
      objectType: input.objectType,
      key: input.key,
      label: input.label,
      fieldType: input.fieldType as CustomFieldType,
      ...(input.required !== undefined ? { required: input.required } : {}),
      ...(input.config ? { config: input.config } : {}),
      ...(input.helpText !== undefined ? { helpText: input.helpText ?? null } : {}),
    });
    return { id };
  }

  @Delete('fields/:id')
  @HttpCode(204)
  @RequirePermission('field.configure')
  async retireField(@Param('id') id: string): Promise<void> {
    await this.customFields.deactivate(id as Uuid);
  }

  // --- picklists (FR-16.1) -----------------------------------------------

  @Get('picklists')
  @RequirePermission('field.configure')
  async listPicklists() {
    return this.configuration.listPicklists();
  }

  @Get('picklists/:key/values')
  @RequirePermission('field.configure')
  async picklistValues(@Param('key') key: string) {
    return this.configuration.valuesOf(key);
  }

  @Post('picklists/:key/values')
  @RequirePermission('field.configure')
  async addPicklistValue(
    @Param('key') key: string,
    @Body() body: unknown,
  ): Promise<{ id: string }> {
    const input = addPicklistValueSchema.parse(body);
    const id = await this.configuration.addPicklistValue(key, {
      value: input.value,
      label: input.label,
      ...(input.position !== undefined ? { position: input.position } : {}),
    });
    return { id };
  }

  @Delete('picklists/values/:id')
  @HttpCode(204)
  @RequirePermission('field.configure')
  async retirePicklistValue(@Param('id') id: string): Promise<void> {
    await this.configuration.retirePicklistValue(id as Uuid);
  }

  // --- business hours and holidays (FR-02.8, FR-16.1) --------------------

  @Get('territories/:id/business-hours')
  @RequirePermission('field.configure')
  async businessHours(@Param('id') id: string) {
    return this.configuration.businessHoursFor(id);
  }

  @Post('territories/:id/business-hours')
  @HttpCode(204)
  @RequirePermission('field.configure')
  async setBusinessHours(
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<void> {
    const input = businessHoursSchema.parse(body);
    await this.configuration.setBusinessHours(id as Uuid, input.week);
  }

  @Post('territories/:id/holidays')
  @RequirePermission('field.configure')
  async addHoliday(
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<{ id: string }> {
    const input = holidaySchema.parse(body);
    const holidayId = await this.configuration.addHoliday(
      id as Uuid,
      input.onDate,
      input.name,
    );
    return { id: holidayId };
  }

  // --- currency (FR-04.2, FR-07.2) ---------------------------------------

  @Get('currency-rates')
  @RequirePermission('field.configure')
  async listRates() {
    return this.configuration.listRates();
  }

  @Post('currency-rates')
  @RequirePermission('field.configure')
  async setRate(@Body() body: unknown): Promise<{ id: string }> {
    const input = currencyRateSchema.parse(body);
    const id = await this.configuration.setRate(
      input.currency,
      input.rateToInr,
      input.effectiveFrom,
    );
    return { id };
  }
}
