/**
 * Public surface of the `search` module — FR-12.1.
 *
 * Owns no tables. The `search_vector` columns belong to the modules whose rows
 * they describe and are added in those modules' migrations; this module reads
 * them, read-only, under RLS and the reader's record ACL.
 */
export { SearchModule } from './internal/search.module.js';
export {
  SearchService,
  SEARCH_TYPES,
  toPrefixQuery,
  type SearchHit,
  type SearchResult,
  type SearchType,
} from './internal/service/search.service.js';
