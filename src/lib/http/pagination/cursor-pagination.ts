import type {Knex} from 'knex';
import type {FilterParams, PaginationMeta, PaginationParams} from '../../types/types';

export type {FilterParams, PaginationMeta, PaginationParams} from '../../types/types';

function camelToSnake(str: string): string {
  return str.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
}

// Keyset (cursor) pagination: WHERE sort_col </> cursor ORDER BY sort_col LIMIT n+1.
// The caller fetches limit+1 rows so `hasMore` can be computed without a COUNT.
export function applyCursorPagination(
  query: Knex.QueryBuilder,
  params: PaginationParams,
): Knex.QueryBuilder {
  if (!params.sortBy) return query;

  const dbColumn = camelToSnake(params.sortBy);
  if (params.cursor) {
    const op = params.sortOrder === 'asc' ? '>' : '<';
    query = query.where(dbColumn, op, params.cursor);
  }
  return query.orderBy(dbColumn, params.sortOrder).limit(params.limit + 1);
}

export function applyFilters(
  query: Knex.QueryBuilder,
  filters: FilterParams[],
): Knex.QueryBuilder {
  for (const filter of filters) {
    switch (filter.operator) {
      case 'eq':
        query.where(filter.field, filter.value);
        break;
      case 'gt':
        query.where(filter.field, '>', filter.value);
        break;
      case 'lt':
        query.where(filter.field, '<', filter.value);
        break;
      case 'lte':
        query.where(filter.field, '<=', filter.value);
        break;
      case 'gte':
        query.where(filter.field, '>=', filter.value);
        break;
      case 'like':
        query.whereLike(filter.field, `%${filter.value}%`);
        break;
      case 'in':
        query.whereIn(filter.field, Array.isArray(filter.value) ? filter.value : [filter.value]);
        break;
    }
  }
  return query;
}

// Given limit+1 rows, slice to the page and derive the next cursor.
export function buildPaginationResult<T>(
  rows: T[],
  limit: number,
  sortBy: string,
): {data: T[]; meta: PaginationMeta} {
  const hasMore = rows.length > limit;
  const data = hasMore ? rows.slice(0, limit) : rows;

  let nextCursor: string | null = null;
  if (hasMore && data.length > 0) {
    const lastItem = data[data.length - 1] as Record<string, unknown>;
    const value = lastItem[sortBy];
    nextCursor = value != null ? String(value) : null;
  }

  return {
    data,
    meta: {nextCursor, hasMore, count: data.length},
  };
}
