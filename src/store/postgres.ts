import pg from 'pg';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { recalculateVoteScoreAndStatus } from '../core/rules.ts';
import { matchesOccupationCodes } from '../core/isco.ts';
import { isRemoteLead, normalizeTechTokens, titleForLanguage, type WorkplaceType } from '../core/text.ts';
import { mergeContacts } from '../core/contacts.ts';
import type {
  Contact,
  Lead,
  LeadState,
  LeadStatus,
  LeadType,
  LeadVoteSignal,
  RunRecord,
  SourceConfig,
  SourceHealth,
  SourceKind,
  SourceRecord,
  SourceVisibility,
  Stats,
} from '../core/types.ts';
import type {
  ContactFlag,
  LeadDecision,
  LedgerEntry,
  ObservationRecord,
  ParticipantRecord,
  SignalRecord,
  StoredEvent,
  CreateSourceInput,
  FeedOptions,
  LeadDeliveryRecord,
  ListLeadsOptions,
  SitemapLeadRef,
  Store,
  UpdateSourceInput,
  UpsertGitHubUserInput,
  UserRecord,
  UserVoteResult,
  AdminStats,
  AdminUsersData,
  AgentUsageStats,
  ModelPayDay,
  ApiUsageDim,
  UserTelegramAccountInput,
  UserTelegramAccountRecord,
  UserSourceInput,
  UserSourceRecord,
} from '../core/store.ts';
import { TRUST_MIN_AGREEMENT, TRUST_MIN_CONTROLS, type LeadReview, type ReviewBucket } from '../core/reviews.ts';
import { DECISION_VERSION, disagreement, type LabelledDecision, type ModelDecision } from '../core/decisions.ts';
import type { EmployerRow, EmployerSummary, SourceQualityInput, LeadFactsFill, LeadMoney, LeadSighting, ResearchDailyRow, SourceActivity } from '../core/store.ts';
import type { PageFacts } from '../research/facts.ts';
import { COMPACT_DROP_METADATA_KEYS, lastDays, RESEARCH_TEXT_HEAD, SCORE_DECAY_PER_HOUR } from '../core/store.ts';
import { ARCHIVE_PAGE_SIZE, archiveFileOf, archivedMonthWrittenAt, EXPORT_CLOCK_SLACK_MS, LIFECYCLE_BATCH_SIZE, utcMonthBounds, utcMonthEndsBy, utcMonthOf, writeJsonlGzAtomic } from './archive-file.ts';
import { BROKEN_AFTER, countFailedInRow } from '../core/source-health.ts';
import { FEED_PRIORITY_SQL, FEED_RANK_SCORE_SQL } from '../core/feed-priority.ts';
import type { SourceFlowStats } from '../core/source-health.ts';
import type { SubscriptionRecord } from '../core/subscriptions.ts';
import type { VisaSponsorNote } from '../research/visa-sponsors.ts';

import { normalizeSalary } from '../core/salary.ts';
import { MIN_CONFIDENCE, type ModelFacts } from '../research/model.ts';
import { checkMigrations } from './migrator.ts';
import { guardCheckedOutClient } from './pg-client-guard.ts';

const { Pool } = pg;

export class PostgresStore implements Store {
  private pool: pg.Pool;
  private hasPgSearch: boolean = false;
  /**
   * Connection recycling. A pg_search backend keeps its Tantivy reader caches and the
   * allocator's high-water mark for the life of the connection: one idle backend was
   * measured holding 1.2 GiB RSS after a single heavy search (docs/OPS_BOT_AND_MEMORY.md).
   * Retiring connections by age and use is the only reliable way to hand that memory back.
   * Metadata lives in a WeakMap keyed by the underlying pg client, so it survives the
   * pool's release wrappers and never leaks.
   */
  private connMeta = new WeakMap<object, { born: number; uses: number }>();
  private maxConnAgeMs: number;
  private maxConnUses: number;
  private webStatementTimeoutMs: number;

  constructor(connectionString: string, options: { maxConnAgeSec?: number; maxConnUses?: number; webStatementTimeoutMs?: number; maxPoolSize?: number } = {}) {
    this.maxConnAgeMs = Math.max(0, options.maxConnAgeSec ?? 1800) * 1000;
    this.maxConnUses = Math.max(0, options.maxConnUses ?? 500);
    this.webStatementTimeoutMs = Math.max(0, options.webStatementTimeoutMs ?? 0);
    this.pool = new Pool({
      connectionString,
      max: options.maxPoolSize ?? 25,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 5000,
      // pg-pool's own budgets (pg 8.23+): a connection is retired after maxUses
      // checkouts or maxLifetimeSeconds, whichever comes first — the native path
      // for the recycling this store needs. The WeakMap check in webQuery is the
      // belt to these suspenders (and covers pools built without the options).
      maxUses: this.maxConnUses > 0 ? this.maxConnUses : undefined,
      maxLifetimeSeconds: options.maxConnAgeSec && options.maxConnAgeSec > 0 ? options.maxConnAgeSec : undefined,
    });
    // An idle client whose connection the server (or a network blip) drops emits 'error' on
    // the pool. Without a listener Node treats it as an unhandled 'error' event and crashes the
    // whole process; the pool has already removed the dead client, so logging is all that is
    // needed — the next query opens a fresh connection. This is the documented node-postgres
    // pattern, and it stops the restart loop a dropped idle connection used to cause.
    this.pool.on('error', (err) => {
      console.error('[radar:postgres] idle client error', err.message);
    });
    this.pool.on('connect', (client) => {
      this.connMeta.set(client, { born: Date.now(), uses: 0 });
    });
  }

  /** True when the client has served its budget and must not be reused. */
  private connExpired(client: object): boolean {
    const meta = this.connMeta.get(client);
    if (!meta) return false;
    if (this.maxConnUses > 0 && meta.uses >= this.maxConnUses) return true;
    return this.maxConnAgeMs > 0 && Date.now() - meta.born >= this.maxConnAgeMs;
  }

  /**
   * One web read in its own transaction with SET LOCAL statement_timeout: a runaway BM25
   * query is cancelled alone instead of growing until the OOM-killer picks a victim. SET
   * LOCAL never leaks to the next borrower of a pooled connection. With the timeout off
   * (0) this is a plain query. The connection is retired when its budget is spent.
   */
  private async webQuery<T extends pg.QueryResultRow = any>(query: string, params: unknown[] = []): Promise<pg.QueryResult<T>> {
    const client = await this.pool.connect();
    const unguard = guardCheckedOutClient(client);
    const meta = this.connMeta.get(client);
    if (meta) meta.uses += 1;
    try {
      if (this.webStatementTimeoutMs <= 0) return await client.query<T>(query, params);
      await client.query('BEGIN');
      try {
        await client.query(`SET LOCAL statement_timeout = ${this.webStatementTimeoutMs}`);
        const res = await client.query<T>(query, params);
        await client.query('COMMIT');
        return res;
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      }
    } finally {
      // release(true) destroys the connection instead of pooling it; the pool opens a
      // fresh one on the next query. Errors are logged by the pool's 'error' listener.
      unguard();
      client.release(this.connExpired(client));
    }
  }

  async init(): Promise<void> {
    const { ok, pending } = await checkMigrations(this.pool);
    if (!ok) {
      throw new Error(
        `Database schema is not up to date! Pending migrations: ${pending.join(', ')}. ` +
        `Please run 'radar migrate' before starting the application.`
      );
    }
    await this.detectExtensions();
  }

  private async detectExtensions(): Promise<void> {
    try {
      const res = await this.pool.query(`SELECT 1 FROM pg_extension WHERE extname = 'pg_search'`);
      this.hasPgSearch = (res.rowCount ?? 0) > 0;
    } catch {
      this.hasPgSearch = false;
    }
  }

  private rowToSubscription(r: Record<string, any>): SubscriptionRecord {
    const iso = (value: unknown): string | undefined => (value ? new Date(value as string).toISOString() : undefined);
    return {
      id: r.id,
      userId: Number(r.user_id),
      name: r.name,
      filters: typeof r.filters === 'object' && r.filters !== null ? r.filters : JSON.parse(r.filters || '{}'),
      channel: r.channel,
      target: r.target ?? undefined,
      secret: r.secret ?? undefined,
      paused: Boolean(r.paused),
      cursorAt: new Date(r.cursor_at).toISOString(),
      checkedAt: iso(r.checked_at),
      lastSentAt: iso(r.last_sent_at),
      failures: Number(r.failures) || 0,
      lastError: r.last_error ?? undefined,
      createdAt: new Date(r.created_at).toISOString(),
    };
  }

  async createSubscription(s: SubscriptionRecord): Promise<void> {
    await this.pool.query(
      `INSERT INTO subscriptions (id, user_id, name, filters, channel, target, secret, paused, cursor_at, created_at)
       VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7, $8, $9, $10)`,
      [s.id, s.userId, s.name, JSON.stringify(s.filters), s.channel, s.target ?? null, s.secret ?? null, s.paused, s.cursorAt, s.createdAt],
    );
  }

  async listSubscriptions(userId: number): Promise<SubscriptionRecord[]> {
    const res = await this.pool.query(`SELECT * FROM subscriptions WHERE user_id = $1 ORDER BY created_at`, [userId]);
    return res.rows.map((r) => this.rowToSubscription(r));
  }

  async getSubscription(id: string): Promise<SubscriptionRecord | null> {
    const res = await this.pool.query(`SELECT * FROM subscriptions WHERE id = $1`, [id]);
    return res.rows[0] ? this.rowToSubscription(res.rows[0]) : null;
  }

  async updateSubscription(id: string, patch: Partial<Omit<SubscriptionRecord, 'id' | 'userId' | 'createdAt'>>): Promise<void> {
    const columns: Record<string, string> = {
      name: 'name', filters: 'filters', channel: 'channel', target: 'target', secret: 'secret', paused: 'paused',
      cursorAt: 'cursor_at', checkedAt: 'checked_at', lastSentAt: 'last_sent_at', failures: 'failures', lastError: 'last_error',
    };
    const sets: string[] = [];
    const params: unknown[] = [id];
    for (const [key, value] of Object.entries(patch)) {
      const column = columns[key];
      if (!column) continue;
      params.push(key === 'filters' ? JSON.stringify(value) : value ?? null);
      sets.push(`${column} = $${params.length}${key === 'filters' ? '::jsonb' : ''}`);
    }
    if (!sets.length) return;
    await this.pool.query(`UPDATE subscriptions SET ${sets.join(', ')} WHERE id = $1`, params);
  }

  async deleteSubscription(id: string, userId: number): Promise<boolean> {
    const res = await this.pool.query(`DELETE FROM subscriptions WHERE id = $1 AND user_id = $2`, [id, userId]);
    return (res.rowCount ?? 0) > 0;
  }

  async listActiveSubscriptions(limit: number): Promise<SubscriptionRecord[]> {
    const res = await this.pool.query(
      `SELECT * FROM subscriptions WHERE paused = false ORDER BY created_at ASC LIMIT $1`,
      [limit],
    );
    return res.rows.map((r: any) => this.rowToSubscription(r));
  }

  async listDueSubscriptions(checkedBefore: string, limit: number): Promise<SubscriptionRecord[]> {
    const res = await this.pool.query(
      `SELECT * FROM subscriptions WHERE NOT paused AND (checked_at IS NULL OR checked_at < $1::timestamptz)
       ORDER BY checked_at NULLS FIRST LIMIT $2`,
      [checkedBefore, limit],
    );
    return res.rows.map((r) => this.rowToSubscription(r));
  }

  async setTelegramLinkCode(userId: number, code: string, expiresAt: string): Promise<void> {
    await this.pool.query(
      `INSERT INTO telegram_links (user_id, code, code_expires_at) VALUES ($1, $2, $3)
       ON CONFLICT (user_id) DO UPDATE SET code = EXCLUDED.code, code_expires_at = EXCLUDED.code_expires_at`,
      [userId, code, expiresAt],
    );
  }

  async linkTelegramChat(code: string, chatId: string, now: string): Promise<number | null> {
    const res = await this.pool.query(
      `UPDATE telegram_links SET chat_id = $2, linked_at = $3::timestamptz, code = NULL, code_expires_at = NULL
       WHERE code = $1 AND code_expires_at > $3::timestamptz RETURNING user_id`,
      [code, chatId, now],
    );
    return res.rows[0] ? Number(res.rows[0].user_id) : null;
  }

  async getTelegramChat(userId: number): Promise<string | null> {
    const res = await this.pool.query(`SELECT chat_id FROM telegram_links WHERE user_id = $1`, [userId]);
    return res.rows[0]?.chat_id ?? null;
  }

  async listTelegramLinks(): Promise<Array<{ userId: number; chatId: string; linkedAt: string }>> {
    const res = await this.pool.query(`SELECT user_id, chat_id, linked_at FROM telegram_links WHERE chat_id IS NOT NULL`);
    return res.rows.map((r) => ({ userId: Number(r.user_id), chatId: String(r.chat_id), linkedAt: new Date(r.linked_at ?? 0).toISOString() }));
  }

  async listLedgerNotices(userId: number): Promise<Set<string>> {
    const res = await this.pool.query(`SELECT lead_id, kind FROM ledger_notices WHERE user_id = $1`, [userId]);
    return new Set(res.rows.map((r) => `${r.lead_id}:${r.kind}`));
  }

  async addLedgerNotices(userId: number, entries: Array<{ leadId: string; kind: string }>): Promise<void> {
    if (!entries.length) return;
    await this.pool.query(
      `INSERT INTO ledger_notices (user_id, lead_id, kind)
       SELECT $1, * FROM unnest($2::text[], $3::text[]) ON CONFLICT DO NOTHING`,
      [userId, entries.map((e) => e.leadId), entries.map((e) => e.kind)],
    );
    // Credits count for 30 days; a notice older than 60 can no longer match a ledger entry.
    await this.pool.query(`DELETE FROM ledger_notices WHERE user_id = $1 AND notified_at < now() - interval '60 days'`, [userId]);
  }

  async setAgentToken(userId: number, tokenHash: string): Promise<void> {
    await this.pool.query(
      `INSERT INTO agent_tokens (user_id, token_hash) VALUES ($1, $2)
       ON CONFLICT (user_id) DO UPDATE SET token_hash = EXCLUDED.token_hash, created_at = now(), last_used_at = NULL`,
      [userId, tokenHash],
    );
  }

  async getUserByAgentToken(tokenHash: string): Promise<UserRecord | null> {
    const res = await this.pool.query(
      `UPDATE agent_tokens SET last_used_at = now() WHERE token_hash = $1 RETURNING user_id`,
      [tokenHash],
    );
    if (!res.rows[0]) return null;
    // A banned account loses its agent too.
    const user = await this.pool.query(
      `SELECT id, github_id, handle, role, created_at, github_created_at, public_profile FROM app_users WHERE id = $1 AND banned_at IS NULL`,
      [res.rows[0].user_id],
    );
    return user.rows[0] ? rowToUser(user.rows[0]) : null;
  }

  async hasAgentToken(userId: number): Promise<boolean> {
    const res = await this.pool.query(`SELECT 1 FROM agent_tokens WHERE user_id = $1`, [userId]);
    return (res.rowCount ?? 0) > 0;
  }

  async deleteAgentToken(userId: number): Promise<void> {
    await this.pool.query(`DELETE FROM agent_tokens WHERE user_id = $1`, [userId]);
  }

  async unlinkTelegramChat(chatId: string): Promise<number | null> {
    const res = await this.pool.query(`UPDATE telegram_links SET chat_id = NULL WHERE chat_id = $1 RETURNING user_id`, [chatId]);
    return res.rows[0] ? Number(res.rows[0].user_id) : null;
  }

