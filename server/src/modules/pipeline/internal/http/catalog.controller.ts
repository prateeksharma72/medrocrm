import { Body, Controller, Get, Inject, Post } from '@nestjs/common';
import type { SecurityPrincipal } from '../../../../shared-kernel/security/principal.js';
import { CurrentUser, RequirePermission } from '../../../identity/index.js';
import {
  createCompetitorRequestSchema,
  createProductRequestSchema,
} from '../../dto/opportunity.dto.js';
import { CatalogService } from '../service/catalog.service.js';

/**
 * `/api/v1/admin/pipeline` — the reference data FR-04 needs (FR-04.5, FR-04.8).
 *
 * Reading is open to any authenticated user: a rep picking a product for a line
 * item or naming the competitor on a loss needs both lists. Writing requires
 * `pipeline.configure`, which FRD 3.3 gives to Super Admin and Manager.
 */
@Controller('admin/pipeline')
export class CatalogController {
  constructor(@Inject(CatalogService) private readonly catalog: CatalogService) {}

  @Get('products')
  async listProducts() {
    return this.catalog.listProducts();
  }

  @Post('products')
  @RequirePermission('pipeline.configure')
  async createProduct(
    @CurrentUser() principal: SecurityPrincipal,
    @Body() body: unknown,
  ) {
    const input = createProductRequestSchema.parse(body);
    return this.catalog.createProduct(principal, input);
  }

  @Get('competitors')
  async listCompetitors() {
    return this.catalog.listCompetitors();
  }

  @Post('competitors')
  @RequirePermission('pipeline.configure')
  async createCompetitor(
    @CurrentUser() principal: SecurityPrincipal,
    @Body() body: unknown,
  ) {
    const input = createCompetitorRequestSchema.parse(body);
    return this.catalog.createCompetitor(principal, input);
  }
}
