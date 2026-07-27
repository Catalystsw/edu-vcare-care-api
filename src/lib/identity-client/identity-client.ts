import {inject, injectable} from 'tsyringe';
import {env} from '../config/env';
import {TOKENS} from '../di/tokens';
import {AppError} from '../error/AppError';
import type {Logger} from '../logger/logger';
import {addTime, nowSec} from '../../pkg/utils/time';
import type {
  CachedServiceToken,
  IdentityRequestOptions,
  ServiceTokenResponse,
} from './types';

// Resilient client for Identity's internal API (CLAUDE.md §14 + the
// cross-service-integration skill). Responsibilities of this scaffold:
//  - obtain a short-lived scoped service token via client-credentials
//  - cache it in memory until shortly before expiry, refresh proactively
//  - a request() wrapper: 2s timeout, bounded retry/backoff, correlationId
//    propagation, Bearer service token, one refresh-and-retry on 401
// No business calls yet — those land as methods on top of request() later.
@injectable()
export class IdentityClient {
  private readonly baseUrl = env.identity.baseUrl.replace(/\/+$/, '');
  private cachedToken: CachedServiceToken | null = null;

  // Refresh the token this many seconds before its real expiry.
  private static readonly REFRESH_SKEW_SEC = 30;
  private static readonly TIMEOUT_MS = 2000;
  private static readonly DEFAULT_RETRIES = 2;

  constructor(@inject(TOKENS.Logger) private readonly logger: Logger) {}

  // Exchange client credentials for a scoped service token, caching in memory.
  private async getServiceToken(forceRefresh = false): Promise<string> {
    if (!forceRefresh && this.cachedToken && this.cachedToken.expiresAtSec - IdentityClient.REFRESH_SKEW_SEC > nowSec()) {
      return this.cachedToken.token;
    }

    const res = await this.fetchWithTimeout(`${this.baseUrl}/internal/service-tokens`, {
      method: 'POST',
      headers: {'content-type': 'application/json'},
      body: JSON.stringify({
        clientId: env.identity.serviceClientId,
        clientSecret: env.identity.serviceClientSecret,
        grantType: 'client_credentials',
      }),
    });

    if (!res.ok) {
      throw new AppError('IdentityTokenExchangeFailed', 502, `Token exchange returned ${res.status}`);
    }

    const data = (await res.json()) as ServiceTokenResponse;
    const token = data.access_token ?? data.token;
    const expiresIn = data.expires_in ?? data.expiresIn ?? 300;
    if (!token) {
      throw new AppError('IdentityTokenExchangeFailed', 502, 'Token missing in response');
    }

    this.cachedToken = {
      token,
      expiresAtSec: Math.floor(addTime(expiresIn, 's').getTime() / 1000),
    };
    return token;
  }

  // Make an authenticated internal call with timeout + bounded retry/backoff.
  // Returns the parsed JSON body; throws AppError on exhausted failure.
  async request<T = unknown>(options: IdentityRequestOptions): Promise<T> {
    const {method = 'GET', path, body, correlationId, retries = IdentityClient.DEFAULT_RETRIES} = options;
    const url = `${this.baseUrl}${path.startsWith('/') ? '' : '/'}${path}`;

    let attempt = 0;
    let refreshedOnce = false;

    // Total tries = retries + 1.
    while (true) {
      let token: string;
      try {
        token = await this.getServiceToken(refreshedOnce);
      } catch (err) {
        if (attempt < retries) {
          await this.backoff(attempt++);
          continue;
        }
        throw err;
      }

      try {
        const res = await this.fetchWithTimeout(url, {
          method,
          headers: {
            authorization: `Bearer ${token}`,
            'content-type': 'application/json',
            // Propagate the correlation id across the service boundary.
            ...(correlationId ? {'x-correlation-id': correlationId} : {}),
          },
          body: body !== undefined ? JSON.stringify(body) : undefined,
        });

        // Token rejected: refresh once and retry immediately.
        if (res.status === 401 && !refreshedOnce) {
          refreshedOnce = true;
          continue;
        }

        // Retry transient server errors with backoff.
        if (res.status >= 500 && attempt < retries) {
          await this.backoff(attempt++);
          continue;
        }

        if (!res.ok) {
          throw new AppError('IdentityRequestFailed', 502, `Identity ${method} ${path} → ${res.status}`);
        }

        return (await res.json()) as T;
      } catch (err) {
        // Network/timeout error — retry if budget remains.
        if (!(err instanceof AppError) && attempt < retries) {
          this.logger.warn('Identity call transient failure, retrying', {
            path,
            attempt,
            correlationId,
          });
          await this.backoff(attempt++);
          continue;
        }
        throw err instanceof AppError
          ? err
          : new AppError('IdentityUnreachable', 503, `Identity ${method} ${path} failed`);
      }
    }
  }

  private async fetchWithTimeout(url: string, init: RequestInit): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), IdentityClient.TIMEOUT_MS);
    try {
      return await fetch(url, {...init, signal: controller.signal});
    } finally {
      clearTimeout(timer);
    }
  }

  // Exponential backoff with jitter: ~100ms, ~200ms, ~400ms …
  private backoff(attempt: number): Promise<void> {
    const base = 100 * 2 ** attempt;
    const delay = base + Math.floor(Math.random() * 50);
    return new Promise((resolve) => setTimeout(resolve, delay));
  }
}
