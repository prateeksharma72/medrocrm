import { qs } from '../../../../shared-kernel/http/query-schemas.js';
import {
  Body,
  Controller,
  Get,
  Inject,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import type { SecurityPrincipal } from '../../../../shared-kernel/security/principal.js';
import { CurrentUser, RequirePermission } from '../../../identity/index.js';
import {
  createContactRequestSchema,
  recordConsentRequestSchema,
  setContactRolesRequestSchema,
  updateContactRequestSchema,
  type ConsentChannel,
} from '../../dto/account.dto.js';
import { ContactService } from '../service/contact.service.js';

/** NFR-04: every query is parsed. */
export const listQuerySchema = qs.object({
  filter: qs.text(2000),
  sort: qs.text(100),
  limit: qs.limit(),
  cursor: qs.cursor(),
});
export const channelQuerySchema = qs.object({ channel: qs.oneOf(['email', 'whatsapp', 'call']) });

/** `/api/v1/contacts` — FR-03.2, FR-03.7, FR-14.3. */
@Controller('contacts')
export class ContactsController {
  constructor(@Inject(ContactService) private readonly contacts: ContactService) {}

  @Get()
  @RequirePermission('contact.read')
  async list(
    @CurrentUser() principal: SecurityPrincipal,
    @Query() query: Record<string, unknown>,
  ) {
    const { filter, sort, limit, cursor } = listQuerySchema.parse(query);
    return this.contacts.list(principal, { filter, sort, limit, cursor });
  }

  /**
   * The consent report (FR-14.3).
   *
   * Above `:id` because Nest matches routes in declaration order and
   * `/contacts/consent-report` would otherwise be read as a contact id.
   */
  @Get('consent-report')
  @RequirePermission('contact.read')
  async consentReport(
    @CurrentUser() principal: SecurityPrincipal,
    @Query() query: Record<string, unknown>,
  ) {
    const { channel } = channelQuerySchema.parse(query);
    return this.contacts.consentReport(
      principal,
      channel as ConsentChannel | undefined,
    );
  }

  @Post()
  @RequirePermission('contact.write')
  async create(
    @CurrentUser() principal: SecurityPrincipal,
    @Body() body: unknown,
  ) {
    const input = createContactRequestSchema.parse(body);
    return this.contacts.create(principal, input);
  }

  @Get(':id')
  @RequirePermission('contact.read')
  async get(
    @CurrentUser() principal: SecurityPrincipal,
    @Param('id') id: string,
  ) {
    // The record page needs the channels and the consent trail, not just the row.
    return this.contacts.detail(principal, id);
  }

  @Patch(':id')
  @RequirePermission('contact.write')
  async update(
    @CurrentUser() principal: SecurityPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const patch = updateContactRequestSchema.parse(body);
    await this.contacts.update(principal, id, patch);
    return { updated: true };
  }

  /** FR-03.7: consent, its lawful basis and its withdrawal. */
  @Post(':id/consent')
  @RequirePermission('contact.write')
  async recordConsent(
    @CurrentUser() principal: SecurityPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const input = recordConsentRequestSchema.parse(body);
    await this.contacts.recordConsent(principal, id, input);
    return { recorded: true };
  }

  /**
   * The outreach gate, exposed so a caller can ask before it enrols (FR-03.7).
   *
   * It returns the refusal rather than throwing, because the caller here is
   * asking a question, not attempting a send. The enforcing call
   * (`assertContactable`) is the one on the send path.
   */
  @Get(':id/contactable')
  @RequirePermission('contact.read')
  async contactable(
    @CurrentUser() principal: SecurityPrincipal,
    @Param('id') id: string,
    @Query() query: Record<string, unknown>,
  ) {
    const channel = channelQuerySchema.parse(query).channel ?? 'email';
    await this.contacts.get(principal, id);
    try {
      await this.contacts.assertContactable(id, channel as ConsentChannel);
      return { contactable: true, channel };
    } catch (error) {
      return {
        contactable: false,
        channel,
        reason: error instanceof Error ? error.message : 'unknown',
      };
    }
  }

  /** The contacts on a deal, for the deal record's roles card (FR-04.9 / FR-03.2). */
  @Get('roles/:opportunityId')
  @RequirePermission('contact.read')
  async rolesFor(@Param('opportunityId') opportunityId: string) {
    return this.contacts.contactRolesFor(opportunityId);
  }

  /** FR-04.9 / FR-03.2: the contacts on a deal and their roles. */
  @Post('roles')
  @RequirePermission('contact.write')
  async setRoles(
    @CurrentUser() principal: SecurityPrincipal,
    @Body() body: unknown,
  ) {
    const input = setContactRolesRequestSchema.parse(body);
    await this.contacts.setContactRoles(
      principal,
      input.opportunityId,
      input.roles.map((role) => ({
        contactId: role.contactId,
        role: role.role,
        isPrimary: role.isPrimary ?? false,
      })),
    );
    return { updated: input.roles.length };
  }
}
