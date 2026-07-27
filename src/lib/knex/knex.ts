import knex from 'knex';
import config from './knexfile';

// Shared connection pool. Repositories accept an optional `conn: Knex = db`
// so a service can compose them inside a transaction (CLAUDE.md §5, §8).
export const db = knex(config);

export async function pingDB(): Promise<void> {
  await db.raw('SELECT 1');
}
