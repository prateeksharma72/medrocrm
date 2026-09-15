import { qs } from '../../../../shared-kernel/http/query-schemas.js';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ForbiddenError, NotFoundError } from '../../../../shared-kernel/errors/problem.js';
import type { Uuid } from '../../../../shared-kernel/ids/uuidv7.js';
import { hasScope, type SecurityPrincipal } from '../../../../shared-kernel/security/principal.js';
import { CurrentUser, RequirePermission } from '../../../identity/index.js';
import {
  bulkRequestSchema,
  changeStatusRequestSchema,
  convertLeadRequestSchema,
  createLeadRequestSchema,
  createTagRequestSchema,
  mergeLeadsRequestSchema,
  qualificationRequestSchema,
  reassignRequestSchema,
  updateLeadRequestSchema,
  duplicateCheckRequestSchema,
  saveViewRequestSchema,
} from '../../dto/lead.dto.js';
import { BulkService } from '../service/bulk.service.js';
import { ConversionService } from '../service/conversion.service.js';
import { LeadListService } from '../service/lead-list.service.js';
import { DedupeService } from '../service/dedupe.service.js';
import { LeadService } from '../service/lead.service.js';
import { MergeService } from '../service/merge.service.js';
import { ScoringService } from '../service/scoring.service.js';

/** NFR-04: every query is parsed. */
export const leadListQuerySchema = qs.object({
  view: qs.text(60),
  filter: qs.text(2000),
  sort: qs.text(100),
  limit: qs.limit(),
  cursor: qs.cursor(),
});

/**
 * `/api/v1/leads` — FR-02.
 *
 * The controller validates, checks the capability, and maps to a command; the
 * services own the transaction and the domain rules (TAD 2.3). Two
 * authorization checks that cannot live in a guard appear here explicitly:
 *
 *   - **"Create anyway" is manager-only** (FR-02.4). The guard knows the caller
 *     holds `lead.write`; it does not know they hold it at `all` scope, which
 *     is what makes them a manager.
 *   - **Delete is manager-only** (FR-02.14, FRD 3.3: "Delete records — Manager:
 *     soft only, Rep: No").
 */
@Controller('leads')
export class LeadsController {
  constructor(
    @Inject(LeadService) private readonly leads: LeadService,
    @Inject(LeadListService) private readonly lists: LeadListService,
    @Inject(MergeService) private readonly merges: MergeService,
    @Inject(ConversionService) private readonly conversions: ConversionService,
    @Inject(BulkService) private readonly bulk: BulkService,
    @Inject(ScoringService) private readonly scoring: ScoringService,
    @Inject(DedupeService) private readonly dedupe: DedupeService,
  ) {}

  /** FR-02.11. `view` selects a saved view; filter and sort override it. */
  @Get()
  @RequirePermission('lead.read')
  async list(
    @CurrentUser() principal: SecurityPrincipal,
    @Query() query: Record<string, unknown>,
  ) {
    const { view, filter, sort, limit, cursor } = leadListQuerySchema.parse(query);
    return this.lists.list(principal, { viewKey: view, filter, sort, limit, cursor });
  }

  @Get('views')
  @RequirePermission('lead.read')
  async views(@CurrentUser() principal: SecurityPrincipal) {
    return this.lists.listViews(principal);
  }

  @Post('views')
  @RequirePermission('lead.read')
  async saveView(
    @CurrentUser() principal: SecurityPrincipal,
    @Body() body: unknown,
  ) {
    const input = saveViewRequestSchema.parse(body);
    const id = await this.lists.saveView(principal, {
      key: input.key,
      name: input.name,
      filter: input.filter ?? null,
      sort: input.sort ?? null,
    });
    return { id };
  }

  @Delete('views/:key')
  @HttpCode(204)
  @RequirePermission('lead.read')
  async deleteView(
    @CurrentUser() principal: SecurityPrincipal,
    @Param('key') key: string,
  ): Promise<void> {
    await this.lists.deleteView(principal, key);
  }

