import { Controller, Get, Inject, Query } from '@nestjs/common';
import { z } from 'zod';
import type { SecurityPrincipal } from '../../../../shared-kernel/security/principal.js';
import { CurrentUser } from '../../../identity/index.js';
import { SEARCH_TYPES, SearchService } from '../service/search.service.js';

/**
 * `GET /api/v1/search?q=&types=lead,account&limit=5` — FR-12.1.
 *
 * No single permission gates the route: each result group is gated by its own
 * read permission inside the service, and a reader with none gets `{}`.
 */
export const searchQuerySchema = z.object({
  q: z.string().trim().min(2).max(200),
  types: z
    .string()
    .optional()
    .transform((value) => (value ? value.split(',').map((t) => t.trim()) : undefined))
    .pipe(z.array(z.enum(SEARCH_TYPES)).optional()),
  limit: z.coerce.number().int().min(1).max(20).optional(),
});

@Controller('search')
export class SearchController {
  constructor(@Inject(SearchService) private readonly search: SearchService) {}

  @Get()
  async find(@CurrentUser() principal: SecurityPrincipal, @Query() query: Record<string, unknown>) {
    const input = searchQuerySchema.parse(query);
    return this.search.search(principal, input.q, { types: input.types, limit: input.limit });
  }
}
