// Module type aliases (CLAUDE.md §6 — no inline interfaces in service/controller/repo).
import type {PaginationMeta} from '../../lib/types/types';
import type {Audience} from './enums';

// The server-side sortBy allow-list (spec §4 rule 6, decision #6). Both columns are
// index-backed (partial indexes on the published/live set). A sortBy outside this list is
// rejected 400 at the DTO layer — the column is NEVER interpolated from raw client input.
export const HELP_ARTICLE_SORTABLE = ['created_at', 'title'] as const;
export type HelpArticleSortBy = (typeof HELP_ARTICLE_SORTABLE)[number];

export type SortOrder = 'asc' | 'desc';

// Fields the writer supplies on create (post-DTO). `isPublished` is resolved (defaulted to
// false in the service) before it reaches the repository.
export interface NewHelpArticle {
  title: string;
  body: string;
  category: string;
  audience: Audience;
  isPublished: boolean;
}

// Partial update patch (spec §3.4). Only defined fields are written; `updated_at` is bumped
// by the repository. At least one field is required (enforced in the service).
export interface HelpArticlePatch {
  title?: string;
  body?: string;
  category?: string;
  audience?: Audience;
  isPublished?: boolean;
}

// Equality filters for the public list (spec §4.5). Both optional and combinable; results
// stay scoped to the published/live set.
export interface HelpArticleFilter {
  audience?: Audience;
  category?: string;
}

// Keyset page request for the public list. `sortBy` is one of HELP_ARTICLE_SORTABLE.
export interface HelpArticlePageParams {
  limit: number;
  cursor?: string;
  sortBy: HelpArticleSortBy;
  sortOrder: SortOrder;
}

// Opaque keyset cursor over (sortColumn, id) in the requested order. `v` is the sort-column
// value of the last row on the page (ISO string for created_at, the title for title).
export interface HelpArticleCursor {
  v: string;
  id: number;
}

// A cursor-paginated result (shared shape via lib PaginationMeta).
export interface Page<T> {
  data: T[];
  meta: PaginationMeta;
}

// Raw `help_articles` row (snake_case) as returned by the repository SELECT. BIGSERIAL
// arrives from pg as a string; `toEntity` narrows it to a number.
export interface HelpArticleRow {
  id: string | number;
  public_id: string;
  title: string;
  body: string;
  category: string;
  audience: string;
  is_published: boolean;
  created_at: Date;
  updated_at: Date;
}