  /** Tags for pickers and the tag filter. Declared before `:id` so "tags" is never read as an id. */
  @Get('tags')
  @RequirePermission('lead.read')
  async tags() {
    return this.leads.listTags();
  }

  /**
   * FR-02.1 create, with FR-02.4's duplicate handling.
   *
   * A blocked create returns 200 with `blocked: true` rather than an error
   * status: the client has to render Merge / Create anyway, and a 4xx would
   * make the SPA's error handler swallow the candidate list it needs.
   */
  @Post()
  @RequirePermission('lead.write')
  async create(
    @CurrentUser() principal: SecurityPrincipal,
    @Body() body: unknown,
  ) {
    const input = createLeadRequestSchema.parse(body);

    return this.leads.create(
      {
        firstName: input.firstName ?? null,
        lastName: input.lastName ?? null,
        company: input.company ?? null,
        emails: input.emails ?? [],
        phones: input.phones ?? [],
        linkedinUrl: input.linkedinUrl ?? null,
        website: input.website ?? null,
        sourceId: input.sourceId,
        subSourceId: input.subSourceId ?? null,
        campaign: input.campaign ?? null,
        businessLine: input.businessLine,
        serviceInterest: input.serviceInterest ?? [],
        territoryId: input.territoryId ?? null,
        customFields: input.customFields ?? {},
        tagIds: input.tagIds ?? [],
      },
      {
        createAnyway: input.createAnyway ?? false,
        // "Create anyway (manager only)" — holding lead.write at `all` scope
        // is what makes someone a manager here.
        canOverrideDuplicates: hasScope(principal, 'lead.write', 'all'),
      },
    );
  }

  /**
   * FR-02.4 while typing, before anything is saved.
   *
   * Candidates the caller may see come back in full. A blocking match on a lead
   * they may not see is only counted, so the form can still say "this already
   * exists" without naming someone else's record (TAD 2.5).
   */
  @Post('duplicate-check')
  @HttpCode(200)
  @RequirePermission('lead.write')
  async duplicateCheck(
    @CurrentUser() principal: SecurityPrincipal,
    @Body() body: unknown,
  ) {
    const input = duplicateCheckRequestSchema.parse(body);
    const candidates = await this.leads.previewDuplicates(input);

    const duplicates: Array<(typeof candidates)[number]> = [];
    let hiddenBlocking = 0;
    for (const candidate of candidates) {
      try {
        await this.lists.byId(principal, candidate.leadId);
        duplicates.push(candidate);
      } catch (error) {
        if (!(error instanceof ForbiddenError || error instanceof NotFoundError)) throw error;
        if (candidate.reason === 'email' || candidate.reason === 'phone') hiddenBlocking += 1;
      }
    }

    return {
      duplicates,
      hiddenBlocking,
      // "Create anyway (manager only)" — the same test `create` applies.
      canCreateAnyway: hasScope(principal, 'lead.write', 'all'),
    };
  }

  @Get(':id')
  @RequirePermission('lead.read')
  async byId(
    @CurrentUser() principal: SecurityPrincipal,
    @Param('id') id: string,
  ) {
    // Follows a merge pointer, so a bookmarked id for a merged-away lead
    // resolves to its survivor rather than 404ing (FR-02.5).
    const resolved = await this.merges.resolveId(id);
    const lead = await this.lists.byId(principal, resolved);
    // The record page shows every channel and tag; the list payload stays lean.
    const detailed = { ...lead, ...(await this.lists.contactPointsOf(resolved)) };
    return resolved === id ? detailed : { ...detailed, redirectedFrom: id };
  }

