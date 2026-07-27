import type {FilterParams, PaginationParams} from '../../types/types';

const DEFAULT_SORT_BY = 'createdAt';
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

// Parse cursor-pagination query params with safe defaults (CLAUDE.md §9):
// limit default 20 / max 100, sortBy default createdAt, sortOrder default desc.
export function parsePaginationQuery(
  query: Record<string, unknown>,
  allowedSortBy: string[] = [DEFAULT_SORT_BY],
): PaginationParams {
  const requestedSort = query.sortBy as string | undefined;
  const sortBy =
    requestedSort && allowedSortBy.includes(requestedSort) ? requestedSort : DEFAULT_SORT_BY;

  const rawLimit = Number(query.limit);
  const limit =
    Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(MAX_LIMIT, Math.floor(rawLimit)) : DEFAULT_LIMIT;

  return {
    cursor: query.cursor as string | undefined,
    limit,
    sortBy,
    sortOrder: query.sortOrder === 'asc' ? 'asc' : 'desc',
  };
}

// Parse bracketed filter params, e.g.
//   ?filter[status][eq]=active&filter[fee][gte]=1000&filter[id][in]=1,2,3
export function parseFilters(
  query: Record<string, unknown>,
  allowedFields: string[],
): FilterParams[] {
  const filter = query.filter;
  if (!filter || typeof filter !== 'object') return [];

  const allowedOps = new Set(['eq', 'gt', 'lt', 'gte', 'lte', 'like', 'in']);
  const filterObj = filter as Record<string, unknown>;

  return allowedFields.flatMap((field) => {
    const fieldFilters = filterObj[field];
    if (!fieldFilters || typeof fieldFilters !== 'object') return [];

    return Object.entries(fieldFilters as Record<string, unknown>)
      .filter(([op]) => allowedOps.has(op))
      .map(([operator, value]) => ({
        field,
        operator: operator as FilterParams['operator'],
        value: value as string | string[],
      }));
  });
}
