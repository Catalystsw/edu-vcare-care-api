import 'reflect-metadata'; // tsyringe polyfill — global hooks run in their own process, before tests/setup
// Runs once before the whole integration suite, in its own Node process.
// Loads .env.test and migrates the test database to the latest schema.
import {config} from 'dotenv';
import path from 'path';

config({path: path.resolve(__dirname, '../../.env.test')});

export default async function globalSetup(): Promise<void> {
  const {db} = require('../../src/lib/knex/knex');
  await db.migrate.latest();
}
