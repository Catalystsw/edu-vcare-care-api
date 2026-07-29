import 'reflect-metadata'; // tsyringe polyfill — global hooks run in their own process, before tests/setup
// Runs once after the whole integration suite, in its own Node process.
// Closes the knex pool and the redis connection so Jest can exit cleanly.
import {config} from 'dotenv';
import path from 'path';

config({path: path.resolve(__dirname, '../../.env.test')});

export default async function globalTeardown(): Promise<void> {
  const {db} = require('../../src/lib/knex/knex');
  const {redis} = require('../../src/lib/redis/redis');
  await db.destroy();
  redis.disconnect();
}
