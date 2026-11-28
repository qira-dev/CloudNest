import type Database from 'better-sqlite3';
import { makeProviderQueries, type ProviderAccountRow } from '../db/provider-queries.js';
import type { CredentialsStore } from './credentials-store.js';
import { getAdapter } from './registry.js';
import { ProviderError, type DecryptedProviderAppConfig, type ProviderCredentialBundle } from './types.js';

/**
 * Process-wide, per-account deduplicated OAuth token refresher.
 *
 * Why this exists:
 * OAuth access tokens (Google Drive, OneDrive, Dropbox) expire in 1–4 hours.
 * If 16 chunks start concurrently after expiry, calling the provider's token
 * endpoint 16 times in parallel causes rate-limiting and can invalidate
 * rotating refresh tokens.
 *
 * This helper:
 * 1. Deduplicates concurrent refresh attempts per `accountId`.
 * 2. Calls `adapter.ensureValidCredentials(bundle, appConfig)`.
 * 3. Persists any rotated/refreshed bundle back to `CredentialsStore` so
 *    subsequent chunks and requests reuse the fresh token immediately.
 */

const inFlightRefreshes = new Map<string, Promise<ProviderCredentialBundle>>();

function bundleChanged(a: ProviderCredentialBundle, b: ProviderCredentialBundle): boolean {
  if (a === b) return false;
  return JSON.stringify(a) !== JSON.stringify(b);
}

function appConfigFor(
  store: CredentialsStore,
  provider: string,
): DecryptedProviderAppConfig | undefined {
  if (provider === 'mega' || provider === 'pcloud' || provider === 's3') return undefined;
  return store.getConfig(provider)?.config ?? undefined;
}

/**
 * Load a provider account's bundle, refreshing and persisting it once if
 * expired or near expiry. Returns `null` if the account has no stored bundle
 * or no longer exists.
 */
export async function loadValidAccountBundle(
  db: Database.Database,
  store: CredentialsStore,
  accountId: string,
): Promise<{
  row: ProviderAccountRow;
  bundle: ProviderCredentialBundle;
  appConfig: DecryptedProviderAppConfig | undefined;
} | null> {
  const providerQ = makeProviderQueries(db);
  const row = providerQ.getAccount.get(accountId);
  if (!row) return null;
  const bundle = store.loadAccountBundle(row);
  if (!bundle) return null;

  const adapter = getAdapter(row.provider);
  const appConfig = appConfigFor(store, row.provider);
  if (!adapter) return { row, bundle, appConfig };

  // Fast path: non-expiring bundles or OAuth tokens with >2 min remaining.
  const exp = 'accessTokenExpiresAtMs' in bundle ? bundle.accessTokenExpiresAtMs : undefined;
  if (exp === undefined || exp > Date.now() + 120_000) {
    return { row, bundle, appConfig };
  }

  let pending = inFlightRefreshes.get(accountId);
  if (!pending) {
    pending = (async () => {
      try {
        const refreshed = await adapter.ensureValidCredentials(bundle, appConfig);
        if (bundleChanged(bundle, refreshed)) {
          store.saveAccountBundle(row.id, row.provider, refreshed);
        }
        return refreshed;
      } catch (err) {
        if (err instanceof ProviderError && err.safeCode === 'needs_reauth') {
          providerQ.updateStatus.run({
            id: row.id,
            status: 'needs_reauth',
            last_error_code: 'needs_reauth',
            last_error_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          });
        }
        throw err;
      } finally {
        inFlightRefreshes.delete(accountId);
      }
    })();
    inFlightRefreshes.set(accountId, pending);
  }

  const validBundle = await pending;
  return { row, bundle: validBundle, appConfig };
}
