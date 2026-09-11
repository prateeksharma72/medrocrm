import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Inject,
  Param,
  Post,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { UnauthenticatedError } from '../../../../shared-kernel/errors/problem.js';
import type { Uuid } from '../../../../shared-kernel/ids/uuidv7.js';
import { runInTenantContext } from '../../../../shared-kernel/tenant/tenant-context.js';
import { newId } from '../../../../shared-kernel/ids/uuidv7.js';
import { Public, RequirePermission } from '../../../identity/index.js';
import {
  createWebFormRequestSchema,
  inboundLeadRequestSchema,
} from '../../dto/lead.dto.js';
import { InboundService } from '../service/inbound.service.js';

/**
 * The public lead webhook (FR-02.2) and its admin error queue (FR-10.1).
 *
 * `POST /api/v1/inbound/leads` is `@Public()` — it is called by a website form,
 * which has no user and no bearer token. Its credential is the per-form API key
 * instead. That makes this the only unauthenticated *write* path in the system
 * besides login, so three things guard it:
 *
 *   - the API key, which resolves the form and therefore the tenant;
 *   - the honeypot field, which stops the bulk of automated submissions;
 *   - the durable inbox, which bounds the damage a bad or repeated payload can
 *     do — a replay is refused by a unique key rather than by trust.
 *
 * It answers 202, not 201. The lead may not exist yet: a validation failure
 * lands in the error queue for an admin, and the form must not tell a visitor
 * their enquiry failed when it has in fact been captured.
 */
@Controller('inbound')
export class InboundController {
  constructor(
    @Inject(InboundService) private readonly inbound: InboundService,
  ) {}

  @Public()
  @Post('leads')
  @HttpCode(202)
  async receive(
    @Headers('x-api-key') apiKey: string | undefined,
    @Body() body: unknown,
    @Req() request: Request,
  ): Promise<{ status: string; reference: string }> {
    if (!apiKey?.trim()) {
      throw new UnauthenticatedError('An X-API-Key header is required.');
    }

    // The key identifies the form, and the form identifies the tenant. This is
    // the one place a tenant is resolved from a credential that is not a user
    // token — which is why the lookup happens before any scope is opened, and
    // why it is a hash comparison rather than anything the caller controls.
    const form = await runInTenantContext(
      {
        tenantId: await this.tenantForKey(apiKey),
        userId: null,
        correlationId: correlationIdOf(request),
        source: 'POST /inbound/leads',
      },
      () => this.inbound.formForApiKey(apiKey),
    );

    const parsed = inboundLeadRequestSchema.parse(body);
    const { externalId, ...payload } = parsed;

    const result = await runInTenantContext(
      {
        tenantId: await this.tenantForKey(apiKey),
        userId: null,
        correlationId: correlationIdOf(request),
        source: 'POST /inbound/leads',
      },
      () =>
        this.inbound.receive(form, {
          externalId: externalId ?? null,
          payload: payload as Record<string, unknown>,
        }),
    );

    // The caller is told the submission was accepted and given a reference.
    // It is deliberately NOT told whether it became a lead, was a duplicate or
    // was caught by the honeypot — a bot would use any of those to calibrate.
    return { status: 'accepted', reference: result.inboundEventId };
  }

  /** The admin error queue (FR-10.1). */
  @Get('failures')
  @RequirePermission('integration.manage')
  async failures() {
    return this.inbound.failures();
  }

  /**
   * Retry (FR-10.1: "retrying a failed event from the error queue re-processes
   * it once"). Idempotent — a row already `done` is not processed again.
   */
  @Post('failures/:id/retry')
  @HttpCode(200)
  @RequirePermission('integration.manage')
  async retry(@Param('id') id: string) {
    return this.inbound.process(id);
  }

  /** Creates a form and returns its API key once (FR-02.16 subset). */
  @Post('forms')
  @RequirePermission('integration.manage')
  async createForm(@Body() body: unknown) {
    const input = createWebFormRequestSchema.parse(body);
    return this.inbound.createForm({
      name: input.name,
      key: input.key,
      sourceId: input.sourceId,
      subSourceId: input.subSourceId ?? null,
      businessLine: input.businessLine,
      ownerId: input.ownerId ?? null,
      ...(input.honeypotField ? { honeypotField: input.honeypotField } : {}),
    });
  }

  /**
   * The tenant an API key belongs to.
   *
   * A cross-tenant read by necessity: the key IS the tenant claim, and there is
   * no scope to run the lookup inside yet. Narrow on purpose — it reads one
   * column of one table by a hashed credential and can return nothing else.
   */
  private async tenantForKey(apiKey: string): Promise<Uuid> {
    const tenantId = await this.inbound.tenantForApiKey(apiKey);
    if (!tenantId) throw new UnauthenticatedError('That API key is not valid.');
    return tenantId;
  }
}

function correlationIdOf(request: Request): Uuid {
  const header = request.header('x-correlation-id');
  return (header && /^[0-9a-f-]{36}$/i.test(header) ? header : newId()) as Uuid;
}
