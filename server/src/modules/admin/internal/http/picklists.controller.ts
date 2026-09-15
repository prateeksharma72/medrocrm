import { Controller, Get, Inject, Param } from '@nestjs/common';
import { z } from 'zod';
import { ConfigurationService } from '../service/configuration.service.js';

/** A picklist key as admins define it; anything else is a 400, not a query. */
export const picklistKeySchema = z.string().regex(/^[a-z][a-z0-9_]{0,62}$/, 'Unknown picklist.');

/**
 * `/api/v1/picklists/:key/values` — the active values a form offers.
 *
 * Editing picklists is `field.configure` (`/admin/picklists`), but choosing a
 * value is part of ordinary work: an Unqualified reason (FR-02.6), a call
 * outcome (FR-05.2), a loss reason (FR-04.5). Retired values are not listed;
 * records that already carry one keep it.
 */
@Controller('picklists')
export class PicklistsController {
  constructor(@Inject(ConfigurationService) private readonly configuration: ConfigurationService) {}

  @Get(':key/values')
  async values(@Param('key') key: string) {
    return this.configuration.valuesOf(picklistKeySchema.parse(key));
  }
}
