import { Controller, Get, Inject, Query } from '@nestjs/common';
import { qs } from '../../../../shared-kernel/http/query-schemas.js';
import type { SecurityPrincipal } from '../../../../shared-kernel/security/principal.js';
import { AccessService, CurrentUser } from '../../../identity/index.js';
import { CustomFieldService } from '../service/custom-field.service.js';

/** NFR-04: every query is parsed. The mask is per object, so the object is required. */
export const fieldReadQuerySchema = qs.object({ objectType: qs.requiredText(40) });

/**
 * `/api/v1/fields` — FR-12.4 definitions as the forms need them, FR-01.4 applied.
 *
 * `/admin/fields` is the configuration surface and needs `field.configure`;
 * every signed-in user needs to *render* custom fields, so this read carries no
 * permission. It still applies the caller's field mask: a field hidden from the
 * role is absent from the list, exactly as it is absent from record payloads,
 * and a read-only field is marked so the form renders it disabled. Retired
 * definitions are left out — a form never offers a field that no longer
 * accepts writes.
 */
@Controller('fields')
export class FieldsController {
  constructor(
    @Inject(CustomFieldService) private readonly customFields: CustomFieldService,
    @Inject(AccessService) private readonly access: AccessService,
  ) {}

  @Get()
  async list(@CurrentUser() principal: SecurityPrincipal, @Query() query: Record<string, unknown>) {
    const { objectType } = fieldReadQuerySchema.parse(query);
    const [definitions, mask] = await Promise.all([
      this.customFields.list(objectType),
      this.access.fieldMaskFor(principal, objectType),
    ]);
    return definitions
      .filter((definition) => definition.active && !mask.isHidden(`cf.${definition.key}`))
      .map(({ active: _active, ...definition }) => ({
        ...definition,
        readOnly: mask.isReadOnly(`cf.${definition.key}`),
      }));
  }
}
