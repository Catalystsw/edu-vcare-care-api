import {db} from '../../src/lib/knex/knex';

// Wipe all data between integration tests so each starts from a known state.
// TRUNCATE (not DROP) keeps the schema and resets identity sequences; CASCADE
// handles FKs. The knex bookkeeping tables are preserved.
export async function truncateAll(): Promise<void> {
  const result = await db.raw<{rows: {tablename: string}[]}>(
    `SELECT tablename FROM pg_tables
       WHERE schemaname = 'public'
         AND tablename NOT IN ('knex_migrations', 'knex_migrations_lock')`,
  );

  const tables = result.rows.map((r) => `"${r.tablename}"`).join(', ');
  if (!tables) return;

  await db.raw(`TRUNCATE TABLE ${tables} RESTART IDENTITY CASCADE`);
}
