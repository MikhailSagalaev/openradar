import { createClassifier } from './classifier/openai.ts';
import { parseTierDelays, type AccessPolicy } from './core/access.ts';
import { leadEvents } from './core/events.ts';
import { loadEnv } from './config.ts';
import { createLogger } from './core/logger.ts';
import type { Classifier, Env, Logger } from './core/types.ts';
import type { Store } from './core/store.ts';
import { createSinkRegistry, type SinkRegistry } from './sinks/index.ts';
import { createSourceRegistry, type SourceRegistry } from './sources/index.ts';
import { MemoryStore } from './store/memory.ts';
import { PostgresStore } from './store/postgres.ts';
import { SimilarIndex } from './pipeline/similar.ts';
import { ServiceMonitor } from './core/services.ts';
import { createKeenableClient, type KeenableClient } from './net/keenable.ts';

export interface Runtime {
  env: Env;
  logger: Logger;
  store: Store;
  sources: SourceRegistry;
  sinks: SinkRegistry;
  classifier?: Classifier;
  fetchImpl: typeof fetch;
  access: AccessPolicy;
  /** Recent-sketch index for merge rule 4 (similar text). */
  similar?: SimilarIndex;
  /** Tracks external services (SubQ, LLM extract, etc.) health and triggers alerts. */
  services?: ServiceMonitor;
  /** Opt-in Keenable search/fetch/monitors client when KEENABLE_API_KEY is configured. */
  keenable?: KeenableClient;
}

export interface RuntimeOverrides {
  store?: Store;
  fetchImpl?: typeof fetch;
}

export async function createRuntime(env: Env = loadEnv(), overrides: RuntimeOverrides = {}): Promise<Runtime> {
  const logger = createLogger(env.RADAR_LOG_LEVEL);
  let store: Store;
  if (overrides.store) {
    store = overrides.store;
    if (store.init) {
      await store.init();
    }
  } else if (env.DATABASE_URL) {
    logger.info('Using PostgreSQL storage engine', { url: env.DATABASE_URL.replace(/:[^:@]+@/, ':***@') });
    const pgStore = new PostgresStore(env.DATABASE_URL, {
      maxConnAgeSec: env.RADAR_PG_CONN_MAX_AGE_SEC,
      maxConnUses: env.RADAR_PG_CONN_MAX_USES,
      webStatementTimeoutMs: env.RADAR_WEB_STATEMENT_TIMEOUT_MS,
      maxPoolSize: env.RADAR_PG_POOL_MAX,
    });
    await pgStore.init();
    store = pgStore;
  } else {
    if (env.NODE_ENV === 'production') {
      throw new Error('FATAL: DATABASE_URL is not configured in production mode.');
    }
    logger.warn('DATABASE_URL is not set. Using in-memory ephemeral store.');
    store = new MemoryStore();
  }
  const sources = createSourceRegistry();
  const sinks = createSinkRegistry(env);
  const classifier = createClassifier(env, logger);
  const similar = new SimilarIndex(store);
  // Deleted leads must not stay merge targets in the in-memory index. Retention
  // cleanup self-heals via the 7-day prune; explicit deletes emit lead.deleted.
  leadEvents.on('lead.deleted', (id: string) => similar.remove(id));

  const fetchImpl = overrides.fetchImpl ?? fetch;
  const keenable = createKeenableClient(env, fetchImpl, logger);

  return {
    env,
    logger,
    store,
    sources,
    sinks,
    classifier,
    fetchImpl,
    access: accessPolicyFromEnv(env),
    similar,
    services: new ServiceMonitor({ env, fetchImpl }),
    keenable,
  };
}

export function accessPolicyFromEnv(env: Env): AccessPolicy {
  return { mode: env.RADAR_MODE ?? 'node', delays: parseTierDelays(env.RADAR_TIER_DELAYS) };
}
