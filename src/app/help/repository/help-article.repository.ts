import type {Knex} from 'knex';
import {db} from '../../../lib/knex/knex';
import {HelpArticle} from '../entity/help-article.entity';
import type {Audience} from '../enums';
import {
  HELP_ARTICLE_SORTABLE,
  type HelpArticleCursor,
  type HelpArticleFilter,
  type HelpArticlePageParams,
  type HelpArticlePatch,
  type HelpArticleRow,
  type NewHelpArticle,
  type Page,
} from '../types';

// Explicit projection — NEVER `SELECT *` (CLAUDE.md §5.4, §16). `deleted_at` is a filter-only
// column (every read scopes `deleted_at IS NULL`); it is not projected into the entity.
const HELP_ARTICLE_COLUMNS = [
  'id',
  'public_id',
  'title',
  'body',
  'category',
  'audience',
  'is_published',
  'created_at',
  'updated_at',
] as const;

function toEntity(row: HelpArticleRow): HelpArticle {
  return new HelpArticle({
    id: Number(row.id),
    publicId: row.public_id,
    title: row.title,
    body: row.body,
    category: row.category,
    audience: row.audience as Audience,
    isPublished: row.is_published,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });
}

// Opaque keyset cursor over (sortColumn, id) in the requested order.
function encodeCursor(cursor: HelpArticleCursor): string {
  return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url');
}

function decodeCursor(raw: string): HelpArticleCursor | null {
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as unknown;
    if (
      parsed &&
      typeof parsed === 'object' &&
      typeof (parsed as HelpArticleCursor).v === 'string' &&
      typeof (parsed as HelpArticleCursor).id === 'number'
    ) {
      return parsed as HelpArticleCursor;
    }
  } catch {
    return null;
  }
  return null;
}

// INSERT one article (spec §3.2). Returns the persisted row (with the DB-generated
// public_id / timestamps) mapped to an entity. `is_published` is set explicitly by the
// service (defaulted to false there) — the column has no DB default.
export async function insertHelpArticle(
  data: NewHelpArticle,
  conn: Knex = db,
): Promise<HelpArticle> {
  const [row] = (await conn('help_articles')
    .insert({
      title: data.title,
      body: data.body,
      category: data.category,
      audience: data.audience,
      is_published: data.isPublished,
    })
    .returning([...HELP_ARTICLE_COLUMNS])) as HelpArticleRow[];
  return toEntity(row);
}

// PUBLIC read by public_id — returns the article ONLY if it is published and live
// (spec §3.3, §4.1). Unpublished / soft-deleted / unknown → null (no existence leak).
export async function findPublishedByPublicId(
  publicId: string,
  conn: Knex = db,
): Promise<HelpArticle | null> {
  const row = (await conn('help_articles')
    .select(HELP_ARTICLE_COLUMNS)
    .where('public_id', publicId)
    .where('is_published', true)
    .whereNull('deleted_at')
    .first()) as HelpArticleRow | undefined;
  return row ? toEntity(row) : null;
}

// ADMIN resolution by public_id among LIVE rows (published OR draft), for update/delete
// (spec §3.4, §3.5). Soft-deleted / unknown → null.
export async function findLiveByPublicId(
  publicId: string,
  conn: Knex = db,
): Promise<HelpArticle | null> {
  const row = (await conn('help_articles')
    .select(HELP_ARTICLE_COLUMNS)
    .where('public_id', publicId)
    .whereNull('deleted_at')
    .first()) as HelpArticleRow | undefined;
  return row ? toEntity(row) : null;
}

// Partial update by public_id among LIVE rows; bumps `updated_at` (spec §3.4). Returns the
// updated entity, or null if no live row matched (→ 404 in the service).
export async function updateByPublicId(
  publicId: string,
  patch: HelpArticlePatch,
  conn: Knex = db,
): Promise<HelpArticle | null> {
  const dbPatch: Record<string, unknown> = {updated_at: conn.fn.now()};
  if (patch.title !== undefined) dbPatch.title = patch.title;
  if (patch.body !== undefined) dbPatch.body = patch.body;
  if (patch.category !== undefined) dbPatch.category = patch.category;
  if (patch.audience !== undefined) dbPatch.audience = patch.audience;
  if (patch.isPublished !== undefined) dbPatch.is_published = patch.isPublished;

  const [row] = (await conn('help_articles')
    .where('public_id', publicId)
    .whereNull('deleted_at')
    .update(dbPatch)
    .returning([...HELP_ARTICLE_COLUMNS])) as HelpArticleRow[];
  return row ? toEntity(row) : null;
}

// SOFT-delete by public_id — sets `deleted_at` on a live row (spec §3.5, §4.8). Never a hard
// DELETE. Returns true if a live row was deleted, false if none matched (already deleted /
// unknown → 404 in the service).
export async function softDeleteByPublicId(publicId: string, conn: Knex = db): Promise<boolean> {
  const count = await conn('help_articles')
    .where('public_id', publicId)
    .whereNull('deleted_at')
    .update({deleted_at: conn.fn.now()});
  return count > 0;
}

// PUBLIC cursor-paginated list — ONLY published + live rows (spec §3.1, §4.1), optionally
// narrowed by audience/category equality (index-backed, spec §4.5). Fetches limit+1 to
// compute `hasMore` without a COUNT. `sortBy` is validated against HELP_ARTICLE_SORTABLE
// (never interpolated from raw input); the (sortColumn, id) keyset gives a total order.
export async function listPublished(
  filter: HelpArticleFilter,
  page: HelpArticlePageParams,
  conn: Knex = db,
): Promise<Page<HelpArticle>> {
  // Defensive re-check: the column is only ever one of the allow-listed identifiers.
  const sortColumn = HELP_ARTICLE_SORTABLE.includes(page.sortBy) ? page.sortBy : 'created_at';
  const order: 'asc' | 'desc' = page.sortOrder === 'asc' ? 'asc' : 'desc';

  const query = conn('help_articles')
    .select(HELP_ARTICLE_COLUMNS)
    .where('is_published', true)
    .whereNull('deleted_at');

  if (filter.audience !== undefined) query.where('audience', filter.audience);
  if (filter.category !== undefined) query.where('category', filter.category);

  if (page.cursor) {
    const decoded = decodeCursor(page.cursor);
    if (decoded) {
      // Row-value keyset: everything strictly after the cursor in (sortColumn, id) order.
      const op = order === 'asc' ? '>' : '<';
      query.whereRaw(`(${sortColumn}, id) ${op} (?, ?)`, [decoded.v, decoded.id]);
    }
  }

  query.orderBy(sortColumn, order).orderBy('id', order).limit(page.limit + 1);

  const rows = (await query) as HelpArticleRow[];

  const hasMore = rows.length > page.limit;
  const data = (hasMore ? rows.slice(0, page.limit) : rows).map(toEntity);

  let nextCursor: string | null = null;
  if (hasMore && data.length > 0) {
    const last = data[data.length - 1];
    const v = sortColumn === 'created_at' ? last.createdAt.toISOString() : last.title;
    nextCursor = encodeCursor({v, id: last.id});
  }

  return {data, meta: {nextCursor, hasMore, count: data.length}};
}