  private closed = false;

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await this.pool.end();
  }

  async truncate(): Promise<void> {
    await this.pool.query('TRUNCATE TABLE deliveries, runs, leads, sources CASCADE');
  }

  async listSources(): Promise<SourceRecord[]> {
    const res = await this.pool.query(
      `SELECT id, kind, title, enabled, config_json, created_at, updated_at FROM sources ORDER BY created_at ASC`
    );
    return res.rows.map(r => ({
      id: r.id,
      kind: r.kind,
      title: r.title,
      enabled: Boolean(r.enabled),
      config: r.config_json || {},
      createdAt: new Date(r.created_at).toISOString(),
      updatedAt: new Date(r.updated_at).toISOString(),
    }));
  }

  async getSource(id: string): Promise<SourceRecord | null> {
    const res = await this.pool.query(
      `SELECT id, kind, title, enabled, config_json, created_at, updated_at FROM sources WHERE id = $1`,
      [id]
    );
    if (!res.rows[0]) return null;
    const r = res.rows[0];
    return {
      id: r.id,
      kind: r.kind,
      title: r.title,
      enabled: Boolean(r.enabled),
      config: r.config_json || {},
      createdAt: new Date(r.created_at).toISOString(),
      updatedAt: new Date(r.updated_at).toISOString(),
    };
  }

  async createSource(input: CreateSourceInput): Promise<SourceRecord> {
    const id = input.id ?? randomUUID();
    const now = new Date().toISOString();
    const enabled = input.enabled ?? true;
    const config = JSON.stringify(input.config ?? {});

    await this.pool.query(
      `INSERT INTO sources (id, kind, title, enabled, config_json, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7)`,
      [id, input.kind, input.title, enabled, config, now, now]
    );

    return {
      id,
      kind: input.kind,
      title: input.title,
      enabled,
      config: input.config ?? {},
      createdAt: now,
      updatedAt: now,
    };
  }

  async updateSource(id: string, patch: UpdateSourceInput): Promise<SourceRecord | null> {
    const client = await this.pool.connect();
    const unguard = guardCheckedOutClient(client);
    try {
      await client.query('BEGIN');
      const res = await client.query<{
        id: string;
        kind: SourceKind;
        title: string;
        enabled: boolean;
        config_json: unknown;
        created_at: string;
        updated_at: string;
      }>(`SELECT * FROM sources WHERE id = $1 FOR UPDATE`, [id]);

      const current = res.rows[0];
      if (!current) {
        await client.query('ROLLBACK');
        return null;
      }

      const parsedConfig =
        typeof current.config_json === 'string'
          ? JSON.parse(current.config_json)
          : (current.config_json as Record<string, unknown>) ?? {};

      const title = patch.title ?? current.title;
      const enabled = patch.enabled ?? current.enabled;
      // A key the patch names with undefined is removed: a merge of two objects cannot say it
      // otherwise, and the reason a source was switched off has to go when it comes back.
      const newConfig: Record<string, unknown> = { ...parsedConfig };
      for (const [key, value] of Object.entries(patch.config ?? {})) {
        if (value === undefined) delete newConfig[key];
        else newConfig[key] = value;
      }
      const now = new Date().toISOString();

      const updateRes = await client.query<{
        id: string;
        kind: SourceKind;
        title: string;
        enabled: boolean;
        config_json: unknown;
        created_at: string;
        updated_at: string;
      }>(
        `UPDATE sources SET title = $1, enabled = $2, config_json = $3::jsonb, updated_at = $4 WHERE id = $5 RETURNING *`,
        [title, enabled, JSON.stringify(newConfig), now, id],
      );

      await client.query('COMMIT');

      const updated = updateRes.rows[0]!;
      return {
        id: updated.id,
        kind: updated.kind,
        title: updated.title,
        enabled: Boolean(updated.enabled),
        config: (typeof updated.config_json === 'string' ? JSON.parse(updated.config_json) : updated.config_json) as Record<string, unknown>,
        createdAt: new Date(updated.created_at).toISOString(),
        updatedAt: new Date(updated.updated_at).toISOString(),
      };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      unguard();
      client.release();
    }
  }

  async deleteSource(id: string): Promise<boolean> {
    const res = await this.pool.query(`DELETE FROM sources WHERE id = $1`, [id]);
    return (res.rowCount ?? 0) > 0;
  }

  async findLeadByFingerprint(fingerprint: string): Promise<Lead | null> {
    const res = await this.pool.query(`SELECT * FROM leads WHERE fingerprint = $1`, [fingerprint]);
    return res.rows[0] ? this.rowToLead(res.rows[0]) : null;
  }

  async getLead(id: string): Promise<Lead | null> {
    const res = await this.webQuery(`SELECT * FROM leads WHERE id = $1`, [id]);
    return res.rows[0] ? this.rowToLead(res.rows[0]) : null;
  }

  async findRecentByTitleKey(titleKey: string, city: string | undefined, sinceIso: string): Promise<Lead | null> {
    const query = city
      ? `SELECT * FROM leads WHERE title_key = $1::text AND city = $2::text AND created_at >= $3::timestamptz ORDER BY created_at DESC LIMIT 1`
      : `SELECT * FROM leads WHERE title_key = $1::text AND created_at >= $2::timestamptz ORDER BY created_at DESC LIMIT 1`;
    const params = city ? [titleKey, city, sinceIso] : [titleKey, sinceIso];
    const res = await this.pool.query(query, params);
    return res.rows[0] ? this.rowToLead(res.rows[0]) : null;
  }

  async insertLead(lead: Lead): Promise<boolean> {
    const client = await this.pool.connect();
    const unguard = guardCheckedOutClient(client);
    try {
      await client.query('BEGIN');

      const res = await client.query(
        `INSERT INTO leads (
          id, source_id, external_id, url, canonical_url, title, text,
          author, city, budget, currency, category, skills_json, is_remote,
          metadata_json, published_at, fingerprint, title_key, status, score,
          reasons_json, created_at, delivered_at, type,
          votes_up, votes_down, votes_scam, votes_closed, quality_score,
          raw_salary, payment_period, normalized_usd_min, normalized_usd_max,
          minhash_sketch, state, contacts_json,
          source_platform, source_channel, source_channel_title, source_visibility, source_message_id,
          company, company_key, direction, workplace_type, lang, grade
        ) VALUES (
          $1, $2, $3, $4, $5, $6, $7,
          $8, $9, $10, $11, $12, $13::jsonb, $14,
          $15::jsonb, $16, $17, $18, $19, $20,
          $21::jsonb, $22, $23, $24,
          $25, $26, $27, $28, $29,
          $30, $31, $32, $33,
          $34, $35, $36::jsonb,
          $37, $38, $39, $40, $41,
          $42, $43, $44, $45, $46, $47
        ) ON CONFLICT DO NOTHING`,
        [
          lead.id,
          lead.sourceId,
          lead.externalId ?? null,
          lead.url ?? null,
          lead.canonicalUrl ?? null,
          lead.title,
          lead.text,
          lead.author ?? null,
          lead.city ?? null,
          lead.budget ?? null,
          lead.currency ?? 'RUB',
          lead.category ?? null,
          JSON.stringify(lead.skills ?? []),
          isRemoteLead(lead),
          JSON.stringify(lead.metadata ?? {}),
          lead.publishedAt ? new Date(lead.publishedAt) : null,
          lead.fingerprint,
          lead.titleKey,
          lead.status,
          lead.score,
          JSON.stringify(lead.reasons ?? []),
          new Date(lead.createdAt),
          lead.deliveredAt ? new Date(lead.deliveredAt) : null,
          lead.type ?? 'gig',
          lead.votes_up ?? 0,
          lead.votes_down ?? 0,
          lead.votes_scam ?? 0,
          lead.votes_closed ?? 0,
          lead.score,
          lead.rawSalary ?? null,
          lead.paymentPeriod ?? 'fixed',
          lead.normalizedUsdMin ?? null,
          lead.normalizedUsdMax ?? null,
          lead.minhash_sketch ? Buffer.from(lead.minhash_sketch, 'base64url') : null,
          lead.state ?? 'active',
          JSON.stringify(lead.contacts ?? []),
          lead.sourceRef?.platform ?? null,
          lead.sourceRef?.channel ?? null,
          lead.sourceRef?.channelTitle ?? null,
          lead.sourceRef?.visibility ?? null,
          lead.sourceRef?.messageId ?? null,
          lead.company ?? null,
          lead.companyKey ?? null,
          lead.direction ?? null,
          lead.workplaceType ?? (lead.isRemote === true ? 'remote' : lead.isRemote === false ? 'onsite' : null),
          lead.lang ?? (/[А-Яа-яЁё]/.test(titleForLanguage(lead.title)) ? 'ru' : 'en'),
          lead.grade ?? null,
        ]
      );

      const inserted = (res.rowCount ?? 0) > 0;

      if (inserted && lead.contacts?.length) {
        await client.query(
          `INSERT INTO lead_contacts (lead_id, type, value)
           SELECT $1, c->>'type', c->>'value' FROM jsonb_array_elements($2::jsonb) AS c
           ON CONFLICT DO NOTHING`,
          [lead.id, JSON.stringify(lead.contacts)]
        );
      }

      await client.query('COMMIT');
      return inserted;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      unguard();
      client.release();
    }
  }

  async listHashTitledLeads(limit: number): Promise<Lead[]> {
    const res = await this.pool.query(
      `SELECT * FROM leads WHERE title ~ '^\s*#' ORDER BY created_at DESC LIMIT $1`,
      [limit],
    );
    return res.rows.map((r) => this.rowToLead(r));
  }

  async listTitleKeys(afterId: string | null, limit: number): Promise<Array<{ id: string; title: string; titleKey: string }>> {
    const res = await this.pool.query(
      `SELECT id, title, title_key FROM leads WHERE ($1::text IS NULL OR id > $1::text) ORDER BY id LIMIT $2`,
      [afterId, limit],
    );
    return res.rows.map((r) => ({ id: String(r.id), title: String(r.title ?? ''), titleKey: String(r.title_key ?? '') }));
  }

  async listEmployers(options: { limit: number; minPosts: number; query?: string; offset?: number }): Promise<EmployerSummary[]> {
    const res = await this.pool.query(
      `SELECT company_key, mode() WITHIN GROUP (ORDER BY company) AS name, count(*)::int AS active, max(created_at) AS last_at
         FROM leads
        WHERE company_key IS NOT NULL AND type = 'job' AND state = 'active' AND status <> 'rejected'
          AND ($3::text IS NULL OR position(lower($3::text) in lower(company)) > 0)
          -- A placeholder key is not an employer: '/employers/unknown' collected 604
          -- vacancies under the word «unknown» and sat in the sitemap as a real page.
          AND lower(btrim(company_key)) NOT IN (
            'unknown', 'n/a', 'na', 'none', 'null', 'undefined', 'confidential',
            '-', '—', '–', '.', 'other', 'нет', 'без компании', 'без работодателя', 'неизвестно'
          )
        GROUP BY company_key
       HAVING count(*) >= $2
        ORDER BY active DESC, company_key
        LIMIT $1 OFFSET $4`,
      [options.limit, options.minPosts, options.query ?? null, Math.max(0, Math.floor(options.offset ?? 0))],
    );
    return res.rows.map((r) => ({ key: String(r.company_key), name: String(r.name), active: Number(r.active), lastAt: new Date(r.last_at).toISOString() }));
  }

  async listEmployerLeads(key: string, limit: number): Promise<Lead[]> {
    const res = await this.pool.query(
      `SELECT * FROM leads WHERE company_key = $1 AND type = 'job' AND state = 'active' AND status <> 'rejected' ORDER BY created_at DESC LIMIT $2`,
      [key, limit],
    );
    return res.rows.map((r) => this.rowToLead(r));
  }

  async countEmployerLeads(key: string): Promise<number> {
    const res = await this.pool.query(
      `SELECT count(*)::int AS total FROM leads WHERE company_key = $1 AND type = 'job' AND state = 'active' AND status <> 'rejected'`,
      [key],
    );
    return Number(res.rows[0].total);
  }

  async getSourceQuality(days: number): Promise<Map<string, SourceQualityInput>> {
    const since = new Date(Date.now() - days * 86_400_000).toISOString();
    const runs = await this.pool.query(
      `SELECT source_id, count(*)::int AS runs, count(error)::int AS failed, COALESCE(sum(rejected), 0)::int AS rejected
         FROM runs WHERE started_at >= $1::timestamptz GROUP BY source_id`,
      [since],
    );
    const leads = await this.pool.query(
      `SELECT source_id,
              count(*)::int AS inserted,
              count(*) FILTER (WHERE state = 'closed')::int AS closed,
              count(*) FILTER (WHERE type = 'job')::int AS jobs,
              count(*) FILTER (WHERE type = 'job' AND company_key IS NOT NULL)::int AS with_employer,
              count(*) FILTER (WHERE budget IS NOT NULL OR raw_salary IS NOT NULL)::int AS with_pay,
              count(*) FILTER (WHERE length(text) >= 300)::int AS full_text,
              COALESCE(sum(votes_up), 0)::int AS useful,
              COALESCE(sum(votes_down), 0)::int AS junk,
              COALESCE(sum(votes_scam), 0)::int AS scam
         FROM leads WHERE created_at >= $1::timestamptz GROUP BY source_id`,
      [since],
    );
    const byId = new Map(leads.rows.map((r) => [String(r.source_id), r]));
    return new Map(runs.rows.map((r) => {
      const l = byId.get(String(r.source_id));
      return [String(r.source_id), {
        runs: r.runs, failedRuns: r.failed, rejected: r.rejected, inserted: l?.inserted ?? 0, closed: l?.closed ?? 0, jobs: l?.jobs ?? 0,
        withEmployer: l?.with_employer ?? 0, withPay: l?.with_pay ?? 0, fullText: l?.full_text ?? 0,
        useful: l?.useful ?? 0, junk: l?.junk ?? 0, scam: l?.scam ?? 0,
      }];
    }));
  }

  async listLeadsToDecide(limit: number): Promise<Array<{ id: string; title: string; text: string }>> {
    const res = await this.pool.query(
      `SELECT l.id, l.title, l.text FROM leads l
         JOIN sources s ON s.id = l.source_id
         LEFT JOIN model_decisions d ON d.lead_id = l.id AND d.version = $2
        WHERE d.lead_id IS NULL
          AND l.status <> 'rejected'
          AND l.state = 'active'
          AND l.archived_at IS NULL
          AND l.created_at >= now() - interval '14 days'
          AND COALESCE(l.source_visibility, 'public') <> 'private'
          AND COALESCE((s.config_json->>'userTelegram')::boolean, false) = false
        ORDER BY l.created_at DESC LIMIT $1`,
      [limit, DECISION_VERSION],
    );
    return res.rows.map((r) => ({ id: String(r.id), title: String(r.title ?? ''), text: String(r.text ?? '') }));
  }

  async saveModelDecision(d: ModelDecision): Promise<void> {
    await this.pool.query(
      `INSERT INTO model_decisions (lead_id, version, model, kind, kind_confidence, closed, scam, fullness, tokens, decided_at, direction, direction_confidence, remote, grade)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
       ON CONFLICT (lead_id) DO UPDATE SET version = EXCLUDED.version, model = EXCLUDED.model, kind = EXCLUDED.kind,
         kind_confidence = EXCLUDED.kind_confidence, closed = EXCLUDED.closed, scam = EXCLUDED.scam,
         fullness = EXCLUDED.fullness, tokens = EXCLUDED.tokens, decided_at = EXCLUDED.decided_at,
         direction = COALESCE(EXCLUDED.direction, model_decisions.direction),
         direction_confidence = COALESCE(EXCLUDED.direction_confidence, model_decisions.direction_confidence),
         remote = COALESCE(EXCLUDED.remote, model_decisions.remote), grade = COALESCE(EXCLUDED.grade, model_decisions.grade)`,
      [d.leadId, d.version, d.model, d.kind, d.kindConfidence, d.closed, d.scam, d.fullness, d.tokens, d.decidedAt,
       d.direction ?? null, d.directionConfidence ?? null, d.remote ?? null, d.grade ?? null],
    );
  }

  async decisionStats(): Promise<{ total: number; tokens: number; byKind: Record<string, number>; closed: number; scam: number; lastAt?: string }> {
    const totals = await this.pool.query(
      `SELECT count(*)::int AS total, COALESCE(sum(tokens), 0)::bigint AS tokens,
              count(*) FILTER (WHERE closed >= 0.5)::int AS closed, count(*) FILTER (WHERE scam >= 0.5)::int AS scam, max(decided_at) AS last_at
         FROM model_decisions`,
    );
    const kinds = await this.pool.query(`SELECT kind, count(*)::int AS total FROM model_decisions GROUP BY kind`);
    const row = totals.rows[0];
    return {
      total: Number(row.total), tokens: Number(row.tokens), closed: Number(row.closed), scam: Number(row.scam),
      byKind: Object.fromEntries(kinds.rows.map((r) => [String(r.kind), Number(r.total)])),
      lastAt: row.last_at ? new Date(row.last_at).toISOString() : undefined,
    };
  }

  private rowToDecision(r: any): ModelDecision {
    return {
      applied: r.applied ?? undefined,
      leadId: String(r.lead_id),
      version: Number(r.d_version),
      model: String(r.d_model),
      kind: r.d_kind,
      kindConfidence: Number(r.kind_confidence),
      direction: r.direction ?? undefined,
      directionConfidence: r.direction_confidence != null ? Number(r.direction_confidence) : undefined,
      remote: r.remote != null ? Number(r.remote) : undefined,
      grade: r.grade ?? undefined,
      closed: Number(r.d_closed),
      scam: Number(r.d_scam),
      fullness: Number(r.fullness),
      tokens: Number(r.tokens),
      decidedAt: new Date(r.decided_at).toISOString(),
    };
  }

  async listDecisionDisagreements(limit: number): Promise<Array<{ lead: Lead; decision: ModelDecision; reason: string }>> {
    const res = await this.pool.query(
      `SELECT l.*, d.lead_id, d.version AS d_version, d.model AS d_model, d.kind AS d_kind, d.kind_confidence,
              d.closed AS d_closed, d.scam AS d_scam, d.fullness, d.tokens, d.decided_at,
              d.direction, d.direction_confidence, d.remote, d.grade
         FROM model_decisions d JOIN leads l ON l.id = d.lead_id
        WHERE l.state = 'active' AND l.status <> 'rejected'
          AND NOT EXISTS (SELECT 1 FROM lead_labels b WHERE b.lead_id = l.id)
          AND (d.closed >= 0.5 OR d.scam >= 0.5 OR d.kind IN ('other', 'resume')
            OR (d.kind = 'vacancy' AND l.type = 'gig') OR (d.kind = 'order' AND l.type = 'job'))
        ORDER BY d.decided_at DESC LIMIT $1`,
      [limit],
    );
    return res.rows.flatMap((r) => {
      const lead = this.rowToLead(r);
      const decision = this.rowToDecision(r);
      const reason = disagreement(decision, lead);
      return reason ? [{ lead, decision, reason }] : [];
    });
  }

  async listDecisionsToApply(limit: number): Promise<Array<{ decision: ModelDecision; score: number }>> {
    const res = await this.pool.query(
      `SELECT d.lead_id, d.version AS d_version, d.model AS d_model, d.kind AS d_kind, d.kind_confidence,
              d.closed AS d_closed, d.scam AS d_scam, d.fullness, d.tokens, d.decided_at,
              d.direction, d.direction_confidence, d.remote, d.grade, l.score
         FROM model_decisions d JOIN leads l ON l.id = d.lead_id
        WHERE d.applied IS NULL AND NOT d.overruled AND l.state = 'active' AND l.status <> 'rejected'
        ORDER BY d.decided_at DESC LIMIT $1`,
      [limit],
    );
    return res.rows.map((r) => ({ decision: this.rowToDecision(r), score: Number(r.score) || 0 }));
  }

  async markDecisionApplied(leadId: string, applied: string): Promise<void> {
    await this.pool.query(`UPDATE model_decisions SET applied = $2 WHERE lead_id = $1`, [leadId, applied]);
  }

  async applyLeadDirection(leadId: string, direction: string): Promise<void> {
    await this.pool.query(
      `UPDATE leads SET direction = $2
        WHERE id = $1 AND (direction IS NULL OR direction = '' OR direction = 'other')`,
      [leadId, direction],
    );
  }

  async applyLeadGrade(leadId: string, grade: string): Promise<void> {
    await this.pool.query(
      `UPDATE leads SET grade = $2
        WHERE id = $1 AND (grade IS NULL OR grade = '')`,
      [leadId, grade],
    );
  }

  async applyLeadWorkplace(leadId: string, workplaceType: 'remote' | 'hybrid' | 'onsite', isRemote: boolean): Promise<void> {
    await this.pool.query(
      `UPDATE leads SET workplace_type = $2, is_remote = $3
        WHERE id = $1 AND workplace_type IS NULL`,
      [leadId, workplaceType, isRemote],
    );
  }

  /** Writes sure SubQ directions onto leads still stuck on empty/other (catalog backfill). */
  async applyDirectionsFromDecisions(minConfidence = 0.8): Promise<number> {
    // Batched: one giant UPDATE over the whole leads table (2.8 GB, BM25 + HNSW indexes)
    // ran past the role's 120 s statement_timeout and was cancelled hour after hour, so
    // the backfill never finished and the steps after it in maintenance never ran. Each
    // batch is a short PK join; the loop stops when a pass changes nothing.
    let total = 0;
    for (;;) {
      const res = await this.pool.query(
        `WITH batch AS (
           SELECT l.id, d.direction
             FROM leads l
             JOIN model_decisions d ON d.lead_id = l.id
            WHERE NOT COALESCE(d.overruled, false)
              AND d.direction IS NOT NULL AND d.direction <> 'other'
              AND COALESCE(d.direction_confidence, 0) >= $1
              AND (l.direction IS NULL OR l.direction = '' OR l.direction = 'other')
            LIMIT 2000
         )
         UPDATE leads l SET direction = batch.direction
           FROM batch WHERE l.id = batch.id`,
        [minConfidence],
      );
      const n = res.rowCount ?? 0;
      total += n;
      if (n < 2000) break;
    }
    return total;
  }

  /** Writes detected model grades onto active leads still lacking one (catalog backfill in safe 500-row batches with throttling). */
  async backfillRemoteEffective(batchLimit = 5): Promise<number> {
    let total = 0;
    for (let i = 0; i < batchLimit; i++) {
      const res = await this.pool.query(
        `WITH batch AS (
           SELECT id FROM leads WHERE is_remote_effective IS NULL LIMIT 2000
         )
         UPDATE leads l
            SET is_remote_effective = (
              l.is_remote IS TRUE
              OR l.workplace_type = 'remote'
              OR l.city ~* '^(онлайн|удал)'
              OR (COALESCE(l.type, 'gig') <> 'job' AND l.workplace_type IS NULL AND (l.city IS NULL OR btrim(l.city) = ''))
            )
           FROM batch WHERE l.id = batch.id`,
      );
      const n = res.rowCount ?? 0;
      total += n;
      if (n < 2000) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return total;
  }

  async applyGradesFromDecisions(batchLimit = 5): Promise<number> {
    let total = 0;
    for (let i = 0; i < batchLimit; i++) {
      const res = await this.pool.query(
        `WITH batch AS (
           SELECT l.id, d.grade
             FROM leads l
             JOIN model_decisions d ON d.lead_id = l.id
            WHERE NOT COALESCE(d.overruled, false)
              AND d.grade IS NOT NULL
              AND d.grade IN ('intern', 'junior', 'middle', 'senior', 'lead')
              AND (l.grade IS NULL OR l.grade = '')
              AND l.state = 'active' AND l.status <> 'rejected'
            LIMIT 500
         )
         UPDATE leads l SET grade = batch.grade
           FROM batch WHERE l.id = batch.id`,
      );
      const n = res.rowCount ?? 0;
      total += n;
      if (n < 500) break;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    return total;
  }

  async listAppliedDecisions(limit: number): Promise<Array<{ lead: Lead; decision: ModelDecision }>> {
    const res = await this.pool.query(
      `SELECT l.*, d.lead_id, d.version AS d_version, d.model AS d_model, d.kind AS d_kind, d.kind_confidence,
              d.closed AS d_closed, d.scam AS d_scam, d.fullness, d.tokens, d.decided_at,
              d.direction, d.direction_confidence, d.remote, d.grade
         FROM model_decisions d JOIN leads l ON l.id = d.lead_id
        WHERE d.applied IN ('hidden_scam', 'hidden_junk', 'closed') AND NOT d.overruled
        ORDER BY d.decided_at DESC LIMIT $1`,
      [limit],
    );
    return res.rows.map((r) => ({ lead: this.rowToLead(r), decision: this.rowToDecision(r) }));
  }

  async overruleDecision(leadId: string, userId?: number): Promise<void> {
    await this.pool.query(`UPDATE model_decisions SET overruled = TRUE WHERE lead_id = $1`, [leadId]);
    await this.pool.query(`DELETE FROM lead_decisions WHERE lead_id = $1 AND decided_by = 'model'`, [leadId]);
    await this.pool.query(`UPDATE leads SET state = 'active' WHERE id = $1`, [leadId]);
    await this.saveLeadLabel(leadId, 'good', userId);
  }

  async listLeadsToEnrich(limit: number, hosts: string[], shortText: number): Promise<Array<{ id: string; url: string; text: string }>> {
    const res = await this.pool.query(
      `SELECT id, url, text FROM leads
        WHERE type = 'job' AND state = 'active' AND status <> 'rejected' AND url IS NOT NULL
          AND length(text) < $3 AND substring(url from 'https?://(?:www\.)?([^/]+)') = ANY($2)
          AND created_at >= now() - interval '30 days' AND NOT metadata_json ? 'enrichedAt'
        ORDER BY created_at DESC LIMIT $1`,
      [limit, hosts, shortText],
    );
    return res.rows.map((r) => ({ id: String(r.id), url: String(r.url), text: String(r.text ?? '') }));
  }

  async saveLeadEnrichment(id: string, text?: string): Promise<void> {
    await this.pool.query(
      `UPDATE leads SET text = COALESCE($2, text), metadata_json = metadata_json || jsonb_build_object('enrichedAt', now()) WHERE id = $1`,
      [id, text ?? null],
    );
  }

  async saveLeadVisaSponsor(id: string, note: VisaSponsorNote): Promise<void> {
    await this.pool.query(
      `UPDATE leads SET metadata_json = COALESCE(metadata_json, '{}'::jsonb) || jsonb_build_object('visaSponsor', $2::jsonb) WHERE id = $1`,
      [id, JSON.stringify(note)],
    );
  }

  async nextLeadToReview(userId: number, options: { direction?: string; bucket: ReviewBucket }): Promise<Lead | null> {
    const base = `l.state = 'active' AND l.status <> 'rejected'
          AND l.created_at BETWEEN now() - interval '14 days' AND now() - interval '12 hours'
          AND COALESCE(l.source_visibility, 'public') <> 'private'
          AND COALESCE((s.config_json->>'userTelegram')::boolean, false) = false
          AND ($2::text IS NULL OR l.direction = $2)
          AND NOT EXISTS (SELECT 1 FROM lead_reviews r WHERE r.lead_id = l.id AND r.user_id = $1)`;
    const open = `AND (SELECT count(*) FROM lead_reviews r WHERE r.lead_id = l.id AND r.verdict <> 'unsure') < 3`;
    const queries: Record<ReviewBucket, string> = {
      control: `SELECT l.* FROM lead_labels b JOIN leads l ON l.id = b.lead_id JOIN sources s ON s.id = l.source_id
                 WHERE b.verdict <> 'skip' AND ${base} ORDER BY random() LIMIT 1`,
      doubt: `SELECT l.* FROM model_decisions d JOIN leads l ON l.id = d.lead_id JOIN sources s ON s.id = l.source_id
               WHERE (d.kind_confidence < 0.8 OR d.scam BETWEEN 0.2 AND 0.75 OR d.closed BETWEEN 0.2 AND 0.9) AND ${base} ${open} ORDER BY random() LIMIT 1`,
      random: `SELECT l.* FROM leads l JOIN sources s ON s.id = l.source_id WHERE ${base} ${open} ORDER BY random() LIMIT 1`,
    };
    for (const bucket of [options.bucket, 'random'] as ReviewBucket[]) {
      const res = await this.pool.query(queries[bucket], [userId, options.direction ?? null]);
      if (res.rows[0]) return this.rowToLead(res.rows[0]);
    }
    return null;
  }

  async saveLeadReview(r: LeadReview): Promise<void> {
    await this.pool.query(
      `INSERT INTO lead_reviews (lead_id, user_id, verdict, type_fix, direction_fix, issues, note, shown_type, shown_direction, bucket, title_key, source_id, title_snapshot)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
       ON CONFLICT (lead_id, user_id) DO UPDATE SET verdict = EXCLUDED.verdict, type_fix = EXCLUDED.type_fix,
         direction_fix = EXCLUDED.direction_fix, issues = EXCLUDED.issues, note = EXCLUDED.note, reviewed_at = now()`,
      // Snapshots are only written on insert: the first seen title/source is the honest one.
      [r.leadId, r.userId, r.verdict, r.typeFix ?? null, r.directionFix ?? null, r.issues, r.note ?? null, r.shownType ?? null, r.shownDirection ?? null, r.bucket ?? null, r.titleKey ?? null, r.sourceId ?? null, r.titleSnapshot ?? null],
    );
  }

  async deleteLeadReview(leadId: string, userId: number): Promise<void> {
    await this.pool.query(`DELETE FROM lead_reviews WHERE lead_id = $1 AND user_id = $2`, [leadId, userId]);
  }

  async listDirections(): Promise<Array<{ slug: string; total: number }>> {
    const res = await this.pool.query(
      `SELECT direction, count(*)::int AS total FROM leads
        WHERE direction IS NOT NULL AND state = 'active' AND status <> 'rejected' GROUP BY direction ORDER BY total DESC`,
    );
    return res.rows.map((r) => ({ slug: String(r.direction), total: Number(r.total) }));
  }

  async listGrades(): Promise<Array<{ slug: string; total: number }>> {
    const res = await this.pool.query(
      `SELECT grade, count(*)::int AS total FROM leads
        WHERE grade IS NOT NULL AND state = 'active' AND status <> 'rejected' GROUP BY grade ORDER BY total DESC`,
    );
    return res.rows.map((r) => ({ slug: String(r.grade), total: Number(r.total) }));
  }

  async listTopSkills(limit = 40): Promise<Array<{ name: string; total: number }>> {
    const res = await this.pool.query(
      `SELECT s.skill AS name, count(*)::int AS total
       FROM leads, jsonb_array_elements_text(COALESCE(skills_json, '[]'::jsonb)) AS s(skill)
       WHERE state = 'active' AND status <> 'rejected'
       GROUP BY s.skill
       ORDER BY total DESC
       LIMIT $1`,
      [limit],
    );
    return res.rows.map((r) => ({ name: String(r.name), total: Number(r.total) }));
  }

  async listLeadsForDirections(afterId: string | null, limit: number): Promise<Lead[]> {
    const res = await this.pool.query(`SELECT * FROM leads WHERE ($1::text IS NULL OR id > $1::text) ORDER BY id LIMIT $2`, [afterId, limit]);
    return res.rows.map((r) => this.rowToLead(r));
  }

  async setLeadDirection(id: string, direction: string): Promise<void> {
    await this.pool.query(`UPDATE leads SET direction = $2 WHERE id = $1`, [id, direction]);
  }

  async listReviewedLeads(limit: number): Promise<Array<{ lead: Lead; verdicts: string[] }>> {
    // A reader counts until the control posts show they answer at random.
    const res = await this.pool.query(
      `WITH trust AS (
         SELECT r.user_id, count(*) AS controls,
                count(*) FILTER (WHERE (r.verdict = 'ok' AND b.verdict = 'good') OR (r.verdict = 'not_work' AND b.verdict = 'junk')
                  OR (r.verdict = 'suspicious' AND b.verdict = 'scam') OR (r.verdict = 'closed' AND b.verdict = 'closed')) AS agreed
           FROM lead_reviews r JOIN lead_labels b ON b.lead_id = r.lead_id
          WHERE r.verdict <> 'unsure' AND b.verdict <> 'skip' GROUP BY r.user_id
       ), votes AS (
         SELECT r.lead_id, array_agg(r.verdict) AS verdicts
           FROM lead_reviews r LEFT JOIN trust t ON t.user_id = r.user_id
          WHERE r.verdict <> 'unsure' AND (t.controls IS NULL OR t.controls < $2 OR t.agreed::float / t.controls >= $3)
          GROUP BY r.lead_id HAVING count(*) >= 3
       )
       SELECT l.*, v.verdicts FROM votes v JOIN leads l ON l.id = v.lead_id
        WHERE l.state = 'active' AND NOT EXISTS (SELECT 1 FROM lead_labels b WHERE b.lead_id = l.id)
        ORDER BY l.created_at DESC LIMIT $1`,
      [limit, TRUST_MIN_CONTROLS, TRUST_MIN_AGREEMENT],
    );
    return res.rows.map((r) => ({ lead: this.rowToLead(r), verdicts: r.verdicts as string[] }));
  }

  async reviewIssuesBySource(): Promise<Map<string, number>> {
    // Reviews outlive their lead row (migration 040), so the source comes from
    // the snapshot when the lead is already gone.
    const res = await this.pool.query(
      `SELECT COALESCE(l.source_id, r.source_id) AS sid, count(*)::int AS total FROM lead_reviews r LEFT JOIN leads l ON l.id = r.lead_id
        WHERE cardinality(r.issues) > 0 GROUP BY 1`,
    );
    return new Map(res.rows.map((r) => [String(r.sid), Number(r.total)]));
  }

  async listReviewNotes(limit: number): Promise<Array<{ leadId: string; title: string; source: string; issues: string[]; note?: string }>> {
    const res = await this.pool.query(
      `SELECT r.lead_id, r.issues, r.note, COALESCE(l.title, r.title_snapshot) AS title, s.title AS source
         FROM lead_reviews r
         LEFT JOIN leads l ON l.id = r.lead_id
         LEFT JOIN sources s ON s.id = COALESCE(l.source_id, r.source_id)
        WHERE cardinality(r.issues) > 0 OR r.note IS NOT NULL ORDER BY r.reviewed_at DESC LIMIT $1`,
      [limit],
    );
    return res.rows.map((r) => ({ leadId: String(r.lead_id), title: String(r.title ?? ''), source: String(r.source ?? ''), issues: (r.issues as string[]) ?? [], note: r.note ?? undefined }));
  }

  async reviewStats(userId?: number): Promise<{ total: number; reviewers: number; mine: number }> {
    const res = await this.pool.query(
      `SELECT count(*)::int AS total, count(DISTINCT user_id)::int AS reviewers,
              count(*) FILTER (WHERE user_id = $1)::int AS mine FROM lead_reviews WHERE verdict <> 'unsure'`,
      [userId ?? -1],
    );
    return { total: Number(res.rows[0].total), reviewers: Number(res.rows[0].reviewers), mine: Number(res.rows[0].mine) };
  }

  async listLabelledDecisions(): Promise<LabelledDecision[]> {
    const res = await this.pool.query(
      `SELECT b.verdict, l.type, d.kind, d.kind_confidence, d.closed, d.scam
         FROM lead_labels b JOIN model_decisions d ON d.lead_id = b.lead_id JOIN leads l ON l.id = b.lead_id`,
    );
    return res.rows.map((r) => ({ verdict: String(r.verdict), type: r.type ?? undefined, kind: String(r.kind), kindConfidence: Number(r.kind_confidence), closed: Number(r.closed), scam: Number(r.scam) }));
  }

  async nextLeadToLabel(): Promise<Lead | null> {
    // Half the time, where the model is least sure or differs from the node: such a label teaches most.
    if (Math.random() < 0.5) {
      const doubtful = await this.pool.query(
        `SELECT l.* FROM model_decisions d JOIN leads l ON l.id = d.lead_id
          WHERE l.status <> 'rejected' AND NOT EXISTS (SELECT 1 FROM lead_labels b WHERE b.lead_id = l.id)
            AND (d.kind_confidence < 0.8 OR d.closed BETWEEN 0.2 AND 0.8 OR d.kind IN ('other', 'resume')
              OR (d.kind = 'vacancy' AND l.type = 'gig') OR (d.kind = 'order' AND l.type = 'job'))
          ORDER BY random() LIMIT 1`,
      );
      if (doubtful.rows[0]) return this.rowToLead(doubtful.rows[0]);
    }
    const res = await this.pool.query(
      `WITH counted AS (
         SELECT l.source_id, count(b.lead_id) AS done
           FROM leads l LEFT JOIN lead_labels b ON b.lead_id = l.id
          WHERE l.created_at >= now() - interval '30 days' AND l.status <> 'rejected'
          GROUP BY l.source_id
          ORDER BY done, random() LIMIT 1
       )
       SELECT l.* FROM leads l JOIN counted USING (source_id)
        WHERE l.created_at >= now() - interval '30 days' AND l.status <> 'rejected'
          AND NOT EXISTS (SELECT 1 FROM lead_labels b WHERE b.lead_id = l.id)
        ORDER BY random() LIMIT 1`,
    );
    return res.rows[0] ? this.rowToLead(res.rows[0]) : null;
  }

  async saveLeadLabel(id: string, verdict: string, userId?: number, note?: string): Promise<void> {
    await this.pool.query(
      `INSERT INTO lead_labels (lead_id, verdict, labelled_by, note) VALUES ($1, $2, $3, $4)
       ON CONFLICT (lead_id) DO UPDATE SET verdict = EXCLUDED.verdict, labelled_by = EXCLUDED.labelled_by, note = EXCLUDED.note, labelled_at = now()`,
      [id, verdict, userId ?? null, note ?? null],
    );
  }

  async labelStats(): Promise<Record<string, number>> {
    const res = await this.pool.query(`SELECT verdict, count(*)::int AS total FROM lead_labels GROUP BY verdict`);
    return Object.fromEntries(res.rows.map((r) => [String(r.verdict), Number(r.total)]));
  }

  async employerName(key: string): Promise<string | null> {
    const res = await this.pool.query(`SELECT company FROM leads WHERE company_key = $1 LIMIT 1`, [key]);
    return res.rows[0]?.company ?? null;
  }

  async listLeadsForEmployers(afterId: string | null, limit: number): Promise<EmployerRow[]> {
    const res = await this.pool.query(
      `SELECT l.id, l.type, l.author, l.text, l.company, l.company_key, s.kind
         FROM leads l LEFT JOIN sources s ON s.id = l.source_id
        WHERE ($1::text IS NULL OR l.id > $1::text) ORDER BY l.id LIMIT $2`,
      [afterId, limit],
    );
    return res.rows.map((r) => ({
      id: String(r.id), type: String(r.type), author: r.author ?? undefined, text: r.text ?? undefined,
      sourceKind: r.kind ?? undefined, company: r.company ?? undefined, companyKey: r.company_key ?? undefined,
    }));
  }

  async setLeadEmployer(id: string, company: string | undefined, companyKey: string | undefined): Promise<void> {
    await this.pool.query(`UPDATE leads SET company = $2, company_key = $3 WHERE id = $1`, [id, company ?? null, companyKey ?? null]);
  }

  async updateLeadTitleKey(id: string, titleKey: string): Promise<void> {
    await this.pool.query(`UPDATE leads SET title_key = $2 WHERE id = $1`, [id, titleKey]);
  }

  async updateLeadTitle(id: string, title: string, titleKey: string, previousTitle: string): Promise<boolean> {
    const res = await this.pool.query(
      `UPDATE leads SET title = $2, title_key = $3,
         metadata_json = metadata_json || jsonb_build_object('retitle_from', $4::text)
       WHERE id = $1`,
      [id, title, titleKey, previousTitle.slice(0, 200)],
    );
    return (res.rowCount ?? 0) > 0;
  }

  async updateLeadScore(id: string, baseScore: number): Promise<number | undefined> {
    // The row is locked: a vote committed between the read and the write must not be erased.
    const client = await this.pool.connect();
    const unguard = guardCheckedOutClient(client);
    try {
      await client.query('BEGIN');
      const res = await client.query(
        `SELECT status, votes_up, votes_down, votes_scam, votes_closed FROM leads WHERE id = $1 FOR UPDATE`,
        [id],
      );
      const row = res.rows[0];
      if (!row) {
        await client.query('ROLLBACK');
        return undefined;
      }
      const { score } = recalculateVoteScoreAndStatus(row.status as LeadStatus, baseScore, {
        useful: Number(row.votes_up) || 0,
        junk: Number(row.votes_down) || 0,
        scam: Number(row.votes_scam) || 0,
        closed: Number(row.votes_closed) || 0,
      });
      await client.query(`UPDATE leads SET score = $1, quality_score = $2 WHERE id = $3`, [score, baseScore, id]);
      await client.query('COMMIT');
      return score;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      unguard();
      client.release();
    }
  }

  async updateLeadStatus(id: string, status: LeadStatus, deliveredAt?: string, scoreDelta?: number): Promise<void> {
    const client = await this.pool.connect();
    const unguard = guardCheckedOutClient(client);
    try {
      await client.query('BEGIN');
      if (typeof scoreDelta === 'number') {
        await client.query(
          `UPDATE leads SET status = $1, delivered_at = COALESCE($2::timestamptz, delivered_at), score = score + $3 WHERE id = $4`,
          [status, deliveredAt ? new Date(deliveredAt) : null, scoreDelta, id]
        );
      } else {
        await client.query(
          `UPDATE leads SET status = $1, delivered_at = COALESCE($2::timestamptz, delivered_at) WHERE id = $3`,
          [status, deliveredAt ? new Date(deliveredAt) : null, id]
        );
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      unguard();
      client.release();
    }
  }

  async updateLeadStatusAndReasons(id: string, status: LeadStatus, reasons: string[]): Promise<void> {
    await this.pool.query(
      `UPDATE leads SET status = $1, reasons_json = $2::jsonb WHERE id = $3`,
      [status, JSON.stringify(reasons), id],
    );
  }

  async getFlowStats(days: number): Promise<SourceFlowStats[]> {
    const res = await this.pool.query(
      `SELECT s.id, s.title, s.enabled,
         count(*) FILTER (WHERE r.started_at >= now() - ($1 || ' days')::interval) AS recent_runs,
         count(*) FILTER (WHERE r.started_at >= now() - ($1 || ' days')::interval AND r.error IS NOT NULL) AS recent_errors,
         COALESCE(sum(r.inserted) FILTER (WHERE r.started_at >= now() - ($1 || ' days')::interval), 0) AS recent_inserted,
         count(*) FILTER (WHERE r.started_at < now() - ($1 || ' days')::interval) AS prev_runs,
         count(*) FILTER (WHERE r.started_at < now() - ($1 || ' days')::interval AND r.error IS NOT NULL) AS prev_errors,
         COALESCE(sum(r.inserted) FILTER (WHERE r.started_at < now() - ($1 || ' days')::interval), 0) AS prev_inserted
       FROM sources s JOIN runs r ON r.source_id = s.id
       WHERE r.started_at >= now() - ($2 || ' days')::interval
       GROUP BY s.id, s.title, s.enabled`,
      [days, days * 2],
    );
    return res.rows.map((r: any) => ({
      sourceId: r.id,
      title: r.title,
      enabled: r.enabled,
      recent: { runs: Number(r.recent_runs), errors: Number(r.recent_errors), inserted: Number(r.recent_inserted) },
      previous: { runs: Number(r.prev_runs), errors: Number(r.prev_errors), inserted: Number(r.prev_inserted) },
    }));
  }

  async recordVote(
    leadId: string,
    signal: 'useful' | 'junk' | 'scam' | 'closed',
    weight = 1.0,
    subnet?: string,
  ): Promise<{
    votes_up: number;
    votes_down: number;
    votes_scam: number;
    votes_closed: number;
    score: number;
  }> {
    const client = await this.pool.connect();
    const unguard = guardCheckedOutClient(client);
    try {
      await client.query('BEGIN');
      const res = await client.query('SELECT * FROM leads WHERE id = $1 FOR UPDATE', [leadId]);
      const row = res.rows[0];
      if (!row) {
        await client.query('ROLLBACK');
        throw new Error(`Lead not found: ${leadId}`);
      }

      let meta = typeof row.metadata_json === 'object' && row.metadata_json !== null
        ? row.metadata_json
        : JSON.parse(row.metadata_json || '{}');

      // Anti-snipe: single /24 subnet can only strike scam once
      if (signal === 'scam' && subnet) {
        const scamSubnets: string[] = Array.isArray(meta.scam_subnets) ? meta.scam_subnets : [];
        if (scamSubnets.includes(subnet)) {
          await client.query('ROLLBACK');
          return {
            votes_up: Number(row.votes_up) || 0,
            votes_down: Number(row.votes_down) || 0,
            votes_scam: Number(row.votes_scam) || 0,
            votes_closed: Number(row.votes_closed) || 0,
            score: Number(row.score) || 0,
          };
        }
        scamSubnets.push(subnet);
        meta = { ...meta, scam_subnets: scamSubnets };
      }

      const w = typeof weight === 'number' && Number.isFinite(weight) && weight > 0 ? weight : 1.0;
      let votes_up = Number(row.votes_up) || 0;
      let votes_down = Number(row.votes_down) || 0;
      let votes_scam = Number(row.votes_scam) || 0;
      let votes_closed = Number(row.votes_closed) || 0;

      if (signal === 'useful') votes_up += w;
      else if (signal === 'junk') votes_down += w;
      else if (signal === 'scam') votes_scam += w;
      else if (signal === 'closed') votes_closed += w;

      votes_up = Number(votes_up.toFixed(4));
      votes_down = Number(votes_down.toFixed(4));
      votes_scam = Number(votes_scam.toFixed(4));
      votes_closed = Number(votes_closed.toFixed(4));

      const baseScore =
        row.quality_score !== null && row.quality_score !== undefined && Number(row.quality_score) > 0
          ? Number(row.quality_score)
          : Number(row.score) || 0;

      const { score: newScore, status: newStatus } = recalculateVoteScoreAndStatus(
        row.status as LeadStatus,
        baseScore,
        { useful: votes_up, junk: votes_down, scam: votes_scam, closed: votes_closed },
      );

      await client.query(
        `UPDATE leads
         SET votes_up = $1,
             votes_down = $2,
             votes_scam = $3,
             votes_closed = $4,
             score = $5,
             status = $6,
             quality_score = COALESCE(quality_score, $7),
             metadata_json = $8::jsonb
         WHERE id = $9`,
        [votes_up, votes_down, votes_scam, votes_closed, newScore, newStatus, baseScore, JSON.stringify(meta), leadId],
      );

      await client.query('COMMIT');

      return {
        votes_up,
        votes_down,
        votes_scam,
        votes_closed,
        score: newScore,
      };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      unguard();
      client.release();
    }
  }

  async listLeads(options: ListLeadsOptions = {}): Promise<Lead[]> {
    return this.queryLeads(options, false);
  }

  async listLeadsForSitemap(options: { createdAfter?: string; createdBefore?: string; minText?: number; limit?: number } = {}): Promise<SitemapLeadRef[]> {
    const minText = Math.max(0, Math.floor(options.minText ?? 0));
    const limit = Math.max(1, Math.floor(options.limit ?? 50_000));
    const params: unknown[] = [];
    const where = [`l.state = 'active'`, `l.status <> 'rejected'`];
    if (options.createdAfter && options.createdBefore) {
      params.push(options.createdAfter, options.createdBefore);
      where.push(`l.created_at BETWEEN $1::timestamptz AND $2::timestamptz`);
    } else if (options.createdAfter) {
      params.push(options.createdAfter);
      where.push(`l.created_at >= $${params.length}::timestamptz`);
    } else if (options.createdBefore) {
      params.push(options.createdBefore);
      where.push(`l.created_at <= $${params.length}::timestamptz`);
    }
    // Quality columns only. The post body stays in the table: only its length crosses the
    // wire, which is what the substance floor measures, and last_seen is not an edit time.
    // The floor is applied here, not after the rows leave: a cold sitemap build reads the
    // whole window, and 103 463 rows took 5.4 s alone and 8.7 s with eight crawler requests
    // in flight — past the 15 s web timeout, which failed every sitemap route. Filtering in
    // SQL ships 88 722 rows instead of 103 463. `btrim` and not a whitespace regex: the
    // regex cost 26 s over the same window and bought nothing the floor needs.
    if (minText > 0) {
      params.push(minText);
      where.push(`length(btrim(coalesce(l.text, ''))) >= $${params.length}::int`);
    }
    params.push(limit);
    const limitIdx = params.length;
    const res = await this.webQuery(
      `SELECT l.id, l.created_at, l.type, l.state, l.status, l.score,
              l.company, l.author, l.budget, l.skills_json, l.city, l.is_remote, l.workplace_type,
              length(btrim(coalesce(l.text, ''))) AS text_length,
              s.kind AS source_kind,
              CASE WHEN s.kind = 'ats' THEN s.config_json->'companies' ELSE NULL END AS ats_companies
         FROM leads l
         LEFT JOIN sources s ON s.id = l.source_id
        WHERE ${where.join(' AND ')}
        ORDER BY l.created_at DESC
        LIMIT $${limitIdx}::int`,
      params,
    );
    return res.rows.map((r) => ({
      id: String(r.id),
      createdAt: new Date(r.created_at).toISOString(),
      type: r.type === 'job' ? 'job' : 'gig',
      state: (r.state as LeadState) || 'active',
      status: r.status as LeadStatus,
      score: r.score !== null && r.score !== undefined ? Number(r.score) : undefined,
      company: r.company ? String(r.company) : undefined,
      author: r.author ? String(r.author) : undefined,
      budget: r.budget !== null && r.budget !== undefined ? Number(r.budget) : undefined,
      skills: parseJsonArray(r.skills_json).filter((item): item is string => typeof item === 'string'),
      city: r.city ? String(r.city) : undefined,
      isRemote: r.is_remote === null || r.is_remote === undefined ? undefined : Boolean(r.is_remote),
      workplaceType: r.workplace_type ? String(r.workplace_type) : undefined,
      sourceKind: r.source_kind ? String(r.source_kind) : undefined,
      atsCompanies: parseJsonArray(r.ats_companies).filter((item): item is string => typeof item === 'string'),
      textLength: r.text_length !== null && r.text_length !== undefined ? Number(r.text_length) : undefined,
    }));
  }

  async getLeadsForFeed(options: FeedOptions = {}): Promise<Lead[]> {
    if (options.occupationCodes?.length) return this.feedByOccupation(options);
    return this.queryLeads(options, true);
  }

  private async queryLeads(options: FeedOptions, feedOnly: boolean): Promise<Lead[]> {
    const limit = Math.max(1, Math.min(options.limit ?? 50, 5000));
    const { whereClause, params, idx, queryTsIdx } = this.buildLeadFilters(options, feedOnly);
    params.push(limit);
    const order =
      feedOnly && options.after
        ? 'created_at ASC, id ASC'
        : options.sort === 'score'
          // IT, digital and creative work first, then the hot rank with the vacancy handicap.
          // The three expressions together are exactly idx_leads_feed_type_balance_rank
          // (migration 054); changing any of them without the index drops the feed from a
          // sub-millisecond index scan to a 677 ms sort of 300 000 rows.
          ? `(${FEED_PRIORITY_SQL}), (${FEED_RANK_SCORE_SQL}::double precision + EXTRACT(EPOCH FROM (created_at AT TIME ZONE 'UTC')) / ${3600 / SCORE_DECAY_PER_HOUR === 21600 ? '21600.0' : 3600 / SCORE_DECAY_PER_HOUR}) DESC, created_at DESC, id DESC`
          : options.sort === 'budget'
            ? 'COALESCE(normalized_usd_max, normalized_usd_min) DESC NULLS LAST, created_at DESC, id DESC'
              : options.sort === 'relevance' && queryTsIdx !== undefined
                ? (this.hasPgSearch
                    ? `paradedb.score(id) DESC`
                    : `ts_rank_cd('{0.1, 0.2, 0.4, 1.0}', search_vector, websearch_to_tsquery('russian', $${queryTsIdx}) || websearch_to_tsquery('english', $${queryTsIdx})) DESC, created_at DESC, id DESC`)
                : (this.hasPgSearch && queryTsIdx !== undefined ? 'created_at DESC, id COLLATE "C" DESC' : 'created_at DESC, id DESC');
    const offset = Math.max(0, Math.min(Math.floor(options.offset ?? 0), 10_000));
    const query = `SELECT * FROM leads ${whereClause} ORDER BY ${order} LIMIT $${idx}${offset ? ` OFFSET ${offset}` : ''}`;

    const res = await this.webQuery(query, params);
    return res.rows.map((r) => this.rowToLead(r));
  }

  /**
   * Count of matching leads without loading rows: the same filters as the listing above,
   * `SELECT count(*)` in the database. `limit` caps the count like the listing's LIMIT would
   * (foundToday shows «5000+» past the cap); sorting does not change a count, so it is skipped.
   */
  async countLeads(options: FeedOptions & { feedOnly?: boolean } = {}): Promise<number> {
    const limit = Math.max(1, Math.min(options.limit ?? 50, 5000));
    const { whereClause, params, idx } = this.buildLeadFilters(options, options.feedOnly === true);
    const offset = Math.max(0, Math.min(Math.floor(options.offset ?? 0), 10_000));
    const query = `SELECT count(*) AS count FROM (SELECT 1 FROM leads ${whereClause} LIMIT $${idx}${offset ? ` OFFSET ${offset}` : ''}) AS counted`;
    params.push(limit);
    const res = await this.webQuery(query, params);
    return parseInt(res.rows[0]?.count, 10) || 0;
  }

  /** WHERE clause shared by queryLeads and countLeads: one filter implementation, no drift. */
  private buildLeadFilters(options: FeedOptions, feedOnly: boolean): { whereClause: string; params: unknown[]; idx: number; queryTsIdx?: number } {
    const conditions: string[] = [];
    const params: unknown[] = [];
    let idx = 1;
    // Soft archive: hidden leads still live in this table for statistics; the public
    // surface (feed, listing, search, counts) does not see them.
    conditions.push('archived_at IS NULL');

    if (feedOnly) {
      // Leads rejected by the pipeline rules stay with the operator, not in the public feed.
      conditions.push(`state = 'active'`, `status <> 'rejected'`);
      if (options.maxAgeDays) {
        const now = Date.now();
        const jobCutoff = new Date(now - options.maxAgeDays.job * 86_400_000).toISOString();
        const gigCutoff = new Date(now - options.maxAgeDays.gig * 86_400_000).toISOString();
        conditions.push(
          `((type = 'job' AND created_at >= $${idx}::timestamptz) OR (type <> 'job' AND created_at >= $${idx + 1}::timestamptz))`
        );
        params.push(jobCutoff, gigCutoff);
        idx += 2;
      }
      if (options.after) {
        conditions.push(`(created_at, id) > ($${idx}::timestamptz, $${idx + 1})`);
        params.push(options.after.createdAt, options.after.id);
        idx += 2;
      }
    }
    if (options.createdBefore) {
      conditions.push(`created_at <= $${idx++}::timestamptz`);
      params.push(options.createdBefore);
    }
    if (options.status) {
      conditions.push(`status = $${idx++}`);
      params.push(options.status);
    }
    if (options.sourceId) {
      conditions.push(`source_id = $${idx++}`);
      params.push(options.sourceId);
    }
    if (options.type) {
      conditions.push(`type = $${idx++}`);
      params.push(options.type);
    }
    if (typeof options.minBudgetUsd === 'number' && options.minBudgetUsd > 0) {
      conditions.push(`COALESCE(normalized_usd_max, normalized_usd_min) >= $${idx++}`);
      params.push(options.minBudgetUsd);
    }
    if (options.remote) {
      // Remote classification: requires is_remote = true or workplace_type = 'remote',
      // or explicit online city markers, avoiding heavy text regex scanning.
      // Kept as one expression on purpose: migration 049's stored flag was measured on the
      // production node and gave no speedup (the wide BM25 index did, see docs/PARADEDB_RESEARCH_2026-11.md).
      conditions.push(
        `(is_remote = true OR workplace_type = 'remote' OR city ~* '^(онлайн|удал)' OR (COALESCE(type, 'gig') <> 'job' AND workplace_type IS NULL AND (city IS NULL OR btrim(city) = '')))`,
      );
    }
    if (options.workplaceType) {
      conditions.push(`workplace_type = $${idx++}`);
      params.push(options.workplaceType);
    }
    if (options.skill && options.skill.trim()) {
      conditions.push(
        `lead_skills_lower(skills_json) @> ARRAY[lower($${idx++})]`,
      );
      params.push(options.skill.trim());
    }
    if (options.skillsAny?.length) {
      conditions.push(
        `lead_skills_lower(skills_json) && $${idx++}::text[]`,
      );
      params.push(options.skillsAny.map((skill) => skill.toLowerCase()));
    }
    if (options.language) {
      conditions.push(`lang = $${idx++}`);
      params.push(options.language);
    }
    if (options.createdAfter) {
      conditions.push(`created_at >= $${idx++}::timestamptz`);
      params.push(options.createdAfter);
    }
    if (options.publishedAfter) {
      // Same expression as idx_leads_published (migration 020), so the index serves the filter.
      conditions.push(`COALESCE(published_at, created_at) >= $${idx++}::timestamptz`);
      params.push(options.publishedAfter);
    }
    if (options.directionsAny?.length) {
      conditions.push(`direction = ANY($${idx++}::text[])`);
      params.push(options.directionsAny);
    }
    if (options.grade) {
      conditions.push(`grade = $${idx++}`);
      params.push(options.grade);
    }
    let queryTsIdx: number | undefined;
    if (options.query && options.query.trim().length > 0) {
      const trimmed = options.query.trim();
      const normQuery = normalizeTechTokens(trimmed);
      // ILIKE wildcards in user input are literal characters, not patterns.
      const like = `%${trimmed.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
      if (trimmed.length >= 2) {
        queryTsIdx = idx;
        if (this.hasPgSearch) {
          conditions.push(`leads @@@ paradedb.parse($${idx}, lenient => true)`);
          params.push(trimmed);
        } else {
          conditions.push(`search_vector @@ (websearch_to_tsquery('russian', $${idx}) || websearch_to_tsquery('english', $${idx}))`);
          params.push(normQuery);
        }
        idx++;
      } else {
        conditions.push(`(
          title ILIKE $${idx} OR
          text ILIKE $${idx} OR
          city ILIKE $${idx} OR
          category ILIKE $${idx} OR
          title_key ILIKE $${idx} OR
          skills_json::text ILIKE $${idx}
        )`);
        params.push(like);
        idx++;
      }
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    return { whereClause, params, idx, queryTsIdx };
  }

  async getAdminStats(days = 14): Promise<AdminStats> {
    const one = async (sql: string): Promise<number[]> => {
      const row = (await this.pool.query(sql)).rows[0] ?? {};
      return Object.values(row).map((v) => Number(v) || 0);
    };
    const [daily, sources, users, votes, participants, observations] = await Promise.all([
      this.pool.query(
        `SELECT to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day,
                COUNT(*) FILTER (WHERE type = 'gig' AND status <> 'rejected') AS gigs,
                COUNT(*) FILTER (WHERE type = 'job' AND status <> 'rejected') AS jobs,
                COUNT(*) FILTER (WHERE status = 'rejected') AS rejected
         FROM leads WHERE created_at >= date_trunc('day', NOW() AT TIME ZONE 'UTC') - make_interval(days => $1)
         GROUP BY 1`,
        [days - 1],
      ),
      this.pool.query(
        `SELECT s.id, s.title, s.enabled,
                COUNT(l.id) FILTER (WHERE l.status <> 'rejected') AS inserted,
                COUNT(l.id) FILTER (WHERE l.status = 'rejected') AS rejected
         FROM sources s LEFT JOIN leads l ON l.source_id = s.id AND l.created_at > NOW() - INTERVAL '7 days'
         GROUP BY s.id, s.title, s.enabled ORDER BY inserted DESC, s.title`,
      ),
      one(`SELECT COUNT(*) AS total, COUNT(*) FILTER (WHERE created_at > NOW() - INTERVAL '7 days') AS new_7d FROM app_users`),
      one(`SELECT COUNT(*) AS total, COUNT(*) FILTER (WHERE created_at > NOW() - INTERVAL '7 days') AS new_7d FROM lead_votes`),
      one(`SELECT COUNT(*) FROM participants`),
      one(`SELECT COUNT(*) FROM observations WHERE received_at > NOW() - INTERVAL '7 days'`),
    ]);
    const byDay = new Map(daily.rows.map((r) => [r.day as string, r]));
    return {
      days: lastDays(days).map((day) => {
        const r = byDay.get(day);
        return { day, gigs: Number(r?.gigs) || 0, jobs: Number(r?.jobs) || 0, rejected: Number(r?.rejected) || 0 };
      }),
      sources: sources.rows.map((r) => ({
        sourceId: r.id,
        title: r.title,
        enabled: r.enabled,
        inserted7d: Number(r.inserted) || 0,
        rejected7d: Number(r.rejected) || 0,
      })),
      users: users[0] ?? 0,
      usersNew7d: users[1] ?? 0,
      votes: votes[0] ?? 0,
      votes7d: votes[1] ?? 0,
      participants: participants[0] ?? 0,
      observations7d: observations[0] ?? 0,
    };
  }

  async adminUsersOverview(): Promise<AdminUsersData> {
    const totals = await this.pool.query(
      `SELECT (SELECT COUNT(*) FROM app_users) AS users,
              (SELECT COUNT(*) FROM app_users WHERE created_at > NOW() - INTERVAL '30 days') AS new30d,
              (SELECT COUNT(*) FROM sessions WHERE expires_at > NOW()) AS sessions,
              (SELECT COUNT(DISTINCT user_id) FROM lead_reviews) AS reviewers,
              (SELECT COUNT(DISTINCT user_id) FROM lead_votes) AS voters,
              (SELECT COUNT(*) FROM deliveries WHERE created_at > NOW() - INTERVAL '7 days') AS deliveries7d`,
    );
    const t = totals.rows[0] ?? {};
    const users = await this.pool.query(
      `SELECT u.id, u.handle, u.role, u.reputation, u.created_at, (u.banned_at IS NOT NULL) AS banned,
              (SELECT COUNT(*) FROM lead_votes v WHERE v.user_id = u.id) AS votes,
              (SELECT COUNT(*) FROM lead_reviews r WHERE r.user_id = u.id) AS reviews,
              (SELECT COUNT(*) FROM lead_labels b WHERE b.labelled_by = u.id) AS labels
         FROM app_users u ORDER BY u.created_at DESC, u.id DESC LIMIT 100`,
    );
    const subs = await this.pool.query(
      `SELECT id, name, channel, paused, last_sent_at FROM subscriptions ORDER BY created_at DESC`,
    );
    return {
      totals: {
        users: Number(t.users) || 0,
        new30d: Number(t.new30d) || 0,
        sessions: Number(t.sessions) || 0,
        reviewers: Number(t.reviewers) || 0,
        voters: Number(t.voters) || 0,
        deliveries7d: Number(t.deliveries7d) || 0,
      },
      users: users.rows.map((r) => ({
        id: Number(r.id),
        handle: String(r.handle ?? ''),
        role: String(r.role ?? ''),
        reputation: r.reputation === null ? null : Number(r.reputation),
        createdAt: r.created_at ? new Date(r.created_at).toISOString() : undefined,
        banned: Boolean(r.banned),
        votes: Number(r.votes) || 0,
        reviews: Number(r.reviews) || 0,
        labels: Number(r.labels) || 0,
      })),
      subscriptions: subs.rows.map((r) => ({
        id: String(r.id ?? ''),
        name: String(r.name ?? ''),
        channel: String(r.channel ?? ''),
        paused: Boolean(r.paused),
        lastSentAt: r.last_sent_at ? new Date(r.last_sent_at).toISOString() : undefined,
      })),
    };
  }

  async modelPayStats(days = 14): Promise<ModelPayDay[]> {
    const window = lastDays(days);
    const res = await this.pool.query(
      `SELECT created_at::date::text AS day,
              COUNT(*) AS leads,
              COUNT(*) FILTER (WHERE metadata_json->'model'->'facts' IS NOT NULL) AS with_facts,
              COUNT(*) FILTER (WHERE metadata_json->'model'->'facts'->>'payMin' IS NOT NULL
                                OR metadata_json->'model'->'facts'->>'payMax' IS NOT NULL) AS with_pay
         FROM leads
        WHERE created_at >= $1::timestamptz AND status <> 'rejected'
        GROUP BY 1`,
      [`${window[0]}T00:00:00Z`],
    );
    const num = (v: unknown): number => parseInt(String(v ?? '0'), 10) || 0;
    const byDay = new Map(res.rows.map((r) => [String(r.day), { leads: num(r.leads), withFacts: num(r.with_facts), withPay: num(r.with_pay) }]));
    return window.map((day) => ({ day, ...(byDay.get(day) ?? { leads: 0, withFacts: 0, withPay: 0 }) }));
  }

  async bumpApiUsage(dim: ApiUsageDim, calls = 1): Promise<void> {
    await this.pool.query(
      `INSERT INTO api_usage_daily (day, surface, detail, tier, client, via, calls)
       VALUES ($1::date, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (day, surface, detail, tier, client, via)
       DO UPDATE SET calls = api_usage_daily.calls + EXCLUDED.calls`,
      [dim.day, dim.surface, dim.detail, dim.tier, dim.client, dim.via, calls],
    );
  }

  async touchTokenDay(userId: number, day = new Date().toISOString().slice(0, 10)): Promise<void> {
    await this.pool.query(
      `INSERT INTO api_token_days (day, user_id) VALUES ($1::date, $2) ON CONFLICT DO NOTHING`,
      [day, userId],
    );
  }

  async agentUsageStats(days = 14): Promise<AgentUsageStats> {
    const window = lastDays(days);
    const since = window[0]!;
    const num = (v: unknown): number => parseInt(String(v ?? '0'), 10) || 0;
    const [byDay, details, tokens, via, clients] = await Promise.all([
      this.pool.query(
        `SELECT day::text, surface, SUM(calls) AS calls FROM api_usage_daily WHERE day >= $1::date GROUP BY 1, 2`,
        [since],
      ),
      this.pool.query(
        `SELECT surface, detail, SUM(calls) AS calls FROM api_usage_daily WHERE day >= $1::date
         GROUP BY 1, 2 ORDER BY 3 DESC LIMIT 12`,
        [since],
      ),
      this.pool.query(
        `SELECT day::text, COUNT(*) AS active FROM api_token_days WHERE day >= $1::date GROUP BY 1`,
        [since],
      ),
      this.pool.query(
        `SELECT via, SUM(calls) AS calls FROM api_usage_daily WHERE day >= $1::date GROUP BY 1 ORDER BY 2 DESC LIMIT 12`,
        [since],
      ),
      this.pool.query(
        `SELECT client, SUM(calls) AS calls FROM api_usage_daily WHERE day >= $1::date GROUP BY 1 ORDER BY 2 DESC LIMIT 12`,
        [since],
      ),
    ]);
    const dayCell = new Map(byDay.rows.map((r) => [`${r.day}:${r.surface}`, num(r.calls)]));
    const tokenCell = new Map(tokens.rows.map((r) => [String(r.day), num(r.active)]));
    return {
      days: window.map((day) => ({
        day,
        api: dayCell.get(`${day}:api`) ?? 0,
        mcp: dayCell.get(`${day}:mcp`) ?? 0,
        research: dayCell.get(`${day}:research`) ?? 0,
      })),
      details: details.rows.map((r) => ({ surface: String(r.surface), detail: String(r.detail), calls: num(r.calls) })),
      tokens: window.map((day) => ({ day, active: tokenCell.get(day) ?? 0 })),
      via: via.rows.map((r) => ({ via: String(r.via) || 'direct', calls: num(r.calls) })),
      clients: clients.rows.map((r) => ({ client: String(r.client), calls: num(r.calls) })),
    };
  }

  async getStats(): Promise<Stats> {
    const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();

    // Two queries instead of seven: one pass over each table with FILTER aggregates gives
    // exactly the same numbers the seven separate COUNT(*) queries did, at a fraction of the
    // I/O — /health calls this on every Docker probe.
    const [sourcesRes, leadsRes] = await Promise.all([
      this.pool.query(
        `SELECT COUNT(*) AS sources,
                COUNT(*) FILTER (WHERE enabled = TRUE) AS enabled_sources
         FROM sources`,
      ),
      this.pool.query(
        `SELECT COUNT(*) AS leads,
                COUNT(*) FILTER (WHERE status = 'new') AS new_leads,
                COUNT(*) FILTER (WHERE status = 'delivered') AS delivered_leads,
                COUNT(*) FILTER (WHERE status = 'rejected') AS rejected_leads,
                COUNT(*) FILTER (WHERE created_at >= $1::timestamptz) AS last24h
         FROM leads`,
        [since],
      ),
    ]);
    const num = (v: unknown): number => parseInt(String(v ?? '0'), 10) || 0;
    const s = sourcesRes.rows[0] ?? {};
    const l = leadsRes.rows[0] ?? {};
    return {
      sources: num(s.sources),
      enabledSources: num(s.enabled_sources),
      leads: num(l.leads),
      newLeads: num(l.new_leads),
      deliveredLeads: num(l.delivered_leads),
      rejectedLeads: num(l.rejected_leads),
      last24h: num(l.last24h),
    };
  }

  async getSourceHealth(): Promise<SourceHealth[]> {
    const since24h = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
    const since7d = new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString();

    const [sources, aggregateRes, lastRunsRes, recentRes] = await Promise.all([
      this.listSources(),
      this.pool.query(
        `SELECT source_id,
                COALESCE(SUM(found), 0) AS found,
                COALESCE(SUM(inserted), 0) AS inserted,
                COALESCE(SUM(duplicates), 0) AS duplicates,
                COALESCE(SUM(rejected), 0) AS rejected,
                COALESCE(SUM(delivered), 0) AS delivered,
                COALESCE(SUM(CASE WHEN error IS NOT NULL THEN 1 ELSE 0 END), 0) AS errors,
                COUNT(*) AS runs
         FROM runs
         WHERE started_at >= $1::timestamptz
         GROUP BY source_id`,
        [since24h]
      ),
      this.pool.query(
        `SELECT r.* FROM sources s
         CROSS JOIN LATERAL (
           SELECT * FROM runs
           WHERE source_id = s.id
           ORDER BY started_at DESC
           LIMIT 1
         ) r`
      ),
      // The newest BROKEN_AFTER runs of each source, to tell one failed poll from a broken source.
      // Using LATERAL with index idx_runs_source_started avoids heavy window function and temp-file disk writes.
      this.pool.query(
        `SELECT r.source_id, r.error FROM sources s
         CROSS JOIN LATERAL (
           SELECT source_id, error, started_at FROM runs
           WHERE source_id = s.id AND started_at >= $1::timestamptz
           ORDER BY started_at DESC
           LIMIT $2
         ) r ORDER BY r.source_id, r.started_at DESC`,
        [since7d, BROKEN_AFTER]
      ),
    ]);

    const aggregate = new Map(aggregateRes.rows.map(r => [r.source_id, r]));
    const lastBySource = new Map(lastRunsRes.rows.map(r => [r.source_id, this.rowToRun(r)]));

    const recentBySource = new Map<string, Array<{ error?: string }>>();
    for (const r of recentRes.rows) {
      const list = recentBySource.get(r.source_id) ?? [];
      list.push({ error: r.error ?? undefined });
      recentBySource.set(r.source_id, list);
    }

    return sources.map((source) => {
      const row = aggregate.get(source.id);
      const runs = parseInt(row?.runs, 10) || 0;
      const errors = parseInt(row?.errors, 10) || 0;
      return {
        source,
        lastRun: lastBySource.get(source.id),
        last24h: {
          found: parseInt(row?.found, 10) || 0,
          inserted: parseInt(row?.inserted, 10) || 0,
          duplicates: parseInt(row?.duplicates, 10) || 0,
          rejected: parseInt(row?.rejected, 10) || 0,
          delivered: parseInt(row?.delivered, 10) || 0,
          errors,
          runs,
        },
        successRate: runs === 0 ? 0 : Math.round(((runs - errors) / runs) * 100),
        failedInRow: countFailedInRow(recentBySource.get(source.id) ?? []),
      };
    });
  }

  async salaryMedians(createdAfter: string, floorUsd: number, minSample: number): Promise<Map<string, number>> {
    // The role key is salaryRoleKey(): the category, else the first skill, lower-cased.
    const res = await this.pool.query(
      `WITH pay AS (
         SELECT lower(trim(COALESCE(NULLIF(trim(category), ''), skills_json->>0))) AS role,
                COALESCE(normalized_usd_max, normalized_usd_min)::float8 AS usd
         FROM leads
         WHERE type = 'job' AND status <> 'rejected' AND state = 'active' AND created_at >= $1::timestamptz
           AND COALESCE(payment_period, 'monthly') = 'monthly'
           AND COALESCE(normalized_usd_max, normalized_usd_min) >= $2::float8
       )
       SELECT '*' AS role, percentile_cont(0.5) WITHIN GROUP (ORDER BY usd) AS median, COUNT(*) AS n FROM pay
       UNION ALL
       SELECT role, percentile_cont(0.5) WITHIN GROUP (ORDER BY usd), COUNT(*) FROM pay
       WHERE role IS NOT NULL AND role <> '' GROUP BY role`,
      [createdAfter, floorUsd],
    );
    const medians = new Map<string, number>();
    for (const row of res.rows) {
      if (Number(row.n) >= minSample && row.median !== null) medians.set(String(row.role), Number(row.median));
    }
    return medians;
  }

  async recordDelivery(leadId: string, sink: string, status: 'sent' | 'failed', error?: string): Promise<void> {
    await this.pool.query(
      `INSERT INTO deliveries (id, lead_id, sink, status, error)
       VALUES ($1, $2, $3, $4, $5)`,
      [randomUUID(), leadId, sink, status, error ?? null]
    );
  }

  async recordRun(run: RunRecord): Promise<void> {
    await this.pool.query(
      `INSERT INTO runs (id, source_id, started_at, finished_at, found, inserted, duplicates, rejected, delivered, error)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [
        run.id,
        run.sourceId,
        new Date(run.startedAt),
        run.finishedAt ? new Date(run.finishedAt) : null,
        run.found,
        run.inserted,
        run.duplicates,
        run.rejected,
        run.delivered,
        run.error ?? null,
      ]
    );
  }

  async listRuns(limit = 20, sourceId?: string): Promise<RunRecord[]> {
    const query = sourceId
      ? `SELECT * FROM runs WHERE source_id = $1 ORDER BY started_at DESC LIMIT $2`
      : `SELECT * FROM runs ORDER BY started_at DESC LIMIT $1`;
    const params = sourceId ? [sourceId, limit] : [limit];
    const res = await this.pool.query(query, params);

    return res.rows.map(r => this.rowToRun(r));
  }

  private rowToRun(r: any): RunRecord {
    return {
      id: r.id,
      sourceId: r.source_id,
      startedAt: new Date(r.started_at).toISOString(),
      finishedAt: r.finished_at ? new Date(r.finished_at).toISOString() : undefined,
      found: parseInt(r.found, 10) || 0,
      inserted: parseInt(r.inserted, 10) || 0,
      duplicates: parseInt(r.duplicates, 10) || 0,
      rejected: parseInt(r.rejected, 10) || 0,
      delivered: parseInt(r.delivered, 10) || 0,
      error: r.error || undefined,
    };
  }

  private rowToLead(r: any): Lead {
    return {
      id: r.id,
      sourceId: r.source_id,
      externalId: r.external_id || undefined,
      url: r.url || undefined,
      canonicalUrl: r.canonical_url || undefined,
      title: r.title,
      text: r.text,
      author: r.author || undefined,
      city: r.city || undefined,
      budget: r.budget !== null ? Number(r.budget) : undefined,
      currency: r.currency || 'RUB',
      category: r.category || undefined,
      skills: Array.isArray(r.skills_json) ? r.skills_json : (typeof r.skills_json === 'string' ? JSON.parse(r.skills_json) : []),
      isRemote: r.is_remote !== null ? Boolean(r.is_remote) : (r.workplace_type === 'remote'),
      workplaceType: (r.workplace_type as WorkplaceType) || (r.is_remote ? 'remote' : 'onsite'),
      lang: (r.lang?.trim() as 'ru' | 'en') || (/[А-Яа-яЁё]/.test(titleForLanguage(r.title)) ? 'ru' : 'en'),
      metadata: typeof r.metadata_json === 'object' && r.metadata_json !== null ? r.metadata_json : JSON.parse(r.metadata_json || '{}'),
      publishedAt: r.published_at ? new Date(r.published_at).toISOString() : undefined,
      fingerprint: r.fingerprint,
      titleKey: r.title_key,
      status: r.status as LeadStatus,
      score: r.score,
      reasons: Array.isArray(r.reasons_json) ? r.reasons_json : JSON.parse(r.reasons_json || '[]'),
      createdAt: new Date(r.created_at).toISOString(),
      archivedAt: r.archived_at ? new Date(r.archived_at).toISOString() : undefined,
      compactedAt: r.compacted_at ? new Date(r.compacted_at).toISOString() : undefined,
      deliveredAt: r.delivered_at ? new Date(r.delivered_at).toISOString() : undefined,
      type: r.type === 'job' ? 'job' : 'gig',
      rawSalary: r.raw_salary || undefined,
      paymentPeriod: r.payment_period || undefined,
      normalizedUsdMin: r.normalized_usd_min !== null && r.normalized_usd_min !== undefined ? Number(r.normalized_usd_min) : undefined,
      normalizedUsdMax: r.normalized_usd_max !== null && r.normalized_usd_max !== undefined ? Number(r.normalized_usd_max) : undefined,
      votes_up: r.votes_up !== null && r.votes_up !== undefined ? Number(r.votes_up) : 0,
      votes_down: r.votes_down !== null && r.votes_down !== undefined ? Number(r.votes_down) : 0,
      votes_scam: r.votes_scam !== null && r.votes_scam !== undefined ? Number(r.votes_scam) : 0,
      votes_closed: r.votes_closed !== null && r.votes_closed !== undefined ? Number(r.votes_closed) : 0,
      minhash_sketch: r.minhash_sketch
        ? (Buffer.isBuffer(r.minhash_sketch)
            ? r.minhash_sketch.toString('base64url')
            : String(r.minhash_sketch))
        : undefined,
      state: (r.state as LeadState) || 'active',
      confirmedAt: r.confirmed_at ? new Date(r.confirmed_at).toISOString() : undefined,
      company: r.company ?? undefined,
      companyKey: r.company_key ?? undefined,
      direction: r.direction ?? undefined,
      grade: r.grade ?? undefined,
      contacts: parseJsonArray(r.contacts_json),
      sourceRef: r.source_platform && r.source_channel
        ? {
            platform: r.source_platform,
            channel: r.source_channel,
            channelTitle: r.source_channel_title || undefined,
            visibility: (r.source_visibility as SourceVisibility) || 'public',
            messageId: r.source_message_id || undefined,
          }
        : undefined,
    };
  }

  async mergeLeadContacts(leadId: string, contacts: Contact[]): Promise<void> {
    if (!contacts.length) return;
    const client = await this.pool.connect();
    const unguard = guardCheckedOutClient(client);
    try {
      await client.query('BEGIN');
      const res = await client.query(`SELECT contacts_json FROM leads WHERE id = $1 FOR UPDATE`, [leadId]);
      if (!res.rows[0]) {
        await client.query('ROLLBACK');
        return;
      }
      const merged = mergeContacts(parseJsonArray(res.rows[0].contacts_json), contacts);
      await client.query(`UPDATE leads SET contacts_json = $2::jsonb WHERE id = $1`, [leadId, JSON.stringify(merged)]);
      await client.query(
        `INSERT INTO lead_contacts (lead_id, type, value)
         SELECT $1, c->>'type', c->>'value' FROM jsonb_array_elements($2::jsonb) AS c
         ON CONFLICT DO NOTHING`,
        [leadId, JSON.stringify(merged)],
      );
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      unguard();
      client.release();
    }
  }

  async findLeadByCanonicalUrl(canonicalUrl: string): Promise<Lead | null> {
    const res = await this.pool.query(
      `SELECT * FROM leads WHERE canonical_url = $1 ORDER BY created_at ASC LIMIT 1`,
      [canonicalUrl],
    );
    return res.rows[0] ? this.rowToLead(res.rows[0]) : null;
  }

  async listRecentByTitleKey(titleKey: string, sinceIso: string, limit: number): Promise<Lead[]> {
    const res = await this.pool.query(
      `SELECT * FROM leads WHERE title_key = $1::text AND created_at >= $2::timestamptz ORDER BY created_at DESC LIMIT $3`,
      [titleKey, sinceIso, limit],
    );
    return res.rows.map((r) => this.rowToLead(r));
  }

  async saveLeadBands(leadId: string, bands: string[], createdAt: string): Promise<void> {
    if (!bands.length) return;
    await this.pool.query(
      `INSERT INTO lead_minhash_bands (band, lead_id, created_at)
         SELECT band, $2::text, $3::timestamptz FROM unnest($1::text[]) AS band
       ON CONFLICT DO NOTHING`,
      [bands, leadId, createdAt],
    );
  }

  async findBandCandidates(bands: string[], sinceIso: string, limit: number): Promise<Array<{ id: string; minhash: string }>> {
    if (!bands.length) return [];
    const res = await this.pool.query(
      `SELECT l.id, l.minhash_sketch FROM leads l
         WHERE l.id IN (SELECT DISTINCT lead_id FROM lead_minhash_bands WHERE band = ANY($1::text[]) AND created_at >= $2::timestamptz LIMIT $3)
           AND l.minhash_sketch IS NOT NULL`,
      [bands, sinceIso, limit],
    );
    return res.rows.map((r) => ({
      id: r.id,
      minhash: Buffer.isBuffer(r.minhash_sketch) ? r.minhash_sketch.toString('base64url') : String(r.minhash_sketch),
    }));
  }

  async pruneLeadBands(beforeIso: string): Promise<number> {
    const res = await this.pool.query(`DELETE FROM lead_minhash_bands WHERE created_at < $1::timestamptz`, [beforeIso]);
    return res.rowCount ?? 0;
  }

  async hasLeadBands(): Promise<boolean> {
    const res = await this.pool.query(`SELECT EXISTS (SELECT 1 FROM lead_minhash_bands) AS has`);
    return Boolean(res.rows[0]?.has);
  }

  async addLeadSighting(sighting: LeadSighting): Promise<void> {
    await this.pool.query(
      `INSERT INTO lead_sightings (lead_id, url, source_id, method, similarity) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (lead_id, url, source_id) DO NOTHING`,
      [sighting.leadId, sighting.url, sighting.sourceId, sighting.method, sighting.similarity],
    );
  }

  async listLeadSightings(leadId: string): Promise<LeadSighting[]> {
    const res = await this.pool.query(
      `SELECT lead_id, url, source_id, method, similarity, seen_at FROM lead_sightings WHERE lead_id = $1 ORDER BY seen_at ASC`,
      [leadId],
    );
    return res.rows.map((r) => ({
      leadId: r.lead_id, url: r.url, sourceId: r.source_id, method: r.method,
      similarity: Number(r.similarity), seenAt: new Date(r.seen_at).toISOString(),
    }));
  }

  async listFxRates(): Promise<Record<string, Record<string, number>>> {
    const res = await this.pool.query(`SELECT month, rates FROM research_fx`);
    return Object.fromEntries(res.rows.map((r) => [r.month as string, r.rates as Record<string, number>]));
  }

  async saveFxRates(month: string, rates: Record<string, number>): Promise<void> {
    await this.pool.query(
      `INSERT INTO research_fx (month, rates) VALUES ($1, $2::jsonb) ON CONFLICT (month) DO UPDATE SET rates = EXCLUDED.rates`,
      [month, JSON.stringify(rates)],
    );
  }

  async listRecentSketches(sinceIso: string, limit: number): Promise<Array<{ id: string; createdAt: string; minhash: string }>> {
    const res = await this.pool.query(
      `SELECT id, created_at, minhash_sketch FROM (
         SELECT id, created_at, minhash_sketch FROM leads
         WHERE created_at >= $1 AND minhash_sketch IS NOT NULL
         ORDER BY created_at DESC LIMIT $2
       ) recent ORDER BY created_at ASC`,
      [new Date(sinceIso), limit],
    );
    return res.rows.map((r) => ({
      id: r.id,
      createdAt: new Date(r.created_at).toISOString(),
      minhash: Buffer.isBuffer(r.minhash_sketch) ? r.minhash_sketch.toString('base64url') : String(r.minhash_sketch),
    }));
  }

  async findRecentByContacts(contacts: Contact[], sinceIso: string, limit = 20): Promise<Lead[]> {
    if (!contacts.length) return [];
    const res = await this.pool.query(
      `SELECT l.* FROM leads l
       WHERE l.created_at >= $2 AND EXISTS (
         SELECT 1 FROM lead_contacts lc
         JOIN jsonb_to_recordset($1::jsonb) AS c(type TEXT, value TEXT) ON lc.type = c.type AND lc.value = c.value
         WHERE lc.lead_id = l.id
       )
       ORDER BY l.created_at DESC LIMIT $3`,
      [JSON.stringify(contacts.map((c) => ({ type: c.type, value: c.value }))), new Date(sinceIso), limit]
    );
    return res.rows.map((r) => this.rowToLead(r));
  }

  async initLeadDeliveries(leadId: string, sinks: string[]): Promise<void> {
    for (const sink of sinks) {
      await this.pool.query(
        `INSERT INTO lead_deliveries (lead_id, sink, status, attempts, next_attempt_at, created_at, updated_at)
         VALUES ($1, $2, 'pending', 0, NOW(), NOW(), NOW())
         ON CONFLICT (lead_id, sink) DO NOTHING`,
        [leadId, sink]
      );
    }
  }

  async updateLeadDelivery(
    leadId: string,
    sink: string,
    status: 'sent' | 'failed',
    error?: string,
    nextAttemptAt?: string
  ): Promise<void> {
    await this.pool.query(
      `UPDATE lead_deliveries
       SET status = $3,
           attempts = attempts + 1,
           last_error = $4,
           next_attempt_at = COALESCE($5::timestamptz, NOW()),
           leased_until = NULL,
           updated_at = NOW()
       WHERE lead_id = $1 AND sink = $2`,
      [leadId, sink, status, error || null, nextAttemptAt || null]
    );
  }

  async getPendingDeliveries(limit = 50): Promise<LeadDeliveryRecord[]> {
    const res = await this.pool.query(
      `SELECT lead_id, sink, status, attempts, next_attempt_at, last_error, created_at, updated_at
       FROM lead_deliveries
       WHERE status != 'sent' AND attempts < 5 AND next_attempt_at <= NOW()
         AND (leased_until IS NULL OR leased_until < NOW())
       ORDER BY next_attempt_at ASC
       LIMIT $1`,
      [limit]
    );
    return res.rows.map((r: any) => ({
      leadId: r.lead_id,
      sink: r.sink,
      status: r.status,
      attempts: parseInt(r.attempts, 10) || 0,
      nextAttemptAt: new Date(r.next_attempt_at).toISOString(),
      lastError: r.last_error || undefined,
      createdAt: new Date(r.created_at).toISOString(),
      updatedAt: new Date(r.updated_at).toISOString(),
    }));
  }

  /**
   * Atomic claim: the FOR UPDATE SKIP LOCKED lives inside the UPDATE's own
   * transaction, so the lock is real (a bare pool.query SELECT released it
   * immediately). Claimed rows stay invisible until the lease expires.
   */
  async claimPendingDeliveries(limit: number, leaseMs: number): Promise<LeadDeliveryRecord[]> {
    const res = await this.pool.query(
      `UPDATE lead_deliveries
       SET leased_until = NOW() + ($2 || ' milliseconds')::interval
       WHERE (lead_id, sink) IN (
         SELECT lead_id, sink FROM lead_deliveries
         WHERE status <> 'sent' AND attempts < 5 AND next_attempt_at <= NOW()
           AND (leased_until IS NULL OR leased_until < NOW())
         ORDER BY next_attempt_at ASC
         LIMIT $1
         FOR UPDATE SKIP LOCKED
       )
       RETURNING lead_id, sink, status, attempts, next_attempt_at, last_error, created_at, updated_at`,
      [limit, String(leaseMs)]
    );
    return res.rows.map((r: any) => ({
      leadId: r.lead_id,
      sink: r.sink,
      status: r.status,
      attempts: parseInt(r.attempts, 10) || 0,
      nextAttemptAt: new Date(r.next_attempt_at).toISOString(),
      lastError: r.last_error || undefined,
      createdAt: new Date(r.created_at).toISOString(),
      updatedAt: new Date(r.updated_at).toISOString(),
    }));
  }

  /** The inline ingest path claims only its own lead's rows before sending. */
  async claimLeadDeliveries(leadId: string, leaseMs: number): Promise<LeadDeliveryRecord[]> {
    const res = await this.pool.query(
      `UPDATE lead_deliveries
       SET leased_until = NOW() + ($2 || ' milliseconds')::interval
       WHERE lead_id = $1 AND status <> 'sent'
         AND (leased_until IS NULL OR leased_until < NOW())
       RETURNING lead_id, sink, status, attempts, next_attempt_at, last_error, created_at, updated_at`,
      [leadId, String(leaseMs)]
    );
    return res.rows.map((r: any) => ({
      leadId: r.lead_id,
      sink: r.sink,
      status: r.status,
      attempts: parseInt(r.attempts, 10) || 0,
      nextAttemptAt: new Date(r.next_attempt_at).toISOString(),
      lastError: r.last_error || undefined,
      createdAt: new Date(r.created_at).toISOString(),
      updatedAt: new Date(r.updated_at).toISOString(),
    }));
  }

  async getLeadDeliveries(leadId: string): Promise<LeadDeliveryRecord[]> {
    const res = await this.pool.query(
      `SELECT lead_id, sink, status, attempts, next_attempt_at, last_error, created_at, updated_at
       FROM lead_deliveries
       WHERE lead_id = $1
       ORDER BY sink ASC`,
      [leadId]
    );
    return res.rows.map((r: any) => ({
      leadId: r.lead_id,
      sink: r.sink,
      status: r.status,
      attempts: parseInt(r.attempts, 10) || 0,
      nextAttemptAt: new Date(r.next_attempt_at).toISOString(),
      lastError: r.last_error || undefined,
      createdAt: new Date(r.created_at).toISOString(),
      updatedAt: new Date(r.updated_at).toISOString(),
    }));
  }

  async createSession(sessionId: string, expiresAt: string, userId?: number): Promise<void> {
    await this.pool.query(
      `INSERT INTO sessions (id, expires_at, user_id)
       VALUES ($1, $2::timestamptz, $3)
       ON CONFLICT (id) DO UPDATE SET expires_at = $2::timestamptz, user_id = $3`,
      [sessionId, expiresAt, userId ?? null]
    );
  }

  /** Admin sessions (token login) have user_id = NULL; GitHub sessions carry a user. */
  async validateSession(sessionId: string): Promise<boolean> {
    const res = await this.pool.query(
      `SELECT 1 FROM sessions WHERE id = $1 AND user_id IS NULL AND expires_at > NOW()`,
      [sessionId]
    );
    return (res.rowCount ?? 0) > 0;
  }

  async deleteSession(sessionId: string): Promise<void> {
    await this.pool.query(`DELETE FROM sessions WHERE id = $1`, [sessionId]);
  }

  async purgeExpiredSessions(): Promise<number> {
    const res = await this.pool.query(`DELETE FROM sessions WHERE expires_at < NOW()`);
    return res.rowCount ?? 0;
  }

  async upsertGitHubUser(input: UpsertGitHubUserInput): Promise<UserRecord> {
    const res = await this.pool.query(
      `INSERT INTO app_users (github_id, handle, role, github_created_at)
       VALUES ($1, $2, 'participant', $3)
       ON CONFLICT (github_id) DO UPDATE
         SET handle = EXCLUDED.handle,
             github_created_at = COALESCE(EXCLUDED.github_created_at, app_users.github_created_at)
       RETURNING id, github_id, handle, role, created_at, github_created_at, public_profile`,
      [input.githubId, input.handle, input.githubCreatedAt ? new Date(input.githubCreatedAt) : null]
    );
    return rowToUser(res.rows[0]);
  }

  async saveExtensionToken(tokenHash: string, userId: number): Promise<void> {
    await this.pool.query(`INSERT INTO extension_tokens (token_hash, user_id) VALUES ($1, $2)`, [tokenHash, userId]);
  }

  async getUserByExtensionToken(tokenHash: string): Promise<UserRecord | null> {
    const res = await this.pool.query(
      `UPDATE extension_tokens SET last_used_at = NOW() WHERE token_hash = $1 RETURNING user_id`,
      [tokenHash],
    );
    const userId = res.rows[0]?.user_id;
    if (userId === undefined) return null;
    const user = await this.pool.query(
      `SELECT id, github_id, handle, role, created_at, github_created_at, public_profile FROM app_users WHERE id = $1 AND banned_at IS NULL`,
      [userId],
    );
    return user.rows[0] ? rowToUser(user.rows[0]) : null;
  }

  async deleteExtensionToken(tokenHash: string): Promise<void> {
    await this.pool.query(`DELETE FROM extension_tokens WHERE token_hash = $1`, [tokenHash]);
  }

  async upsertTelegramAccount(input: UserTelegramAccountInput): Promise<UserTelegramAccountRecord> {
    const res = await this.pool.query(
      `INSERT INTO user_telegram_accounts
        (user_id, tg_user_id, tg_username, display_name, phone, session_encrypted, iv, tag, status, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NOW())
       ON CONFLICT (user_id, tg_user_id) DO UPDATE SET
        tg_username = EXCLUDED.tg_username,
        display_name = EXCLUDED.display_name,
        phone = EXCLUDED.phone,
        session_encrypted = EXCLUDED.session_encrypted,
        iv = EXCLUDED.iv,
        tag = EXCLUDED.tag,
        status = EXCLUDED.status,
        updated_at = NOW()
       RETURNING *`,
      [
        input.userId,
        input.tgUserId,
        input.tgUsername ?? null,
        input.displayName ?? null,
        input.phone ?? null,
        input.sessionEncrypted,
        input.iv,
        input.tag,
        input.status ?? 'active',
      ],
    );
    return this.rowToTelegramAccount(res.rows[0]);
  }

  async listTelegramAccounts(userId: number): Promise<UserTelegramAccountRecord[]> {
    const res = await this.pool.query(
      `SELECT * FROM user_telegram_accounts WHERE user_id = $1 ORDER BY created_at DESC`,
      [userId],
    );
    return res.rows.map((r) => this.rowToTelegramAccount(r));
  }

  async getTelegramAccount(id: string, userId?: number): Promise<UserTelegramAccountRecord | null> {
    const query = userId !== undefined
      ? `SELECT * FROM user_telegram_accounts WHERE id = $1 AND user_id = $2`
      : `SELECT * FROM user_telegram_accounts WHERE id = $1`;
    const params = userId !== undefined ? [id, userId] : [id];
    const res = await this.pool.query(query, params);
    return res.rows[0] ? this.rowToTelegramAccount(res.rows[0]) : null;
  }

  async deleteTelegramAccount(id: string, userId: number): Promise<boolean> {
    const res = await this.pool.query(
      `DELETE FROM user_telegram_accounts WHERE id = $1 AND user_id = $2`,
      [id, userId],
    );
    return (res.rowCount ?? 0) > 0;
  }

  async setTelegramAccountStatus(id: string, status: UserTelegramAccountRecord['status']): Promise<void> {
    await this.pool.query(`UPDATE user_telegram_accounts SET status = $2, updated_at = NOW() WHERE id = $1`, [id, status]);
  }

  async listDueUserSources(beforeIso: string, limit: number): Promise<UserSourceRecord[]> {
    const res = await this.pool.query(
      `SELECT s.* FROM user_sources s
       JOIN user_telegram_accounts a ON a.id = s.account_id
       WHERE s.enabled AND a.status = 'active'
         AND (s.last_polled_at IS NULL OR s.last_polled_at < $1::timestamptz)
       ORDER BY s.last_polled_at ASC NULLS FIRST
       LIMIT $2`,
      [beforeIso, limit],
    );
    return res.rows.map((r) => this.rowToUserSource(r));
  }

  private rowToTelegramAccount(row: any): UserTelegramAccountRecord {
    return {
      id: String(row.id),
      userId: Number(row.user_id),
      tgUserId: Number(row.tg_user_id),
      tgUsername: row.tg_username ?? null,
      displayName: row.display_name ?? null,
      phone: row.phone ?? null,
      sessionEncrypted: row.session_encrypted,
      iv: row.iv,
      tag: row.tag,
      status: row.status,
      lastPolledAt: row.last_polled_at ? new Date(row.last_polled_at).toISOString() : null,
      createdAt: new Date(row.created_at).toISOString(),
      updatedAt: new Date(row.updated_at).toISOString(),
    };
  }

  async createUserSource(input: UserSourceInput): Promise<UserSourceRecord> {
    const res = await this.pool.query(
      `INSERT INTO user_sources
        (user_id, account_id, title, folder, chats, cursors, share_to_network, enabled, updated_at)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7, $8, NOW())
       RETURNING *`,
      [
        input.userId,
        input.accountId,
        input.title,
        input.folder ?? null,
        JSON.stringify(input.chats ?? []),
        JSON.stringify(input.cursors ?? {}),
        input.shareToNetwork !== false,
        input.enabled !== false,
      ],
    );
    return this.rowToUserSource(res.rows[0]);
  }

  async listUserSources(userId: number): Promise<UserSourceRecord[]> {
    const res = await this.pool.query(
      `SELECT * FROM user_sources WHERE user_id = $1 ORDER BY created_at DESC`,
      [userId],
    );
    return res.rows.map((r) => this.rowToUserSource(r));
  }

  async getUserSource(id: string, userId?: number): Promise<UserSourceRecord | null> {
    const query = userId !== undefined
      ? `SELECT * FROM user_sources WHERE id = $1 AND user_id = $2`
      : `SELECT * FROM user_sources WHERE id = $1`;
    const params = userId !== undefined ? [id, userId] : [id];
    const res = await this.pool.query(query, params);
    return res.rows[0] ? this.rowToUserSource(res.rows[0]) : null;
  }

  async updateUserSource(
    id: string,
    userId: number,
    patch: Partial<Omit<UserSourceRecord, 'id' | 'userId' | 'accountId' | 'createdAt'>>,
  ): Promise<UserSourceRecord | null> {
    const columns: Record<string, string> = {
      title: 'title',
      folder: 'folder',
      chats: 'chats',
      cursors: 'cursors',
      shareToNetwork: 'share_to_network',
      enabled: 'enabled',
      lastPolledAt: 'last_polled_at',
      lastError: 'last_error',
      lastCount: 'last_count',
    };
    const sets: string[] = ['updated_at = NOW()'];
    const params: unknown[] = [id, userId];
    for (const [key, value] of Object.entries(patch)) {
      const col = columns[key];
      if (!col) continue;
      params.push(key === 'chats' || key === 'cursors' ? JSON.stringify(value) : value ?? null);
      sets.push(`${col} = $${params.length}${key === 'chats' || key === 'cursors' ? '::jsonb' : ''}`);
    }
    const res = await this.pool.query(
      `UPDATE user_sources SET ${sets.join(', ')} WHERE id = $1 AND user_id = $2 RETURNING *`,
      params,
    );
    return res.rows[0] ? this.rowToUserSource(res.rows[0]) : null;
  }

  async deleteUserSource(id: string, userId: number): Promise<boolean> {
    const res = await this.pool.query(
      `DELETE FROM user_sources WHERE id = $1 AND user_id = $2`,
      [id, userId],
    );
    return (res.rowCount ?? 0) > 0;
  }

  private rowToUserSource(row: any): UserSourceRecord {
    return {
      id: String(row.id),
      userId: Number(row.user_id),
      accountId: String(row.account_id),
      title: row.title,
      folder: row.folder ?? null,
      chats: Array.isArray(row.chats) ? row.chats : typeof row.chats === 'string' ? JSON.parse(row.chats) : [],
      cursors: typeof row.cursors === 'object' && row.cursors !== null ? row.cursors : {},
      shareToNetwork: Boolean(row.share_to_network),
      enabled: Boolean(row.enabled),
      lastPolledAt: row.last_polled_at ? new Date(row.last_polled_at).toISOString() : null,
      lastError: row.last_error ?? null,
      lastCount: Number(row.last_count ?? 0),
      createdAt: new Date(row.created_at).toISOString(),
      updatedAt: new Date(row.updated_at).toISOString(),
    };
  }

  async getUserBySession(sessionId: string): Promise<UserRecord | null> {
    const res = await this.pool.query(
      `SELECT u.id, u.github_id, u.handle, u.role, u.created_at, u.github_created_at
       FROM sessions s
       JOIN app_users u ON u.id = s.user_id
       WHERE s.id = $1 AND s.expires_at > NOW()`,
      [sessionId]
    );
    return res.rows[0] ? rowToUser(res.rows[0]) : null;
  }

  async getUserVote(leadId: string, userId: number): Promise<LeadVoteSignal | null> {
    const res = await this.pool.query(
      'SELECT signal FROM lead_votes WHERE user_id = $1 AND lead_id = $2 LIMIT 1',
      [userId, leadId],
    );
    return (res.rows[0]?.signal as LeadVoteSignal) ?? null;
  }

  async recordUserVote(
    leadId: string,
    userId: number,
    signal: LeadVoteSignal,
  ): Promise<UserVoteResult> {
    const client = await this.pool.connect();
    const unguard = guardCheckedOutClient(client);
    try {
      await client.query('BEGIN');
      const res = await client.query('SELECT * FROM leads WHERE id = $1 FOR UPDATE', [leadId]);
      const row = res.rows[0];
      if (!row) {
        await client.query('ROLLBACK');
        throw new Error(`Lead not found: ${leadId}`);
      }

      // Check existing vote
      const existingRes = await client.query(
        'SELECT signal FROM lead_votes WHERE user_id = $1 AND lead_id = $2 LIMIT 1',
        [userId, leadId],
      );
      const existingSignal = existingRes.rows[0]?.signal as LeadVoteSignal | undefined;

      let votes_up = Number(row.votes_up) || 0;
      let votes_down = Number(row.votes_down) || 0;
      let votes_scam = Number(row.votes_scam) || 0;
      let votes_closed = Number(row.votes_closed) || 0;

      const decrement = (sig: LeadVoteSignal) => {
        if (sig === 'useful') votes_up = Math.max(0, votes_up - 1);
        else if (sig === 'junk') votes_down = Math.max(0, votes_down - 1);
        else if (sig === 'scam') votes_scam = Math.max(0, votes_scam - 1);
        else if (sig === 'closed') votes_closed = Math.max(0, votes_closed - 1);
      };
      const increment = (sig: LeadVoteSignal) => {
        if (sig === 'useful') votes_up += 1;
        else if (sig === 'junk') votes_down += 1;
        else if (sig === 'scam') votes_scam += 1;
        else if (sig === 'closed') votes_closed += 1;
      };

      let activeVote: LeadVoteSignal | null = signal;

      if (existingSignal === signal) {
        // Cancel / toggle off vote
        await client.query(
          'DELETE FROM lead_votes WHERE user_id = $1 AND lead_id = $2',
          [userId, leadId],
        );
        decrement(signal);
        activeVote = null;
      } else {
        if (existingSignal) {
          await client.query(
            'DELETE FROM lead_votes WHERE user_id = $1 AND lead_id = $2',
            [userId, leadId],
          );
          decrement(existingSignal);
        }
        await client.query(
          `INSERT INTO lead_votes (user_id, lead_id, signal, weight, counted_at)
           VALUES ($1, $2, $3, 1.0, NOW())`,
          [userId, leadId, signal],
        );
        increment(signal);
      }

      const baseScore =
        row.quality_score !== null && row.quality_score !== undefined && Number(row.quality_score) > 0
          ? Number(row.quality_score)
          : Number(row.score) || 0;

      const { score: newScore, status: newStatus } = recalculateVoteScoreAndStatus(
        row.status as LeadStatus,
        baseScore,
        { useful: votes_up, junk: votes_down, scam: votes_scam, closed: votes_closed },
      );

      await client.query(
        `UPDATE leads
         SET votes_up = $1, votes_down = $2, votes_scam = $3, votes_closed = $4,
             score = $5, status = $6, quality_score = COALESCE(quality_score, $7)
         WHERE id = $8`,
        [votes_up, votes_down, votes_scam, votes_closed, newScore, newStatus, baseScore, leadId]
      );

      await client.query('COMMIT');
      return {
        votes_up,
        votes_down,
        votes_scam,
        votes_closed,
        score: newScore,
        status: newStatus,
        alreadyVoted: false,
        myVote: activeVote,
      };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      unguard();
      client.release();
    }
  }

  async deleteLead(id: string): Promise<boolean> {
    const res = await this.pool.query(`DELETE FROM leads WHERE id = $1`, [id]);
    return (res.rowCount ?? 0) > 0;
  }

  async cleanupOldLeads(retentionDays: number, archiveDir?: string): Promise<number> {
    if (archiveDir === undefined) {
      const res = await this.pool.query(
        `DELETE FROM leads WHERE created_at < NOW() - ($1 || ' days')::interval`,
        [retentionDays]
      );
      return res.rowCount ?? 0;
    }
    // RADAR_RETENTION_MODE=delete: only exported months, in batches (each DELETE cascades).
    return this.forEachExportedBatch(retentionDays, archiveDir, (ids) => `DELETE FROM leads WHERE id IN (${ids})`);
  }

  async cleanupRuns(retentionDays: number): Promise<number> {
    const res = await this.pool.query(
      `DELETE FROM runs WHERE started_at < NOW() - ($1 || ' days')::interval`,
      [retentionDays]
    );
    return res.rowCount ?? 0;
  }

  async cleanupLeadDeliveries(retentionDays: number): Promise<number> {
    let total = 0;
    const batchSize = 5000;
    for (;;) {
      const res = await this.pool.query(
        `DELETE FROM lead_deliveries
         WHERE (lead_id, sink) IN (
           SELECT lead_id, sink FROM lead_deliveries
           WHERE status = 'sent' AND updated_at < NOW() - make_interval(days => $1::int)
           LIMIT $2
         )`,
        [retentionDays, batchSize]
      );
      const count = res.rowCount ?? 0;
      total += count;
      if (count < batchSize) break;
    }
    return total;
  }

  async vacuumLeads(): Promise<void> {
    await this.pool.query('VACUUM ANALYZE leads;');
  }

  /**
   * Warm step: hide leads older than hotDays from the feed/API; the full row stays.
   * Batched so a first run over a large table does not hold one huge transaction. The UPDATE
   * does not touch `text`, so its TOAST value is kept as is (no lz4 recompression here —
   * only compaction, which rewrites `text`, recompresses it).
   */
  async archiveOldLeads(hotDays: number): Promise<number> {
    let archived = 0;
    for (;;) {
      const res = await this.pool.query(
        `UPDATE leads SET archived_at = NOW()
          WHERE id IN (
            SELECT id FROM leads
             WHERE archived_at IS NULL AND created_at < NOW() - make_interval(days => $1::int)
             LIMIT $2)`,
        [hotDays, LIFECYCLE_BATCH_SIZE],
      );
      const count = res.rowCount ?? 0;
      archived += count;
      if (count < LIFECYCLE_BATCH_SIZE) return archived;
    }
  }

  /** The oldest archived month, cached per process: the lower bound of export and compaction. */
  private archiveFloorMonth?: string;
  /** Months whose cold rows are all compacted already: skipped until the process restarts. */
  private compactedMonths = new Set<string>();
  private embeddingColumn?: Promise<boolean>;

  private async oldestArchivedMonth(): Promise<string | undefined> {
    if (this.archiveFloorMonth) return this.archiveFloorMonth;
    const res = await this.pool.query(`SELECT min(created_at) AS oldest FROM leads WHERE archived_at IS NOT NULL`);
    const oldest = res.rows[0]?.oldest;
    if (!oldest) return undefined;
    this.archiveFloorMonth = utcMonthOf(new Date(oldest).toISOString());
    return this.archiveFloorMonth;
  }

  /** UTC months from the oldest archived one up to (not including) the month of `before`. */
  private async archiveMonthsBefore(before: number): Promise<string[]> {
    const floor = await this.oldestArchivedMonth();
    if (!floor) return [];
    const months: string[] = [];
    for (let month = floor; utcMonthEndsBy(month, before); month = utcMonthOf(utcMonthBounds(month).end)) {
      months.push(month);
    }
    return months;
  }

  /**
   * Cold export: fully-archived UTC months as gzipped JSONL, one file per month. Months
   * already on disk cost no query; a missing month streams in keyset pages to a temp file
   * that is renamed into place only once complete.
   */
  async exportArchivedLeads(dir: string, hotDays: number): Promise<string[]> {
    mkdirSync(dir, { recursive: true });
    const hotEnd = Date.now() - (hotDays + 1) * 24 * 3600 * 1000;
    const written: string[] = [];
    for (const month of await this.archiveMonthsBefore(hotEnd)) {
      if (archivedMonthWrittenAt(dir, month)) continue;
      const { start, end } = utcMonthBounds(month);
      const any = await this.pool.query(
        `SELECT 1 FROM leads WHERE archived_at IS NOT NULL AND created_at >= $1::timestamptz AND created_at < $2::timestamptz LIMIT 1`,
        [start, end],
      );
      if (!any.rowCount) continue;
      const file = archiveFileOf(dir, month);
      await writeJsonlGzAtomic(file, this.archivedMonthRows(start, end));
      written.push(file);
    }
    return written;
  }

  private async *archivedMonthRows(start: string, end: string): AsyncGenerator<Lead> {
    let afterId: string | null = null;
    for (;;) {
      const res: pg.QueryResult = await this.pool.query(
        `SELECT * FROM leads
          WHERE archived_at IS NOT NULL AND created_at >= $1::timestamptz AND created_at < $2::timestamptz
            AND ($3::text IS NULL OR id > $3::text)
          ORDER BY id
          LIMIT $4`,
        [start, end, afterId, ARCHIVE_PAGE_SIZE],
      );
      for (const row of res.rows) yield this.rowToLead(row);
      if (res.rows.length < ARCHIVE_PAGE_SIZE) return;
      afterId = res.rows[res.rows.length - 1].id as string;
    }
  }

  /**
   * Runs `statement` (given the id subquery) in batches over leads older than retentionDays
   * whose full copy is on disk: the month file exists and the lead was archived before it
   * was written. Unexported months are never touched.
   */
  private async forEachExportedBatch(
    retentionDays: number,
    archiveDir: string,
    statement: (idsSubquery: string) => string,
    extraWhere = '',
    extraParams: unknown[] = [],
  ): Promise<number> {
    const cutoff = Date.now() - retentionDays * 24 * 3600 * 1000;
    let total = 0;
    // Months that started before the cutoff: a month straddling it is handled up to the cutoff.
    const months = await this.archiveMonthsBefore(Date.parse(utcMonthBounds(utcMonthOf(new Date(cutoff).toISOString())).end));
    for (const month of months) {
      if (this.compactedMonths.has(month)) continue;
      const writtenAt = archivedMonthWrittenAt(archiveDir, month);
      if (!writtenAt) continue;
      const { start, end } = utcMonthBounds(month);
      const until = Math.min(cutoff, Date.parse(end));
      const ids = `SELECT id FROM leads
             WHERE created_at >= $1::timestamptz AND created_at < $2::timestamptz
               AND archived_at IS NOT NULL AND archived_at <= $3::timestamptz${extraWhere}
             LIMIT $4`;
      for (;;) {
        const res = await this.pool.query(statement(ids), [
          start,
          new Date(until).toISOString(),
          new Date(writtenAt.getTime() + EXPORT_CLOCK_SLACK_MS).toISOString(),
          LIFECYCLE_BATCH_SIZE,
          ...extraParams,
        ]);
        const count = res.rowCount ?? 0;
        total += count;
        if (count < LIFECYCLE_BATCH_SIZE) break;
      }
      // A month wholly past the cutoff is done for this process (compaction is idempotent).
      if (until === Date.parse(end) && extraWhere) this.compactedMonths.add(month);
    }
    return total;
  }

  private hasEmbeddingColumn(): Promise<boolean> {
    // pgvector is optional (migration 003 skips the column without it).
    this.embeddingColumn ??= this.pool
      .query(`SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'leads' AND column_name = 'embedding'`)
      .then((res) => (res.rowCount ?? 0) > 0)
      .catch(() => false);
    return this.embeddingColumn;
  }

  /**
   * Cold step (RADAR_RETENTION_MODE=compact): exported leads older than retentionDays shrink
   * in place — text cut to the research head (the same RESEARCH_TEXT_HEAD and left() as
   * listLeadsForResearch, so the report reads them identically), contacts and the embedding
   * cleared, bulky metadata keys dropped. Rewriting `text` also recompresses it with lz4.
   */
  async compactOldLeads(retentionDays: number, archiveDir: string): Promise<number> {
    const embedding = (await this.hasEmbeddingColumn()) ? 'embedding = NULL,' : '';
    return this.forEachExportedBatch(
      retentionDays,
      archiveDir,
      (ids) => `UPDATE leads SET
           text = left(text, CASE WHEN source_id IN (SELECT id FROM sources WHERE kind = 'ats') THEN $5::int ELSE $6::int END),
           contacts_json = '[]'::jsonb,
           metadata_json = COALESCE(metadata_json, '{}'::jsonb) - $7::text[],
           ${embedding}
           compacted_at = NOW()
         WHERE id IN (${ids})`,
      ' AND compacted_at IS NULL',
      [RESEARCH_TEXT_HEAD.ats, RESEARCH_TEXT_HEAD.other, [...COMPACT_DROP_METADATA_KEYS]],
    );
  }

  // --- radar/2 hub ---

  async touchParticipant(pubkey: string): Promise<ParticipantRecord> {
    const res = await this.pool.query(
      `INSERT INTO participants (pubkey) VALUES ($1)
       ON CONFLICT (pubkey) DO UPDATE SET last_seen_at = NOW()
       RETURNING *`,
      [pubkey],
    );
    return rowToParticipant(res.rows[0]);
  }

  async getParticipant(pubkey: string): Promise<ParticipantRecord | null> {
    const res = await this.pool.query(`SELECT * FROM participants WHERE pubkey = $1`, [pubkey]);
    return res.rows[0] ? rowToParticipant(res.rows[0]) : null;
  }

  async setParticipantProfile(pubkey: string, profile: Record<string, unknown>): Promise<void> {
    await this.pool.query(
      `INSERT INTO participants (pubkey, profile_json) VALUES ($1, $2::jsonb)
       ON CONFLICT (pubkey) DO UPDATE SET profile_json = EXCLUDED.profile_json, last_seen_at = NOW()`,
      [pubkey, JSON.stringify(profile)],
    );
  }

  async insertEvent(event: StoredEvent): Promise<boolean> {
    const res = await this.pool.query(
      `INSERT INTO events (id, pubkey, kind, created_at, tags_json, content, sig)
       VALUES ($1, $2, $3, to_timestamp($4), $5::jsonb, $6, $7)
       ON CONFLICT (id) DO NOTHING`,
      [event.id, event.pubkey, event.kind, event.createdAt, JSON.stringify(event.tags), event.content, event.sig],
    );
    return (res.rowCount ?? 0) > 0;
  }

  async addObservation(r: ObservationRecord): Promise<void> {
    await this.pool.query(
      `INSERT INTO observations
         (event_id, lead_id, pubkey, platform, channel, channel_title, visibility, message_id, is_first, archived, received_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       ON CONFLICT (event_id) DO NOTHING`,
      [r.eventId, r.leadId, r.pubkey, r.platform, r.channel, r.channelTitle ?? null, r.visibility, r.messageId ?? null,
        r.isFirst, r.archived, new Date(r.receivedAt)],
    );
  }

  async listObservations(leadId: string): Promise<ObservationRecord[]> {
    const res = await this.pool.query(
      `SELECT * FROM observations WHERE lead_id = $1 ORDER BY received_at ASC`,
      [leadId],
    );
    return res.rows.map(rowToObservation);
  }

  async listObservationsByPubkey(pubkey: string, limit: number): Promise<ObservationRecord[]> {
    const res = await this.pool.query(
      `SELECT * FROM observations WHERE pubkey = $1 ORDER BY received_at DESC LIMIT $2`,
      [pubkey, limit],
    );
    return res.rows.map(rowToObservation);
  }

  async countObservationsByPubkey(pubkey: string): Promise<number> {
    const res = await this.pool.query(`SELECT count(*)::int AS total FROM observations WHERE pubkey = $1`, [pubkey]);
    return res.rows[0].total;
  }

  async findObservationsByPost(platform: string, channel: string, messageId: string): Promise<ObservationRecord[]> {
    const res = await this.pool.query(
      `SELECT * FROM observations WHERE platform = $1 AND channel = $2 AND message_id = $3 ORDER BY received_at ASC`,
      [platform, channel, messageId],
    );
    return res.rows.map(rowToObservation);
  }

  async upsertSignal(r: SignalRecord): Promise<void> {
    await this.pool.query(
      `INSERT INTO signals (lead_id, pubkey, signal, comment, event_id, created_at)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (lead_id, pubkey) DO UPDATE
         SET signal = EXCLUDED.signal, comment = EXCLUDED.comment, event_id = EXCLUDED.event_id, created_at = EXCLUDED.created_at`,
      [r.leadId, r.pubkey, r.signal, r.comment, r.eventId ?? null, new Date(r.createdAt)],
    );
  }

  async deleteSignal(leadId: string, pubkey: string): Promise<void> {
    await this.pool.query(`DELETE FROM signals WHERE lead_id = $1 AND pubkey = $2`, [leadId, pubkey]);
  }

  async listSignals(leadId: string): Promise<SignalRecord[]> {
    const res = await this.pool.query(`SELECT * FROM signals WHERE lead_id = $1 ORDER BY created_at ASC`, [leadId]);
    return res.rows.map(rowToSignal);
  }

  async rememberAuth(id: string, expiresAt: string): Promise<boolean> {
    await this.pool.query(`DELETE FROM auth_replay WHERE expires_at < NOW()`);
    const res = await this.pool.query(
      `INSERT INTO auth_replay (id, expires_at) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING`,
      [id, new Date(expiresAt)],
    );
    return (res.rowCount ?? 0) > 0;
  }

  // --- rating and moderation ---

  async getUserById(id: number): Promise<UserRecord | null> {
    const res = await this.pool.query(
      `SELECT id, github_id, handle, role, created_at, github_created_at, public_profile FROM app_users WHERE id = $1`,
      [id],
    );
    return res.rows[0] ? rowToUser(res.rows[0]) : null;
  }

  async linkParticipantGithub(pubkey: string, userId: number): Promise<void> {
    const client = await this.pool.connect();
    const unguard = guardCheckedOutClient(client);
    try {
      await client.query('BEGIN');
      await client.query(`UPDATE participants SET github_user_id = NULL WHERE github_user_id = $1 AND pubkey <> $2`, [userId, pubkey]);
      await client.query(
        `INSERT INTO participants (pubkey, github_user_id) VALUES ($1, $2)
         ON CONFLICT (pubkey) DO UPDATE SET github_user_id = EXCLUDED.github_user_id`,
        [pubkey, userId],
      );
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      unguard();
      client.release();
    }
  }

  async getParticipantByGithubUser(userId: number): Promise<ParticipantRecord | null> {
    const res = await this.pool.query(`SELECT * FROM participants WHERE github_user_id = $1`, [userId]);
    return res.rows[0] ? rowToParticipant(res.rows[0]) : null;
  }

  async banParticipant(pubkey: string, reason: string | null): Promise<void> {
    await this.pool.query(
      `INSERT INTO participants (pubkey, banned_at, banned_reason) VALUES ($1, $2, $3)
       ON CONFLICT (pubkey) DO UPDATE SET banned_at = EXCLUDED.banned_at, banned_reason = EXCLUDED.banned_reason`,
      [pubkey, reason === null ? null : new Date(), reason],
    );
  }

  async setParticipantRatings(ratings: Map<string, number>): Promise<void> {
    const client = await this.pool.connect();
    const unguard = guardCheckedOutClient(client);
    try {
      await client.query('BEGIN');
      await client.query(`UPDATE participants SET rating = 0, rating_updated_at = NOW() WHERE rating <> 0`);
      const keys = [...ratings.keys()];
      if (keys.length) {
        await client.query(
          `UPDATE participants p SET rating = r.rating, rating_updated_at = NOW()
           FROM unnest($1::text[], $2::real[]) AS r(pubkey, rating) WHERE p.pubkey = r.pubkey`,
          [keys, keys.map((k) => ratings.get(k) ?? 0)],
        );
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      unguard();
      client.release();
    }
  }

  async listObservationsSince(sinceIso: string): Promise<ObservationRecord[]> {
    const res = await this.pool.query(
      `SELECT * FROM observations WHERE received_at >= $1 ORDER BY received_at ASC`,
      [new Date(sinceIso)],
    );
    return res.rows.map(rowToObservation);
  }

  async replaceLedger(leadIds: string[], entries: LedgerEntry[]): Promise<void> {
    const client = await this.pool.connect();
    const unguard = guardCheckedOutClient(client);
    try {
      await client.query('BEGIN');
      if (leadIds.length) await client.query(`DELETE FROM rating_ledger WHERE lead_id = ANY($1::text[])`, [leadIds]);
      if (entries.length) {
        await client.query(
          `INSERT INTO rating_ledger (pubkey, lead_id, kind, points, created_at)
           SELECT * FROM unnest($1::text[], $2::text[], $3::text[], $4::real[], $5::timestamptz[])
           ON CONFLICT (pubkey, lead_id, kind) DO UPDATE SET points = EXCLUDED.points, created_at = EXCLUDED.created_at`,
          [
            entries.map((e) => e.pubkey),
            entries.map((e) => e.leadId),
            entries.map((e) => e.kind),
            entries.map((e) => e.points),
            entries.map((e) => new Date(e.createdAt)),
          ],
        );
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      unguard();
      client.release();
    }
  }

  async sumLedger(sinceIso: string): Promise<Map<string, number>> {
    const res = await this.pool.query(
      `SELECT pubkey, SUM(points)::float8 AS points FROM rating_ledger WHERE created_at >= $1 GROUP BY pubkey`,
      [new Date(sinceIso)],
    );
    return new Map(res.rows.map((r) => [r.pubkey as string, Number(r.points)]));
  }

  async listLedger(pubkey: string, sinceIso: string, limit: number): Promise<LedgerEntry[]> {
    const res = await this.pool.query(
      `SELECT * FROM rating_ledger WHERE pubkey = $1 AND created_at >= $2 ORDER BY created_at DESC LIMIT $3`,
      [pubkey, new Date(sinceIso), limit],
    );
    return res.rows.map((r) => ({
      pubkey: r.pubkey,
      leadId: r.lead_id,
      kind: r.kind,
      points: Number(r.points),
      createdAt: new Date(r.created_at).toISOString(),
    }));
  }

  async getLeadDecision(leadId: string): Promise<LeadDecision | null> {
    const res = await this.pool.query(`SELECT * FROM lead_decisions WHERE lead_id = $1`, [leadId]);
    const r = res.rows[0];
    return r
      ? {
          leadId: r.lead_id,
          state: r.state,
          decidedBy: r.decided_by,
          pubkey: r.pubkey || undefined,
          reason: r.reason ?? '',
          decidedAt: new Date(r.decided_at).toISOString(),
        }
      : null;
  }

  async setLeadDecision(leadId: string, decision: Omit<LeadDecision, 'leadId' | 'decidedAt'> | null): Promise<void> {
    if (decision === null) {
      await this.pool.query(`DELETE FROM lead_decisions WHERE lead_id = $1`, [leadId]);
      return;
    }
    await this.pool.query(
      `INSERT INTO lead_decisions (lead_id, state, decided_by, pubkey, reason, decided_at)
       VALUES ($1, $2, $3, $4, $5, NOW())
       ON CONFLICT (lead_id) DO UPDATE SET state = EXCLUDED.state, decided_by = EXCLUDED.decided_by,
         pubkey = EXCLUDED.pubkey, reason = EXCLUDED.reason, decided_at = NOW()`,
      [leadId, decision.state, decision.decidedBy, decision.pubkey ?? null, decision.reason],
    );
  }

  async setContactFlag(contact: Contact, flag: Omit<ContactFlag, 'type' | 'value' | 'createdAt'> | null): Promise<void> {
    if (flag === null) {
      await this.pool.query(`DELETE FROM contact_flags WHERE type = $1 AND value = $2`, [contact.type, contact.value]);
      return;
    }
    await this.pool.query(
      `INSERT INTO contact_flags (type, value, flag, pubkey, reason) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (type, value) DO UPDATE SET flag = EXCLUDED.flag, pubkey = EXCLUDED.pubkey, reason = EXCLUDED.reason`,
      [contact.type, contact.value, flag.flag, flag.pubkey ?? null, flag.reason],
    );
  }

  async getContactFlags(contacts: Contact[]): Promise<ContactFlag[]> {
    if (!contacts.length) return [];
    const res = await this.pool.query(
      `SELECT f.* FROM contact_flags f
       JOIN jsonb_to_recordset($1::jsonb) AS c(type TEXT, value TEXT) ON f.type = c.type AND f.value = c.value`,
      [JSON.stringify(contacts.map((c) => ({ type: c.type, value: c.value })))],
    );
    return res.rows.map((r) => ({
      type: r.type,
      value: r.value,
      flag: r.flag,
      pubkey: r.pubkey || undefined,
      reason: r.reason ?? '',
      createdAt: new Date(r.created_at).toISOString(),
    }));
  }

  async markLeadConfirmed(id: string, at: string): Promise<void> {
    await this.pool.query(`UPDATE leads SET confirmed_at = $1 WHERE id = $2 AND confirmed_at IS NULL`, [new Date(at), id]);
  }

  async listLeadsToCheck(options: { hosts: string[]; limit: number; createdAfter: string }): Promise<Array<Pick<Lead, 'id' | 'url' | 'createdAt' | 'type'>>> {
    if (!options.hosts.length) return [];
    // Fresh posts close fastest: every 6 hours in the first two days, daily for a week, then every three days.
    // LATERAL per host lets Postgres walk idx_leads_liveness_host in index order and stop at LIMIT per host.
    const result = await this.pool.query(
      `SELECT r.id, r.url, r.created_at, r.type
         FROM unnest($2::text[]) AS h(host)
         CROSS JOIN LATERAL (
           SELECT id, url, created_at, type, checked_at FROM leads
            WHERE state = 'active' AND url IS NOT NULL
              AND lower(substring(url from '^https?://([^/:]+)')) = h.host
              AND created_at >= $1::timestamptz
              AND (checked_at IS NULL OR checked_at < NOW() - CASE
                    WHEN created_at > NOW() - INTERVAL '2 days' THEN INTERVAL '6 hours'
                    WHEN created_at > NOW() - INTERVAL '7 days' THEN INTERVAL '1 day'
                    ELSE INTERVAL '3 days' END)
            ORDER BY checked_at NULLS FIRST, created_at DESC
            LIMIT $3
         ) r
        ORDER BY r.checked_at NULLS FIRST, r.created_at DESC
        LIMIT $3`,
      [options.createdAfter, options.hosts.map((h) => h.toLowerCase()), options.limit],
    );
    return result.rows.map((r) => ({ id: r.id, url: r.url, createdAt: new Date(r.created_at).toISOString(), type: r.type }));
  }

  async markLeadChecked(id: string, at: Date = new Date()): Promise<void> {
    await this.pool.query(`UPDATE leads SET checked_at = $1 WHERE id = $2`, [at.toISOString(), id]);
  }

  async updateLeadQuality(id: string, type: LeadType, flags: string[]): Promise<void> {
    await this.pool.query(
      `UPDATE leads SET type = $2,
         metadata_json = CASE WHEN $3::jsonb = '[]'::jsonb THEN COALESCE(metadata_json, '{}'::jsonb) - 'qualityFlags'
                              ELSE COALESCE(metadata_json, '{}'::jsonb) || jsonb_build_object('qualityFlags', $3::jsonb) END
       WHERE id = $1`,
      [id, type, JSON.stringify(flags)],
    );
  }

  async sourceActivity(options: { sourceId: string; byChannel?: boolean }): Promise<SourceActivity[]> {
    const group = options.byChannel ? 'source_channel_title' : `''`;
    const result = await this.pool.query(
      `SELECT ${group} AS title, count(*)::int AS total, max(created_at) AS last_at,
         count(*) FILTER (WHERE created_at > now() - interval '1 day')::int AS day,
         count(*) FILTER (WHERE created_at > now() - interval '7 days')::int AS week
       FROM leads WHERE source_id = $1 GROUP BY 1 ORDER BY week DESC, total DESC LIMIT 30`,
      [options.sourceId],
    );
    return result.rows.map((r) => ({ title: r.title || undefined, day: r.day, week: r.week, total: r.total, lastAt: r.last_at ? new Date(r.last_at).toISOString() : undefined }));
  }

  async getUserByHandle(handle: string): Promise<UserRecord | null> {
    const res = await this.pool.query(
      `SELECT id, github_id, handle, role, created_at, github_created_at, public_profile FROM app_users WHERE lower(handle) = lower($1) AND banned_at IS NULL`,
      [handle],
    );
    return res.rows[0] ? rowToUser(res.rows[0]) : null;
  }

  async listUsers(limit: number): Promise<UserRecord[]> {
    const res = await this.pool.query(
      `SELECT id, github_id, handle, role, created_at, github_created_at, public_profile FROM app_users WHERE banned_at IS NULL ORDER BY id LIMIT $1`,
      [limit],
    );
    return res.rows.map(rowToUser);
  }

  async setUserPublic(id: number, value: boolean): Promise<void> {
    await this.pool.query(`UPDATE app_users SET public_profile = $2 WHERE id = $1`, [id, value]);
  }

  async updateLeadMoney(id: string, money: LeadMoney): Promise<void> {
    await this.pool.query(
      `UPDATE leads SET budget = $2, currency = COALESCE($3, currency), payment_period = COALESCE($4, payment_period),
         raw_salary = $5, normalized_usd_min = $6, normalized_usd_max = $7, skills_json = $8::jsonb,
         city = COALESCE($9, city)
       WHERE id = $1`,
      [id, money.budget ?? null, money.currency ?? null, money.paymentPeriod ?? null, money.rawSalary ?? null, money.normalizedUsdMin ?? null, money.normalizedUsdMax ?? null, JSON.stringify(money.skills), money.city ?? null],
    );
  }

  async updateLeadState(id: string, state: LeadState): Promise<void> {
    await this.pool.query(`UPDATE leads SET state = $1 WHERE id = $2`, [state, id]);
  }

  async listBoardLeads(options: { sourceId: string; externalIdPrefix: string; createdAfter: string; limit: number }): Promise<Array<Pick<Lead, 'id' | 'externalId' | 'state'>>> {
    const result = await this.pool.query(
      `SELECT id, external_id, state FROM leads
        WHERE source_id = $1 AND external_id LIKE $2 ESCAPE '\\' AND created_at >= $3::timestamptz
        ORDER BY created_at DESC LIMIT $4`,
      // A literal prefix: `_` and `%` in it are characters, not LIKE wildcards.
      [options.sourceId, `${options.externalIdPrefix.replace(/[\\%_]/g, '\\$&')}%`, options.createdAfter, options.limit],
    );
    return result.rows.map((r) => ({ id: r.id, externalId: r.external_id || undefined, state: (r.state as LeadState) || 'active' }));
  }

  async saveLeadFacts(id: string, facts: PageFacts, fill: LeadFactsFill): Promise<void> {
    const hasPay = fill.normalizedUsdMin !== undefined || fill.normalizedUsdMax !== undefined;
    // Pay from the page fills only a lead with no pay of its own.
    const empty = `$4 AND normalized_usd_min IS NULL AND normalized_usd_max IS NULL`;
    await this.pool.query(
      `UPDATE leads SET
         metadata_json = COALESCE(metadata_json, '{}'::jsonb) || jsonb_build_object('facts', $2::jsonb),
         author = COALESCE(author, $3),
         budget = CASE WHEN ${empty} THEN $5 ELSE budget END,
         currency = CASE WHEN ${empty} THEN $6 ELSE currency END,
         payment_period = CASE WHEN ${empty} THEN $7 ELSE payment_period END,
         raw_salary = CASE WHEN ${empty} THEN $8 ELSE raw_salary END,
         normalized_usd_min = CASE WHEN ${empty} THEN $9 ELSE normalized_usd_min END,
         normalized_usd_max = CASE WHEN ${empty} THEN $10 ELSE normalized_usd_max END
       WHERE id = $1`,
      [
        id,
        JSON.stringify(facts),
        fill.author ?? null,
        hasPay,
        fill.budget ?? null,
        fill.currency ?? 'RUB',
        fill.paymentPeriod ?? 'monthly',
        fill.rawSalary ?? null,
        fill.normalizedUsdMin ?? null,
        fill.normalizedUsdMax ?? null,
      ],
    );
  }

  async listLeadsForResearch(options: { from: string; to: string; limit: number; afterId?: string }): Promise<Lead[]> {
    const result = await this.pool.query(
      // Company career pages are many and long, and only their head matters to the report.
      `SELECT id, source_id, external_id, url, canonical_url, title,
              left(text, CASE WHEN source_id IN (SELECT id FROM sources WHERE kind = 'ats') THEN $5::int ELSE $6::int END) AS text, author, city,
              budget, currency, category, skills_json, is_remote, workplace_type, metadata_json, published_at, fingerprint,
              title_key, status, score, reasons_json, created_at, delivered_at, type, raw_salary, payment_period,
              normalized_usd_min, normalized_usd_max, state, contacts_json, source_platform, source_channel,
              source_channel_title, source_visibility, source_message_id, confirmed_at,
              votes_up, votes_down, votes_scam, votes_closed,
              (SELECT array_agg(DISTINCT s.source_id) FROM lead_sightings s WHERE s.lead_id = leads.id) AS seen_by
         FROM leads
        WHERE COALESCE(published_at, created_at) >= $1::timestamptz AND COALESCE(published_at, created_at) < $2::timestamptz
          AND state NOT IN ('hidden_junk', 'hidden_scam') AND status NOT IN ('rejected', 'failed')
          AND NOT (COALESCE(metadata_json->'qualityFlags', '[]'::jsonb) ?| ARRAY['channel_ad', 'digest', 'mlm'])
          -- Pages follow the primary key: all pages together walk the table once, where an
          -- order by date would sort the whole period again for every page.
          AND ($4::text IS NULL OR id > $4::text)
        ORDER BY id
        LIMIT $3`,
      // The same head cold compaction keeps (RESEARCH_TEXT_HEAD): compacted leads read identically.
      [options.from, options.to, options.limit, options.afterId ?? null, RESEARCH_TEXT_HEAD.ats, RESEARCH_TEXT_HEAD.other],
    );
    return result.rows.map((r) => ({ ...this.rowToLead(r), seenBy: (r.seen_by as string[] | null) ?? [] }));
  }

  async listLeadsForModel(options: { limit: number; since: string; version: number; withPayFirst?: boolean }): Promise<Array<Pick<Lead, 'id' | 'title' | 'text' | 'type'>>> {
    // Production queue: no normalized pay yet, but the text still hints at money — skip the ~47% already filled by rules.
    // Calibration (withPayFirst) keeps the old broader set so agreement with rules can be scored.
    const moneyRegex = `(₽|\\$|€|руб|usd|eur|оклад|бюджет|з[./\\s]?п\\b|тысяч|\\d[\\d\\s\\u00a0]{2,}[кk]\\b)`;
    if (options.withPayFirst) {
      const result = await this.pool.query(
        `SELECT id, title, left(text, 2500) AS text, type FROM leads
          WHERE created_at >= $1::timestamptz
            AND state NOT IN ('hidden_junk', 'hidden_scam') AND status NOT IN ('rejected', 'failed')
            AND COALESCE((metadata_json->'model'->>'v')::int, 0) < $2
          ORDER BY (type = 'gig') DESC, (title ~ '[А-Яа-яЁё]') DESC,
            (normalized_usd_min IS NULL AND normalized_usd_max IS NULL) ASC, created_at DESC
          LIMIT $3`,
        [options.since, options.version, options.limit],
      );
      return result.rows.map((r) => ({ id: r.id, title: r.title, text: r.text, type: r.type === 'job' ? 'job' : 'gig' }));
    }

    // Walk idx_leads_model_queue per (v, type) in created_at DESC order so Postgres stops
    // immediately after finding `limit` candidates instead of scanning & sorting 300k+ rows.
    const collected: Array<{ id: string; title: string; text: string; type: 'job' | 'gig' }> = [];
    const seen = new Set<string>();
    const sampleLimit = Math.max(options.limit * 4, 40);
    for (const leadType of ['gig', 'job'] as const) {
      for (let v = 0; v < options.version && collected.length < options.limit; v++) {
        const res = await this.pool.query(
          `SELECT id, title, left(text, 2500) AS text, type FROM leads
            WHERE created_at >= $1::timestamptz
              AND state NOT IN ('hidden_junk', 'hidden_scam') AND status NOT IN ('rejected', 'failed')
              AND normalized_usd_min IS NULL AND normalized_usd_max IS NULL
              AND COALESCE((metadata_json->'model'->>'v')::int, 0) = $2
              AND type = $3
              AND (title || E'\\n' || left(text, 2500)) ~* $4
            ORDER BY created_at DESC
            LIMIT $5`,
          [options.since, v, leadType, moneyRegex, sampleLimit],
        );
        const rows = res.rows
          .map((r) => ({ id: String(r.id), title: String(r.title), text: String(r.text), type: (r.type === 'job' ? 'job' : 'gig') as 'job' | 'gig' }))
          .sort((a, b) => Number(/[А-Яа-яЁё]/.test(b.title)) - Number(/[А-Яа-яЁё]/.test(a.title)));
        for (const row of rows) {
          if (seen.has(row.id)) continue;
          seen.add(row.id);
          collected.push(row);
          if (collected.length >= options.limit) break;
        }
      }
    }
    return collected;
  }

  async saveLeadModelFacts(id: string, stored: unknown, options?: { applyToLead?: boolean }): Promise<void> {
    await this.pool.query(
      `UPDATE leads SET metadata_json = COALESCE(metadata_json, '{}'::jsonb) || jsonb_build_object('model', $2::jsonb) WHERE id = $1`,
      [id, JSON.stringify(stored)],
    );

    const rawStored = stored as { facts?: ModelFacts } | undefined;
    const facts = rawStored?.facts;
    if (facts && facts.confidence >= MIN_CONFIDENCE && facts.isPost === false) {
      const reason = `model:not_a_post:${facts.confidence.toFixed(2)}`;
      await this.pool.query(
        `UPDATE leads
            SET status = CASE WHEN status IN ('new', 'delivered') THEN 'rejected' ELSE status END,
                reasons_json = CASE
                  WHEN COALESCE(reasons_json, '[]'::jsonb) @> jsonb_build_array($2::text) THEN reasons_json
                  ELSE COALESCE(reasons_json, '[]'::jsonb) || jsonb_build_array($2::text)
                END
          WHERE id = $1`,
        [id, reason],
      );
      return;
    }
    if (options?.applyToLead && facts && facts.confidence >= MIN_CONFIDENCE && facts.isPost !== false) {
      await this.applyLeadModelEnrichment(id, facts);
    }
  }

  private async applyLeadModelEnrichment(id: string, facts: ModelFacts): Promise<void> {
    const client = await this.pool.connect();
    const unguard = guardCheckedOutClient(client);
    try {
      await client.query('BEGIN');

      // 1. Merge skills if provided
      if (facts.skills && Array.isArray(facts.skills) && facts.skills.length > 0) {
        const cleanedSkills = facts.skills
          .map((s) => (typeof s === 'string' ? s.trim() : ''))
          .filter((s) => s.length > 0 && s.length <= 40)
          .slice(0, 15);
        if (cleanedSkills.length > 0) {
          await client.query(
            `UPDATE leads
             SET skills_json = (
               SELECT COALESCE(jsonb_agg(DISTINCT elem), '[]'::jsonb)
               FROM (
                 SELECT jsonb_array_elements_text(COALESCE(skills_json, '[]'::jsonb)) AS elem
                 UNION
                 SELECT unnest($2::text[]) AS elem
               ) t
               WHERE elem IS NOT NULL AND length(elem) > 0
             )
             WHERE id = $1`,
            [id, cleanedSkills],
          );
        }
      }

      // 2. Normalise and apply salary if lead has no normalized USD pay
      if (facts.currency && (facts.payMin || facts.payMax)) {
        const periodSuffix =
          facts.period === 'hour'
            ? ' per hour'
            : facts.period === 'year'
              ? ' per year'
              : facts.period === 'project'
                ? ' fixed'
                : '';
        const rawSalaryStr = `${facts.payMin ?? ''}${facts.payMax && facts.payMax !== facts.payMin ? `–${facts.payMax}` : ''} ${facts.currency}${periodSuffix}`.trim();
        const salaryInfo = normalizeSalary({
          text: '',
          rawSalary: rawSalaryStr,
          budget: facts.payMax ?? facts.payMin,
          currency: facts.currency,
          type: facts.postType ?? 'job',
        });
        if (!salaryInfo.implausible && (salaryInfo.normalizedUsdMin !== undefined || salaryInfo.normalizedUsdMax !== undefined)) {
          await client.query(
            `UPDATE leads SET
               budget = CASE WHEN budget IS NULL THEN $2 ELSE budget END,
               currency = $3,
               payment_period = $4,
               raw_salary = CASE WHEN raw_salary IS NULL THEN $5 ELSE raw_salary END,
               normalized_usd_min = CASE WHEN normalized_usd_min IS NULL THEN $6 ELSE normalized_usd_min END,
               normalized_usd_max = CASE WHEN normalized_usd_max IS NULL THEN $7 ELSE normalized_usd_max END
             WHERE id = $1 AND normalized_usd_min IS NULL AND normalized_usd_max IS NULL`,
            [
              id,
              facts.payMax ?? facts.payMin ?? null,
              salaryInfo.currency ?? facts.currency,
              salaryInfo.paymentPeriod ?? 'monthly',
              salaryInfo.rawSalary ?? rawSalaryStr,
              salaryInfo.normalizedUsdMin ?? null,
              salaryInfo.normalizedUsdMax ?? null,
            ],
          );
        }
      }

      // 3. Company
      if (facts.company && facts.company.trim()) {
        await client.query(
          `UPDATE leads SET company = $2 WHERE id = $1 AND (company IS NULL OR company = '')`,
          [id, facts.company.trim().slice(0, 120)],
        );
      }

      // 4. City
      if (facts.city && facts.city.trim()) {
        await client.query(
          `UPDATE leads SET city = $2 WHERE id = $1 AND (city IS NULL OR city = '')`,
          [id, facts.city.trim().slice(0, 60)],
        );
      }

      // 5. Remote format
      if (facts.remote === true) {
        await client.query(
          `UPDATE leads SET is_remote = true, workplace_type = 'remote' WHERE id = $1`,
          [id],
        );
      }

      // 6. Direction / role if empty or other
      if (facts.role && facts.role !== 'other') {
        await client.query(
          `UPDATE leads SET direction = $2, role = COALESCE(role, $2)
           WHERE id = $1 AND (direction IS NULL OR direction = '' OR direction = 'other')`,
          [id, facts.role],
        );
      }

      // 7. Seniority grade
      if (facts.grade && ['intern', 'junior', 'middle', 'senior', 'lead'].includes(facts.grade)) {
        await client.query(
          `UPDATE leads SET grade = $2 WHERE id = $1 AND (grade IS NULL OR grade = '')`,
          [id, facts.grade],
        );
      }

      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      unguard();
      client.release();
    }
  }

  async getResearchSnapshot(period: string): Promise<{ report: unknown; createdAt: string } | null> {
    const result = await this.pool.query(`SELECT report, created_at FROM research_snapshots WHERE period = $1`, [period]);
    const row = result.rows[0];
    return row ? { report: row.report, createdAt: new Date(row.created_at).toISOString() } : null;
  }

  async saveResearchSnapshot(period: string, report: unknown): Promise<void> {
    await this.pool.query(
      `INSERT INTO research_snapshots (period, report) VALUES ($1, $2::jsonb)
       ON CONFLICT (period) DO UPDATE SET report = EXCLUDED.report, created_at = now()`,
      [period, JSON.stringify(report)],
    );
  }

  async saveResearchDaily(day: string, rows: ResearchDailyRow[]): Promise<void> {
    const client = await this.pool.connect();
    const unguard = guardCheckedOutClient(client);
    try {
      await client.query('BEGIN');
      await client.query('DELETE FROM research_daily WHERE day = $1::date', [day]);
      if (rows.length) {
        await client.query(
          `INSERT INTO research_daily (day, type, platform, role, scope, n, panel_n)
           SELECT $1::date, r.type, r.platform, r.role, r.scope, r.n, COALESCE(r."panelN", 0)
             FROM jsonb_to_recordset($2::jsonb) AS r(type text, platform text, role text, scope text, n int, "panelN" int)`,
          [day, JSON.stringify(rows)],
        );
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      unguard();
      client.release();
    }
  }

  async listResearchDaily(from: string, to: string): Promise<ResearchDailyRow[]> {
    const result = await this.pool.query(
      `SELECT to_char(day, 'YYYY-MM-DD') AS day, type, platform, role, scope, n, panel_n FROM research_daily
        WHERE day >= $1::date AND day < $2::date ORDER BY day`,
      [from, to],
    );
    return result.rows.map((r) => ({ day: r.day, type: r.type, platform: r.platform, role: r.role, scope: r.scope, n: Number(r.n), panelN: Number(r.panel_n) }));
  }

  async lastResearchDay(): Promise<string | undefined> {
    const result = await this.pool.query(`SELECT to_char(max(day), 'YYYY-MM-DD') AS day FROM research_daily`);
    return result.rows[0]?.day ?? undefined;
  }

  async listResearchSnapshots(): Promise<Array<{ period: string; createdAt: string }>> {
    const result = await this.pool.query(`SELECT period, created_at FROM research_snapshots ORDER BY period DESC`);
    return result.rows.map((r) => ({ period: r.period, createdAt: new Date(r.created_at).toISOString() }));
  }


  /**
   * The feed filtered by ISCO-08 occupation. The occupation is a heuristic over title, skills
   * and direction (classifyIsco08) with no column behind it, so the predicate runs here, inside
   * the store, over the same SQL filters and order, scanning batch by batch until the page is
   * full: LIMIT, OFFSET and the cursor apply to the matching rows, not to a raw prefix. The
   * cursor mode walks a keyset (created_at, id); other orders page by OFFSET (capped at 10k).
   */
  private async feedByOccupation(options: FeedOptions): Promise<Lead[]> {
    const codes = options.occupationCodes ?? [];
    const limit = Math.max(1, Math.min(options.limit ?? 50, 5000));
    let skip = Math.max(0, Math.min(Math.floor(options.offset ?? 0), 10_000));
    const batch = 1000;
    const maxScanned = 20_000;
    const out: Lead[] = [];
    let after = options.after;
    let offset = 0;
    for (let scanned = 0; scanned < maxScanned && out.length < limit;) {
      const rows = await this.queryLeads({ ...options, occupationCodes: undefined, limit: batch, offset: after ? 0 : offset, after }, true);
      scanned += rows.length;
      for (const lead of rows) {
        if (!matchesOccupationCodes(lead, codes)) continue;
        if (skip > 0) { skip--; continue; }
        out.push(lead);
        if (out.length >= limit) break;
      }
      if (rows.length < batch) break;
      if (after) {
        const last = rows.at(-1)!;
        after = { createdAt: last.createdAt, id: last.id };
      } else {
        offset += rows.length;
        if (offset > 10_000) break;
      }
    }
    return out;
  }
}

function parseJsonArray(value: unknown): any[] {
  if (Array.isArray(value)) return value;
  if (typeof value === 'string' && value) {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

function rowToParticipant(r: any): ParticipantRecord {
  return {
    pubkey: r.pubkey,
    githubUserId: r.github_user_id !== null && r.github_user_id !== undefined ? Number(r.github_user_id) : undefined,
    profile: r.profile_json && typeof r.profile_json === 'object' ? r.profile_json : {},
    bannedAt: r.banned_at ? new Date(r.banned_at).toISOString() : undefined,
    bannedReason: r.banned_reason || undefined,
    createdAt: new Date(r.created_at).toISOString(),
    lastSeenAt: new Date(r.last_seen_at).toISOString(),
    rating: r.rating !== null && r.rating !== undefined ? Number(r.rating) : 0,
  };
}

function rowToUser(r: any): UserRecord {
  return {
    id: Number(r.id),
    githubId: Number(r.github_id),
    handle: r.handle,
    role: r.role,
    createdAt: new Date(r.created_at).toISOString(),
    githubCreatedAt: r.github_created_at ? new Date(r.github_created_at).toISOString() : undefined,
    publicProfile: r.public_profile !== false,
  };
}

function rowToSignal(r: any): SignalRecord {
  return {
    leadId: r.lead_id,
    pubkey: r.pubkey,
    signal: r.signal,
    comment: r.comment ?? '',
    eventId: r.event_id || undefined,
    createdAt: new Date(r.created_at).toISOString(),
  };
}

function rowToObservation(r: any): ObservationRecord {
  return {
    eventId: r.event_id,
    leadId: r.lead_id,
    pubkey: r.pubkey,
    platform: r.platform,
    channel: r.channel,
    channelTitle: r.channel_title || undefined,
    visibility: r.visibility,
    messageId: r.message_id || undefined,
    isFirst: Boolean(r.is_first),
    archived: Boolean(r.archived),
    receivedAt: new Date(r.received_at).toISOString(),
  };
}