  /** FR-02.1 inline edit of the identity fields, under the same write ACL as every other lead write. */
  @Patch(':id')
  @RequirePermission('lead.write')
  async update(
    @CurrentUser() principal: SecurityPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const input = updateLeadRequestSchema.parse(body);
    await this.assertWritable(principal, id);
    // Only the keys the caller sent: an absent field is left alone, never cleared.
    const fields = Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)) as Record<keyof typeof input, string | null>;
    await this.leads.updateFields(id, fields);
    return this.lists.byId(principal, id);
  }

  /**
   * FR-02.4 on an existing record: the duplicates card and its Merge action.
   *
   * Candidates the caller may not see are dropped, not masked — a name and
   * company of someone else's lead is exactly the leak TAD 2.5 forbids.
   */
  @Get(':id/duplicates')
  @RequirePermission('lead.read')
  async duplicates(
    @CurrentUser() principal: SecurityPrincipal,
    @Param('id') id: string,
  ) {
    const lead = await this.lists.byId(principal, id);
    const { emails, phones } = await this.lists.contactPointsOf(id);
    const candidates = await this.dedupe.findCandidates({
      emails,
      phones,
      companyDomain: (lead.companyDomain as string | null) ?? null,
      firstName: (lead.firstName as string | null) ?? null,
      lastName: (lead.lastName as string | null) ?? null,
      company: (lead.company as string | null) ?? null,
      excludeLeadId: id,
    });

    const visible = [];
    for (const candidate of candidates) {
      try {
        await this.lists.byId(principal, candidate.leadId);
        visible.push(candidate);
      } catch (error) {
        if (!(error instanceof ForbiddenError || error instanceof NotFoundError)) throw error;
      }
    }
    return visible;
  }

  @Get(':id/score-history')
  @RequirePermission('lead.read')
  async scoreHistory(
    @CurrentUser() principal: SecurityPrincipal,
    @Param('id') id: string,
  ) {
    // The policy check on the lead first: the history is as confidential as
    // the record it belongs to.
    await this.lists.byId(principal, id);
    return this.scoring.historyOf(id);
  }

  @Post(':id/status')
  @HttpCode(200)
  @RequirePermission('lead.write')
  async changeStatus(
    @CurrentUser() principal: SecurityPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const input = changeStatusRequestSchema.parse(body);
    await this.assertWritable(principal, id);

    return this.leads.changeStatus(id, input.status, {
      unqualifiedReasonId: input.unqualifiedReasonId ?? null,
      nurtureUntil: input.nurtureUntil ?? null,
    });
  }

  @Post(':id/qualification')
  @HttpCode(204)
  @RequirePermission('lead.write')
  async qualify(
    @CurrentUser() principal: SecurityPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<void> {
    const input = qualificationRequestSchema.parse(body);
    await this.assertWritable(principal, id);

    await this.leads.updateQualification(id, {
      budget: input.budget ?? null,
      authority: input.authority ?? null,
      need: input.need ?? null,
      timeline: input.timeline ?? null,
      ...(input.icpChecklist ? { icpChecklist: input.icpChecklist } : {}),
      painPoints: input.painPoints ?? null,
      currentTool: input.currentTool ?? null,
      ...(input.techStack ? { techStack: input.techStack } : {}),
      decisionDate: input.decisionDate ?? null,
      competitor: input.competitor ?? null,
    });
  }

  /** FR-02.7's manager override. */
  @Post(':id/reassign')
  @HttpCode(204)
  @RequirePermission('deal.reassign')
  async reassign(@Param('id') id: string, @Body() body: unknown): Promise<void> {
    const input = reassignRequestSchema.parse(body);
    await this.leads.reassign(id, input.ownerId as Uuid);
  }

  /** FR-02.5. The surviving lead is the one in the path. */
  @Post(':id/merge')
  @HttpCode(200)
  @RequirePermission('lead.write')
  async merge(
    @CurrentUser() principal: SecurityPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const input = mergeLeadsRequestSchema.parse(body);
    // Both sides, because a merge edits one record and destroys another.
    await this.assertWritable(principal, id);
    await this.assertWritable(principal, input.losingId);

    return this.merges.merge({
      survivorId: id,
      losingId: input.losingId,
      ...(input.fieldChoices ? { fieldChoices: input.fieldChoices } : {}),
    });
  }

  /** FR-02.13. */
  @Post(':id/convert')
  @HttpCode(200)
  @RequirePermission('lead.write')
  async convert(
    @CurrentUser() principal: SecurityPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const input = convertLeadRequestSchema.parse(body);
    await this.assertWritable(principal, id);

    return this.conversions.convert({
      leadId: id,
      pipelineKey: input.pipelineKey,
      accountId: input.accountId ?? null,
      opportunityName: input.opportunityName ?? null,
      ...(input.amount !== undefined ? { amount: input.amount } : {}),
      ...(input.currency ? { currency: input.currency } : {}),
      expectedClose: input.expectedClose ?? null,
    });
  }

  /** Soft delete. FRD 3.3 gives this to managers only. */
  @Delete(':id')
  @HttpCode(204)
  @RequirePermission('lead.delete')
  async remove(@Param('id') id: string): Promise<void> {
    await this.leads.softDelete(id);
  }

  // --- tags (FR-02.15 subset) --------------------------------------------

  @Post(':id/tags/:tagId')
  @HttpCode(204)
  @RequirePermission('lead.write')
  async addTag(
    @CurrentUser() principal: SecurityPrincipal,
    @Param('id') id: string,
    @Param('tagId') tagId: string,
  ): Promise<void> {
    await this.assertWritable(principal, id);
    await this.leads.addTag(id, tagId);
  }

  // --- bulk (FR-02.14) ----------------------------------------------------

  @Post('bulk')
  @HttpCode(202)
  @RequirePermission('lead.write')
  async bulkAction(
    @CurrentUser() principal: SecurityPrincipal,
    @Body() body: unknown,
  ) {
    const input = bulkRequestSchema.parse(body);

    // Bulk delete is the manager-only action of FR-02.14. Checked here because
    // the route's own permission is `lead.write`, which a rep holds.
    if (input.action === 'delete' && !hasScope(principal, 'lead.delete', 'all')) {
      throw new ForbiddenError('Only a manager may bulk-delete leads.');
    }

    const { action, leadIds, ...params } = input;
    return this.bulk.enqueue({ action, leadIds, params });
  }

  /** Progress and the partial-failure summary (FR-02.14). */
  @Get('bulk/:jobId')
  @RequirePermission('lead.read')
  async bulkStatus(@Param('jobId') jobId: string) {
    return this.bulk.status(jobId);
  }

  /**
   * The record ACL on a write.
   *
   * `lists.byId` runs the single-record policy check, so this reuses it rather
   * than re-implementing the comparison — one place to be right.
   */
  private async assertWritable(
    principal: SecurityPrincipal,
    leadId: string,
  ): Promise<void> {
    // `byId` runs the read policy check and throws if the lead is invisible.
    const lead = await this.lists.byId(principal, leadId);
    // Write is narrower than read for a rep — `lead.read` at `team`,
    // `lead.write` at `own` — so a lead they can legitimately SEE may still
    // not be one they may EDIT. That second check is this.
    this.assertWriteScope(principal, lead);
  }

  private assertWriteScope(
    principal: SecurityPrincipal,
    lead: Record<string, unknown>,
  ): void {
    if (hasScope(principal, 'lead.write', 'all')) return;
    if (lead.ownerId === principal.userId) return;

    if (
      hasScope(principal, 'lead.write', 'team') &&
      principal.teamId &&
      lead.ownerTeamId === principal.teamId
    ) {
      return;
    }

    throw new ForbiddenError('This lead belongs to another user.');
  }

  @Post('tags')
  @RequirePermission('lead.write')
  async createTag(@Body() body: unknown) {
    const input = createTagRequestSchema.parse(body);
    const id = await this.leads.createTag(input.name, input.colour ?? null);
    return { id };
  }
}
