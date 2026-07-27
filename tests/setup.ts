// Runs once per test worker BEFORE any source module is imported (jest
// `setupFiles`). Registers reflect-metadata for tsyringe and loads .env.test
// so lib/config/env can parse process.env. NO infra mocks here (CLAUDE.md §12)
// — mocks live only inside individual unit tests.
import 'reflect-metadata';
import {config} from 'dotenv';
import path from 'path';

process.env.DOTENV_CONFIG_QUIET = 'true';
config({path: path.resolve(__dirname, '../.env.test'), override: true});
