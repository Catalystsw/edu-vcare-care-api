import {container} from 'tsyringe';
import {TOKENS} from './tokens';
import {Logger} from '../logger/logger';
import {IdentityClient} from '../identity-client/identity-client';
import {cacheProvider} from '../cache/init';

// Central DI registration (CLAUDE.md §8). Called once at boot from server.ts.
// Module services/controllers register themselves here as they are added.

// Infrastructure
container.registerSingleton<Logger>(TOKENS.Logger, Logger);
container.registerInstance(TOKENS.CacheProvider, cacheProvider);
container.registerSingleton<IdentityClient>(TOKENS.IdentityClient, IdentityClient);

export {container};
