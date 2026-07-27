import path from 'path';
import type {Knex} from 'knex';
import {env} from '../config/env';

// Single knex config, driven by DATABASE_URL. Used by both the app pool
// (lib/knex/knex.ts) and the knex CLI (`npm run migrate`, wired via --knexfile).
const config: Knex.Config = {
  client: 'pg',
  connection: env.databaseUrl,
  pool: {min: 2, max: 10},
  migrations: {
    // Raw-SQL migrations live in src/migrations (this file is src/lib/knex).
    directory: path.resolve(__dirname, '../../migrations'),
    extension: 'ts',
    loadExtensions: ['.ts', '.js'],
    tableName: 'knex_migrations',
  },
};

export default config;
