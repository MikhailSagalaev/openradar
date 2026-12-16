// First: outgoing TLS must use groups every network lets through (see net/tls.ts).
import '../net/tls.ts';
import { Command } from 'commander';
import { createHash, randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Lead, LeadStatus, SourceConfig, SourceKind, SourceRecord } from '../core/types.ts';
import { pollAll, pollSource, type PollDeps, type PollSummary } from '../pipeline/poll.ts';
import { retitleLeads } from '../pipeline/retitle.ts';
import { rekeyTitles } from '../pipeline/rekey.ts';
import { scoreSource } from '../core/source-quality.ts';
import { fillEmployers } from '../pipeline/reemployers.ts';
import { rescoreLeads } from '../pipeline/rescore.ts';
import { refilterLeads } from '../pipeline/refilter.ts';
import { reclassifyLeads } from '../pipeline/reclassify.ts';
import { detectSilentDrops } from '../core/source-health.ts';
import { auditSourceRobots, robotsMarkdown } from '../pipeline/robots-audit.ts';
import { PollRunner } from '../pipeline/runner.ts';
import { filterJobspyLeads, jobspyCsv, parseExportSince, siteSlugFor } from '../core/jobspy.ts';
import { accessPolicyFromEnv, createRuntime, type Runtime } from '../runtime.ts';
import { delayMinutes, visibleBefore } from '../core/access.ts';
import { createApp, startSubscriptionBot, subscriptionDeps, userTelegramDeps } from '../server/app.ts';
import { pollUserTelegramSources } from '../pipeline/user-telegram.ts';
import { deliverDueSubscriptions, deliverLeadClosedToSubscriptions, telegramApi } from '../pipeline/subscriptions.ts';
import { leadEvents } from '../core/events.ts';
import { startServer } from '../server/index.ts';
import { flushUsage, stopUsageFlush } from '../server/usage.ts';
import { SOURCE_PRESETS } from '../sources/presets.ts';
import { loadEnv } from '../config.ts';
import { runMigrations } from '../store/migrator.ts';
import { VERSION } from '../version.ts';
import { generateConnector } from './generator.ts';
import { INDEXNOW_MAX_URLS, isValidIndexNowKey, submitIndexNow } from '../net/indexnow.ts';
import { selectProxyUrl } from '../net/proxy.ts';

const SOURCE_KINDS: SourceKind[] = ['rss', 'telegram', 'telegram-account', 'kwork', 'webhook', 'imap', 'trudvsem'];

interface AddSourceOptions {
  share?: boolean;
  kind: string;
  title: string;
  url?: string;
  channel?: string;
  chat: string[];
  sessionEnv?: string;
  city?: string;
  category?: string;
  include: string[];
  exclude: string[];
  minBudget?: string;
  maxAge?: string;
  limit?: string;
  trust?: string;
  token?: string;
  disabled?: boolean;

  host?: string;
  port?: string;
  user?: string;
  passwordEnv?: string;
  mailbox?: string;
  sinceDays?: string;
  subject: string[];
  from: string[];
  markSeen?: boolean;
  secure?: boolean;
}

interface ServeOptions {
  port?: string;
  noScheduler?: boolean;
}

interface RunOptions {
  interval?: string;
  once?: boolean;
}

function fail(message: string): never {
  console.error(`error: ${message}`);
  process.exit(1);
}

function collect(value: string, previous: string[]): string[] {
  return previous.concat(value);
}

function numberOption(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function table(headers: string[], rows: string[][]): string {
  const widths = headers.map((header, index) =>
    Math.max(header.length, ...rows.map((row) => (row[index] ?? '').length)),
  );
  const headerLine = headers.map((header, index) => header.padEnd(widths[index] ?? 0)).join('  ');
  const divider = widths.map((width) => '-'.repeat(width)).join('  ');
  const body = rows
    .map((row) => row.map((cell, index) => (cell ?? '').padEnd(widths[index] ?? 0)).join('  '))
    .join('\n');
  return [headerLine, divider, body].filter(Boolean).join('\n');
}

function pollDeps(runtime: Runtime): PollDeps {
  return {
    store: runtime.store,
    sinks: runtime.sinks,
    classifier: runtime.classifier,
    logger: runtime.logger,
    env: runtime.env,
    fetchImpl: runtime.fetchImpl,
    similar: runtime.similar,
    sources: runtime.sources,
    services: runtime.services,
    keenable: runtime.keenable,
  };
}

function printSummaries(summaries: PollSummary[]): void {
  if (!summaries.length) {
    console.log('Нет включённых источников для опроса.');
    return;
  }
  const rows = summaries.map((summary) => [
    summary.sourceTitle,
    String(summary.found),
    String(summary.inserted),
    String(summary.duplicates),
    String(summary.rejected),
    String(summary.delivered),
    String(summary.failed),
    `${summary.durationMs}ms`,
    summary.error ?? '',
  ]);
  console.log(
    table(
      ['Источник', 'Найдено', 'Новых', 'Дубли', 'Отклонено', 'Доставлено', 'Ошибок', 'Время', 'Ошибка'],
      rows,
    ),
  );
}

function printLeads(leads: Lead[]): void {
  if (!leads.length) {
    console.log('Лидов нет.');
    return;
  }
  const rows = leads.map((lead) => [
    lead.id.slice(0, 8),
    String(lead.score),
    lead.status,
    lead.city ?? '—',
    typeof lead.budget === 'number' ? String(lead.budget) : '—',
    lead.title.slice(0, 60),
    lead.url ?? '',
  ]);
  console.log(table(['ID', 'Рейтинг', 'Статус', 'Город', 'Бюджет', 'Заголовок', 'URL'], rows));
}

function configSummary(source: SourceRecord): string {
  const value =
    source.config.channel ??
    source.config.url ??
    (source.config.categoryId ? `category ${source.config.categoryId}` : undefined);
  return value ? String(value) : '—';
}

/**
 * Absolute URLs of the catalogue, employer and research pages, read from the site's own
 * static sitemap. Freshness-based submission never reaches them: an employer page appears
 * when its first vacancy arrives and is not a new lead, so it needs its own announcement.
 */
async function staticSitemapUrls(base: string): Promise<string[]> {
  const urls: string[] = [];
  for (const file of ['static.xml', 'employers.xml']) {
    try {
      const res = await fetch(`${base}/sitemaps/${file}`, { signal: AbortSignal.timeout(20_000) });
      if (!res.ok) {
        if (file === 'static.xml' || res.status !== 404) {
          console.error(`Статический sitemap ${file} ответил HTTP ${res.status}: страницы не отправлены.`);
        }
        continue;
      }
      const xml = await res.text();
      for (const match of xml.matchAll(/<loc>([^<]+)<\/loc>/g)) {
        const url = match[1]!.trim();
        if (url.startsWith(`${base}/`)) urls.push(url);
      }
    } catch (err) {
      console.error(`Статический sitemap ${file} недоступен: ${(err as Error).message}.`);
    }
  }
  return [...new Set(urls)];
}

async function withRuntime<T>(fn: (runtime: Runtime) => Promise<T> | T): Promise<T> {
  const runtime = await createRuntime();
  try {
    return await fn(runtime);
  } finally {
    await runtime.store.close();
  }
}

async function sleep(ms: number, stopped: () => boolean): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end && !stopped()) {
    await new Promise((resolveSleep) => setTimeout(resolveSleep, Math.min(500, end - Date.now())));
  }
}

function buildProgram(): Command {
  const program = new Command();
  program
    .name('radar')
    .description('Self-hosted lead pipeline for public order sources')
    .version(VERSION);

  program
    .command('migrate')
    .description('Apply database migrations in PostgreSQL')
    .action(async () => {
      const env = loadEnv();
      if (!env.DATABASE_URL) {
        fail('DATABASE_URL is not configured in .env');
      }
      console.log('Выполняем миграции базы данных...');
      try {
        const result = await runMigrations(env.DATABASE_URL);
        if (result.applied.length === 0) {
          console.log('Схема базы данных уже актуальна (миграций нет).');
        } else {
          console.log(`Успешно применены миграции: ${result.applied.join(', ')}`);
        }
      } catch (err) {
        fail(`Ошибка миграции: ${err instanceof Error ? err.message : String(err)}`);
      }
    });

  program
    .command('setup')
    .description('Create .env from .env.example with fresh secrets (does not overwrite an existing .env)')
    .action(async () => {
      const examplePath = resolve('.env.example');
      const envPath = resolve('.env');
      if (existsSync(envPath)) {
        fail('.env уже существует — секреты в нём менять не нужно.');
      }
      if (!existsSync(examplePath)) fail('.env.example не найден — запустите из корня репозитория.');
      const adminToken = randomBytes(32).toString('hex');
      const dbPassword = randomBytes(24).toString('hex');
      const contents = readFileSync(examplePath, 'utf8')
        .replace(/^RADAR_ADMIN_TOKEN=.*/m, `RADAR_ADMIN_TOKEN=${adminToken}`)
        .replace(/^POSTGRES_PASSWORD=.*/m, `POSTGRES_PASSWORD=${dbPassword}`)
        .replace(/^DATABASE_URL=.*/m, `DATABASE_URL=postgres://radar:${dbPassword}@postgres:5432/radar`);
      writeFileSync(envPath, contents, 'utf8');
      console.log('Создан .env: свежие RADAR_ADMIN_TOKEN, POSTGRES_PASSWORD и DATABASE_URL.');
      console.log('Дальше (persistent node):');
      console.log('  docker compose run --rm radar migrate');
      console.log('  docker compose up -d');
      console.log('Или по-быстрому без базы:  pnpm dev serve');
    });

  program
    .command('backfill-remote')
    .description('Fill is_remote_effective in small batches after migration 049')
    .option('--batches <n>', 'Batch rounds of 2000 rows', '50')
    .action(async (options: { batches: string }) => {
      await withRuntime(async (runtime) => {
        if (!runtime.store.backfillRemoteEffective) fail('Postgres store is required');
        const filled = await runtime.store.backfillRemoteEffective(Number(options.batches) || 50);
        console.log(`Заполнено ${filled}.`);
      });
    });

  program
    .command('retitle')
    .description('Recompute titles of stored leads that still open with channel hashtags')
    .option('--limit <n>', 'Max leads to check', '5000')
    .action(async (options: { limit: string }) => {
      await withRuntime(async (runtime) => {
        const summary = await retitleLeads(runtime.store, { limit: Number(options.limit) || 5000 });
        console.log(`Проверено ${summary.checked}, переименовано ${summary.retitled}.`);
      });
    });

  const decide = program.command('decide').description('Decision model: answers about posts, kept apart from the feed');
  decide
    .command('run')
    .description('Ask the model about new posts now')
    .option('--limit <n>', 'Posts', '100')
    .action(async (options: { limit: string }) => {
      await withRuntime(async (runtime) => {
        const { runDecisions, decisionsEnabled } = await import('../pipeline/decide.ts');
        if (!decisionsEnabled(runtime.env)) fail('Set RADAR_DECIDE_ENABLED=true and a key');
        const summary = await runDecisions({ store: runtime.store, env: runtime.env, logger: runtime.logger, fetchImpl: fetch }, Number(options.limit) || 100);
        console.log(`Спрошено ${summary.asked}, сохранено ${summary.saved}, ошибок ${summary.failed}, токенов ${summary.tokens}${summary.stopped ? `, остановлено: HTTP ${summary.stopped}` : ''}`);
      });
    });
  decide
    .command('apply')
    .description('Act on stored answers: needs RADAR_DECIDE_APPLY')
    .option('--limit <n>', 'Answers', '20000')
    .action(async (options: { limit: string }) => {
      await withRuntime(async (runtime) => {
        const { applyDecisions } = await import('../pipeline/decide.ts');
        const done = await applyDecisions({ store: runtime.store, env: runtime.env, logger: runtime.logger, fetchImpl: fetch }, Number(options.limit) || 20000);
        console.log(`Скрыто ${done.hidden}, закрыто ${done.closed}, оценка изменена у ${done.moved}`);
      });
    });
  decide
    .command('eval')
    .description('Compare the answers with posts checked by hand')
    .action(async () => {
      await withRuntime(async (runtime) => {
        const { scoreDecisions } = await import('../core/decisions.ts');
        const score = scoreDecisions((await runtime.store.listLabelledDecisions?.()) ?? []);
        console.log(JSON.stringify(score, null, 2));
      });
    });

  program
    .command('redirections')
    .description('Fill the direction of every stored post with the current rule')
    .action(async () => {
      await withRuntime(async (runtime) => {
        const { fillDirections } = await import('../pipeline/redirections.ts');
        const summary = await fillDirections(runtime.store);
        console.log(`Проверено ${summary.checked}, обновлено ${summary.updated}.`);
      });
    });

  program
    .command('reemployers')
    .description('Fill the employer of every stored vacancy with the current rule')
    .action(async () => {
      await withRuntime(async (runtime) => {
        const summary = await fillEmployers(runtime.store);
        console.log(`Проверено ${summary.checked}, обновлено ${summary.updated}.`);
      });
    });

  program
    .command('rekey')
    .description('Rebuild the dedup key (title_key) of every stored lead with the current rule')
    .action(async () => {
      await withRuntime(async (runtime) => {
        const summary = await rekeyTitles(runtime.store);
        console.log(`Проверено ${summary.checked}, ключ обновлён у ${summary.rekeyed}.`);
      });
    });

  program
    .command('indexnow')
    .description('Announce fresh lead URLs to Bing, Yandex, Seznam and Naver (IndexNow)')
    .option('--hours <n>', 'Window of freshly seen leads, in hours', '24')
    .option('--limit <n>', 'Maximum URLs to submit (IndexNow caps a batch at 10 000)', '5000')
    .option('--apply', 'Actually submit; without it the command only prints what would be sent')
    .option('--pages', 'Also announce the catalogue, employer and research pages from /sitemaps/static.xml and /sitemaps/employers.xml')
    .action(async (options: { hours: string; limit: string; apply?: boolean; pages?: boolean }) => {
      const env = loadEnv();
      const key = env.RADAR_INDEXNOW_KEY;
      const site = env.RADAR_PUBLIC_URL;
      if (!key || !isValidIndexNowKey(key)) {
        console.error('RADAR_INDEXNOW_KEY не задан или неверного формата (8–128 символов [A-Za-z0-9-]).');
        process.exitCode = 1;
        return;
      }
      if (!site) {
        console.error('RADAR_PUBLIC_URL не задан: IndexNow проверяет ключ на хосте каждой ссылки.');
        process.exitCode = 1;
        return;
      }
      const hours = Math.max(1, Number(options.hours) || 24);
      const limit = Math.min(INDEXNOW_MAX_URLS, Math.max(1, Number(options.limit) || 5000));
      // A hub holds fresh leads behind the guest tier delay: /leads/{id} answers 404 until
      // the delay passes. Submitting those URLs teaches the crawlers that the site is broken,
      // so only leads a guest may already open are announced.
      const policy = accessPolicyFromEnv(env);
      const visibleBeforeInstant = visibleBefore({ tier: 'guest' }, policy);
      const since = new Date(Date.now() - hours * 3600_000).toISOString();
      if (visibleBeforeInstant) {
        console.log(`Гостю лид открывается через ${delayMinutes({ tier: 'guest' }, policy)} мин: отправляю только лиды старше этого среза.`);
      }
      await withRuntime(async (runtime) => {
        const leads = await runtime.store.listLeads({
          createdAfter: since,
          ...(visibleBeforeInstant ? { createdBefore: visibleBeforeInstant } : {}),
          limit,
          sort: 'new',
        });
        const base = site.replace(/\/$/, '');
        const leadUrls = leads.map((lead) => `${base}/leads/${lead.id}`);
        // Listings age out of the lead window but the catalogue, employer and research pages
        // change on their own schedule and are never announced by freshness alone. Read the
        // static sitemap so a new employer page reaches the index the day it appears.
        const staticUrls = options.pages
          ? await staticSitemapUrls(base)
          : [];
        const urls = [...new Set([...leadUrls, ...staticUrls])];
        console.log(`Лидов за ${hours} ч: ${leads.length}, страниц каталога: ${staticUrls.length}, URL к отправке: ${urls.length}.`);
        if (!urls.length) return;
        if (!options.apply) {
          console.log('Пробный прогон. Первые 5:');
          for (const url of urls.slice(0, 5)) console.log(`  ${url}`);
          console.log('Добавьте --apply, чтобы отправить.');
          return;
        }
        // IndexNow caps one request at 10 000 URLs. A catalogue announcement carries about
        // 14 000 employer pages plus fresh leads, and a single request trimmed the tail
        // without a word, so those pages were never announced at all.
        let result: { ok: boolean; status: number; submitted: number; error?: string } = {
          ok: true,
          status: 0,
          submitted: 0,
        };
        for (let start = 0; start < urls.length; start += INDEXNOW_MAX_URLS) {
          if (start > 0) await new Promise((resolve) => setTimeout(resolve, 1000));
          const batch = await submitIndexNow({
            siteUrl: base,
            key,
            urls: urls.slice(start, start + INDEXNOW_MAX_URLS),
            proxyUrl: selectProxyUrl(env.RADAR_PROXY_URL?.trim() ?? ''),
          });
          result = {
            ok: batch.ok,
            status: batch.status,
            submitted: result.submitted + batch.submitted,
            error: batch.error,
          };
          if (!batch.ok) break;
        }
        if (result.ok) {
          console.log(`Отправлено ${result.submitted} URL, HTTP ${result.status}.`);
        } else {
          console.error(`IndexNow отказал: HTTP ${result.status}${result.error ? ` (${result.error})` : ''}.`);
          process.exitCode = 1;
        }
      });
    });

  program
    .command('notify <text>')
    .description('Send a message to the admin Telegram chat (RADAR_ADMIN_CHAT_ID); scripts/health-watchdog.sh uses it')
    .action(async (text: string) => {
      const env = loadEnv();
      const chatId = env.RADAR_ADMIN_CHAT_ID ?? env.TELEGRAM_CHAT_ID;
      if (!env.TELEGRAM_BOT_TOKEN || !chatId) {
        console.error('Не заданы RADAR_ADMIN_CHAT_ID и TELEGRAM_BOT_TOKEN: некому отправить сообщение.');
        process.exitCode = 1;
        return;
      }
      const result = await telegramApi(
        { TELEGRAM_BOT_TOKEN: env.TELEGRAM_BOT_TOKEN, RADAR_PROXY_URL: env.RADAR_PROXY_URL },
        'sendMessage',
        { chat_id: chatId, text, disable_web_page_preview: true },
      );
      if (!result.ok) {
        console.error(`Telegram отказал: HTTP ${result.status}${result.description ? ` (${result.description})` : ''}.`);
        process.exitCode = 1;
      }
    });

  program

    .description('Initialize database and show next steps')
    .action(async () => {
      const env = loadEnv();
      if (env.DATABASE_URL) {
        try {
          await runMigrations(env.DATABASE_URL);
        } catch (err) {
          fail(`Ошибка миграции: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      console.log('База данных готова.');
      console.log('Дальше:');
      console.log('  radar source presets --add   # загрузить популярные биржи (FL.ru, Хабр, Kwork, Telegram)');
      console.log('  radar poll');
      console.log('  radar serve');
    });

  const source = program.command('source').description('Manage sources');

  source
    .command('add')
    .description('Add a source')
    .requiredOption('--kind <kind>', `One of: ${SOURCE_KINDS.join(', ')}`)
    .requiredOption('--title <title>', 'Human-readable title')
    .option('--url <url>', 'Feed URL or page URL')
    .option('--channel <channel>', 'Telegram channel username (without @)')
    .option('--chat <chat>', 'telegram-account: channel or chat (@name, t.me link or id); repeatable', collect, [])
    .option('--session-env <name>', 'telegram-account: variable with the session (RADAR_TELEGRAM_SESSION by default)')
    .option('--city <city>', 'Default city')
    .option('--category <id>', 'Source category id (Kwork)')
    .option('--include <word>', 'Required keyword; repeatable', collect, [])
    .option('--exclude <word>', 'Excluded keyword; repeatable', collect, [])
    .option('--min-budget <rubles>', 'Reject leads below this budget')
    .option('--max-age <hours>', 'Reject leads older than this')
    .option('--limit <n>', 'Max items per poll')
    .option('--trust <0-10>', 'Source trust bonus for scoring')
    .option('--token <token>', 'Per-source token for webhook ingestion')
    .option('--disabled', 'Create the source disabled')
    .option('--share', 'Send leads of this source to the hub (RADAR_HUB_URL, RADAR_NODE_KEY)')
    .option('--host <host>', 'IMAP host')
    .option('--port <port>', 'IMAP port (993 by default)')
    .option('--user <user>', 'IMAP user')
    .option('--password-env <name>', 'Environment variable with the IMAP password')
    .option('--mailbox <name>', 'IMAP mailbox', 'INBOX')
    .option('--since-days <n>', 'How many days of mail to scan', '7')
    .option('--subject <text>', 'Only emails whose subject contains this; repeatable', collect, [])
    .option('--from <text>', 'Only emails whose sender contains this; repeatable', collect, [])
    .option('--mark-seen', 'Mark processed emails as seen')
    .option('--no-secure', 'Use plain IMAP (usually port 143)')
    .action(async (options: AddSourceOptions) => {
      const kind = options.kind as SourceKind;
      if (!SOURCE_KINDS.includes(kind)) {
        fail(`unknown kind "${options.kind}"; use one of ${SOURCE_KINDS.join(', ')}`);
      }

      const config: SourceConfig = {};
      if (options.url) config.url = options.url;
      if (options.channel) config.channel = options.channel;
      if (options.city) config.city = options.city;
      if (options.category) config.categoryId = options.category;
      if (options.include.length) config.includeKeywords = options.include;
      if (options.exclude.length) config.excludeKeywords = options.exclude;

      const minBudget = numberOption(options.minBudget);
      if (minBudget !== undefined) config.minBudget = minBudget;
      const maxAge = numberOption(options.maxAge);
      if (maxAge !== undefined) config.maxAgeHours = maxAge;
      const limit = numberOption(options.limit);
      if (limit !== undefined) config.limit = limit;
      const trust = numberOption(options.trust);
      if (trust !== undefined) config.trust = trust;

      if (options.token) config.token = options.token;
      if (options.share) config.share = true;
      if (kind === 'imap') {
        if (options.host) config.host = options.host;
        const port = numberOption(options.port);
        if (port !== undefined) config.port = port;
        if (options.user) config.user = options.user;
        if (options.passwordEnv) config.passwordEnv = options.passwordEnv;
        if (options.mailbox) config.mailbox = options.mailbox;
        const sinceDays = numberOption(options.sinceDays);
        if (sinceDays !== undefined) config.sinceDays = sinceDays;
        if (options.subject.length) config.subjectIncludes = options.subject;
        if (options.from.length) config.fromIncludes = options.from;
        if (options.markSeen) config.markSeen = true;
        if (options.secure === false) config.secure = false;
      }

      if (kind === 'telegram-account') {
        if (!options.chat.length) fail('telegram-account source requires --chat');
        config.chats = options.chat;
        if (options.sessionEnv) config.sessionEnv = options.sessionEnv;
      }

      if (kind === 'rss' && !config.url) fail('rss source requires --url');
      if (kind === 'telegram' && !config.channel && !config.url) {
        fail('telegram source requires --channel or --url');
      }
      if (kind === 'trudvsem' && !config.url) {
        config.url = 'https://opendata.trudvsem.ru/api/v1/vacancies';
      }
      if (kind === 'imap' && (!config.host || !config.user || !config.passwordEnv)) {
        fail('imap source requires --host, --user and --password-env');
      }
      if (kind === 'webhook' && !config.token) {
        config.token = randomBytes(16).toString('hex');
      }

      await withRuntime(async (runtime) => {
        const created = await runtime.store.createSource({
          kind,
          title: options.title,
          config,
          enabled: !options.disabled,
        });
        console.log(`Создан источник ${created.id} (${created.kind})`);
        console.log(`  ${created.title}`);
        if (created.kind === 'webhook' && created.config.token) {
          console.log(`  Токен источника: ${created.config.token}`);
          console.log('  Сохраните его: он больше не будет показан.');
        }
      });
    });

  source
    .command('list')
    .description('List sources')
    .action(async () => {
      await withRuntime(async (runtime) => {
        const sources = await runtime.store.listSources();
        if (!sources.length) {
          console.log('Источников нет. Добавьте: radar source add ...');
          return;
        }
        const rows = sources.map((item) => [
          item.id,
          item.kind,
          item.enabled ? 'on' : 'off',
          item.title,
          configSummary(item),
        ]);
        console.log(table(['ID', 'Тип', 'Статус', 'Название', 'Конфигурация'], rows));
      });
    });

  source
    .command('share <id> [state]')
    .description('Share leads of a source with the hub: on (default) or off')
    .action(async (id: string, state = 'on') => {
      if (state !== 'on' && state !== 'off') fail('state must be on or off');
      await withRuntime(async (runtime) => {
        const current = await runtime.store.getSource(id);
        if (!current) fail(`source ${id} not found`);
        await runtime.store.updateSource(id, { config: { ...current!.config, share: state === 'on' } });
        console.log(state === 'on' ? `Источник ${id} отправляется в хаб` : `Источник ${id} больше не отправляется в хаб`);
        if (state === 'on' && (!runtime.env.RADAR_HUB_URL || !runtime.env.RADAR_NODE_KEY)) {
          console.log('Задайте RADAR_HUB_URL и RADAR_NODE_KEY (radar key), иначе отправки не будет.');
        }
      });
    });

  source
    .command('enable <id>')
    .description('Enable a source')
    .action(async (id: string) => {
      await withRuntime(async (runtime) => {
        const updated = await runtime.store.updateSource(id, { enabled: true });
        if (!updated) fail(`source ${id} not found`);
        console.log(`Источник ${id} включён`);
      });
    });

  source
    .command('disable <id>')
    .description('Disable a source')
    .action(async (id: string) => {
      await withRuntime(async (runtime) => {
        const updated = await runtime.store.updateSource(id, { enabled: false });
        if (!updated) fail(`source ${id} not found`);
        console.log(`Источник ${id} выключен`);
      });
    });

  source
    .command('remove <id>')
    .description('Delete a source')
    .action(async (id: string) => {
      await withRuntime(async (runtime) => {
        const deleted = await runtime.store.deleteSource(id);
        if (!deleted) fail(`source ${id} not found`);
        console.log(`Источник ${id} удалён`);
      });
    });

  source
    .command('quality')
    .description('Score every source over the last days, the weakest first')
    .option('--days <n>', 'Window in days', '14')
    .action(async (options: { days: string }) => {
      await withRuntime(async (runtime) => {
        const inputs = (await runtime.store.getSourceQuality?.(Number(options.days) || 14)) ?? new Map();
        const rows = (await runtime.store.listSources())
          .filter((item) => item.enabled)
          .map((item) => ({ item, input: inputs.get(item.id), quality: inputs.has(item.id) ? scoreSource(inputs.get(item.id)!) : undefined }))
          .sort((a, b) => (a.quality?.score ?? 101) - (b.quality?.score ?? 101));
        console.log(table(
          ['Оценка', 'Класс', 'Источник', 'Опросов', 'Новых'],
          rows.map(({ item, input, quality }) => [String(quality?.score ?? '—'), quality?.grade ?? 'new', item.title, String(input?.runs ?? 0), String(input?.inserted ?? 0)]),
        ));
      });
    });

  source
    .command('drops')
    .description('Sources that still answer but stopped bringing posts (silent flow drop)')
    .option('--days <n>', 'Window in days', '7')
    .option('--ratio <r>', 'Flag below this share of the previous window', '0.2')
    .option('--min-prev <n>', 'Ignore sources with fewer previous inserts', '100')
    .action(async (options: { days: string; ratio: string; minPrev: string }) => {
      await withRuntime(async (runtime) => {
        const stats = (await runtime.store.getFlowStats?.(Number(options.days) || 7)) ?? [];
        const drops = detectSilentDrops(stats, { ratio: Number(options.ratio) || 0.2, minPrevious: Number(options.minPrev) || 100 });
        if (drops.length === 0) {
          console.log('Тихих просадок нет.');
          return;
        }
        console.log(table(
          ['Источник', 'Было', 'Стало', 'Доля'],
          drops.map((d) => [d.title, String(d.previousInserted), String(d.inserted), d.ratio.toFixed(2)]),
        ));
      });
    });

  source
    .command('presets')
    .description('List or add pre-configured freelance and order sources')
    .option('--add', 'Add all preset sources into the database')
    .option('--only <ids>', 'With --add: only these preset ids, comma-separated')
    .action(async (options: { add?: boolean; only?: string }) => {
      await withRuntime(async (runtime) => {
        if (!options.add) {
          console.log('Доступные предустановленные источники:');
          const rows = SOURCE_PRESETS.map((p) => [p.id, p.kind, p.title, p.description]);
          console.log(table(['ID', 'Тип', 'Название', 'Описание'], rows));
          console.log('\nЧтобы добавить их в базу, выполните: radar source presets --add');
          return;
        }
        const existing = await runtime.store.listSources();
        const only = options.only ? new Set(options.only.split(',').map((id) => id.trim()).filter(Boolean)) : undefined;
        const unknown = [...(only ?? [])].filter((id) => !SOURCE_PRESETS.some((p) => p.id === id));
        if (unknown.length) fail(`unknown preset: ${unknown.join(', ')}`);
        let added = 0;
        for (const preset of SOURCE_PRESETS) {
          if (only && !only.has(preset.id)) continue;
          const already = existing.some(
            (s) =>
              s.title === preset.title ||
              (preset.config.url && s.config.url === preset.config.url) ||
              (preset.config.channel && s.config.channel === preset.config.channel),
          );
          if (already) continue;
          await runtime.store.createSource({
            kind: preset.kind,
            title: preset.title,
            config: preset.config,
            enabled: true,
          });
          added++;
          console.log(`Добавлен: ${preset.title} (${preset.kind})`);
        }
        console.log(`\nГотово: добавлено источников: ${added}.`);
      });
    });

  program
    .command('poll [sourceId]')
    .description('Poll one source or all enabled sources once')
    .action(async (sourceId?: string) => {
      await withRuntime(async (runtime) => {
        const deps = pollDeps(runtime);
        if (sourceId) {
          const item = await runtime.store.getSource(sourceId);
          if (!item) fail(`source ${sourceId} not found`);
          const summary = await pollSource(item, deps);
          printSummaries([summary]);
          if (summary.error) process.exitCode = 1;
          return;
        }
        const summaries = await pollAll(deps);
        printSummaries(summaries);
        if (summaries.some((summary) => summary.error)) process.exitCode = 1;
      });
    });

  program
    .command('leads')
    .description('List stored leads')
    .option('--limit <n>', 'Number of leads', '20')
    .option('--status <status>', 'new | delivered | rejected | failed')
    .option('--source <id>', 'Filter by source id')
    .option('--json', 'Print JSON')
    .action(async (options: { limit: string; status?: string; source?: string; json?: boolean }) => {
      await withRuntime(async (runtime) => {
        const leads = await runtime.store.listLeads({
          limit: Number(options.limit) || 20,
          status: options.status as LeadStatus | undefined,
          sourceId: options.source,
        });
        if (options.json) console.log(JSON.stringify(leads, null, 2));
        else printLeads(leads);
      });
    });

  program
    .command('stats')
    .description('Print counters')
    .action(async () => {
      await withRuntime(async (runtime) => {
        console.log(JSON.stringify(await runtime.store.getStats(), null, 2));
      });
    });

  program
    .command('robots')
    .description('Check what robots.txt says about the address each source polls (RFC 9309)')
    .option('--markdown', 'Print the source log as Markdown (docs/SOURCES_ROBOTS.md)')
    .option('--all', 'Include disabled sources')
    .action(async (options: { markdown?: boolean; all?: boolean }) => {
      await withRuntime(async (runtime) => {
        const sources = (await runtime.store.listSources()).filter((s) => options.all || s.enabled);
        const items = await auditSourceRobots(sources, runtime.sources, runtime.env.RADAR_USER_AGENT, runtime.fetchImpl);
        if (options.markdown) {
          console.log(robotsMarkdown(items, new Date(), runtime.env.RADAR_USER_AGENT));
          return;
        }
        for (const item of items) {
          const verdict = item.robots ? `${item.robots.verdict}${item.robots.rule ? ` (${item.robots.rule})` : ''}` : `n/a: ${item.note}`;
          console.log(`${verdict.padEnd(32)} ${item.source.title}${item.url ? ` — ${item.url}` : ''}`);
        }
      });
    });

  program
    .command('rescore')
    .description('Recompute lead scores with the current formula (votes are kept)')
    .option('--limit <n>', 'Newest leads to rescore', '5000')
    .action(async (options: { limit: string }) => {
      await withRuntime(async (runtime) => {
        const summary = await rescoreLeads(runtime.store, { limit: Number(options.limit) || 5000 });
        console.log(`Пересчитано: ${summary.checked}, изменилось: ${summary.changed}`);
      });
    });

  program
    .command('requality')
    .description('Run the quality stage again on stored leads: type, flags and their penalty (votes are kept)')
    .option('--days <n>', 'Leads created in the last N days', '60')
    .option('--limit <n>', 'At most this many newest leads', '50000')
    .option('--money', 'Also read pay and skills again from the text and apply the current rates')
    .action(async (options: { days: string; limit: string; money?: boolean }) => {
      await withRuntime(async (runtime) => {
        const summary = await rescoreLeads(runtime.store, {
          days: Number(options.days) || 60,
          limit: Number(options.limit) || 50000,
          money: options.money,
        });
        console.log(`Проверено: ${summary.checked}, тип или флаги изменились: ${summary.requalified}, оплата или навыки: ${summary.repriced}, рейтинг изменился: ${summary.changed}`);
      });
    });

  program
    .command('refilter')
    .description('Re-run the tightened spam patterns over visible leads; dry run unless --apply')
    .option('--days <n>', 'Leads created in the last N days', '30')
    .option('--limit <n>', 'At most this many newest leads', '50000')
    .option('--apply', 'Actually reject the matches (default: dry run)')
    .option('--all', 'Re-run every spam category, not only the 2026-11 audit additions')
    .action(async (options: { days: string; limit: string; apply?: boolean; all?: boolean }) => {
      await withRuntime(async (runtime) => {
        const summary = await refilterLeads(runtime.store, {
          days: Number(options.days) || 30,
          limit: Number(options.limit) || 50000,
          apply: options.apply === true,
          all: options.all === true,
        });
        console.log(`Область: ${options.all ? 'все spam-категории' : 'новые паттерны аудита 2026-11 (масс-отправка личных + recovery аккаунтов)'}`);
        console.log(`Проверено: ${summary.checked}, совпало: ${summary.matched}, отклонено: ${summary.rejected}${options.apply ? '' : ' (dry run)'}`);
        if (summary.samples.length) {
          console.log(table(['Причина', 'Заголовок'], summary.samples.map((s) => [s.reasons.join(','), s.title.slice(0, 90)])));
        }
      });
    });

  program
    .command('reclassify')
    .description('Re-run the direction classifier over stored leads; dry run unless --apply')
    .option('--days <n>', 'Leads created in the last N days', '30')
    .option('--limit <n>', 'At most this many newest leads', '20000')
    .option('--apply', 'Actually write the corrected direction (default: dry run)')
    .option('--all', 'Also apply proposals that do not demote a false IT direction (default: demotions only)')
    .action(async (options: { days: string; limit: string; apply?: boolean; all?: boolean }) => {
      await withRuntime(async (runtime) => {
        const summary = await reclassifyLeads(runtime.store, {
          days: Number(options.days) || 30,
          limit: Number(options.limit) || 20_000,
          apply: options.apply === true,
          demoteOnly: options.all !== true,
        });
        console.log(`Проверено: ${summary.checked}, изменится: ${summary.changed}${options.apply ? '' : ' (dry run)'}`);
        if (summary.samples.length) {
          console.log(table(['Было', 'Станет', 'Заголовок'], summary.samples.map((s) => [s.from, s.to, s.title.slice(0, 80)])));
        }
      });
    });

  program
    .command('runs')
    .description('Show recent poll runs')
    .option('--limit <n>', 'Number of runs', '20')
    .action(async (options: { limit: string }) => {
      await withRuntime(async (runtime) => {
        const runs = await runtime.store.listRuns(Number(options.limit) || 20);
        const rows = runs.map((run) => [
          run.sourceId,
          String(run.found),
          String(run.inserted),
          String(run.duplicates),
          String(run.rejected),
          String(run.delivered),
          run.startedAt,
          run.error ?? '',
        ]);
        console.log(
          table(
            ['Источник', 'Найдено', 'Новых', 'Дубли', 'Отклонено', 'Доставлено', 'Когда', 'Ошибка'],
            rows,
          ),
        );
      });
    });

  program
    .command('run')
    .description('Poll sources continuously')
    .option('--interval <seconds>', 'Seconds between polls')
    .option('--once', 'Poll once and exit')
    .action(async (options: RunOptions) => {
      await withRuntime(async (runtime) => {
        const interval = numberOption(options.interval) ?? runtime.env.RADAR_POLL_INTERVAL_SEC;
        let stopping = false;
        const stop = (): void => {
          stopping = true;
        };
        process.once('SIGINT', stop);
        process.once('SIGTERM', stop);

        do {
          const summaries = await pollAll(pollDeps(runtime));
          printSummaries(summaries);
          if (options.once) break;
          await sleep(interval * 1000, () => stopping);
        } while (!stopping);
      });
    });

  program
    .command('digest')
    .description('Send the best-jobs Telegram digest now, or preview it with --dry-run')
    .option('--hours <n>', 'Window in hours (default: RADAR_DIGEST_INTERVAL_HOURS)')
    .option('--dry-run', 'Print the messages instead of sending them')
    .option('--chat <id>', 'Override RADAR_DIGEST_CHAT_ID')
    .action(async (options: { hours?: string; dryRun?: boolean; chat?: string }) => {
      const { buildDigestMessages, sendDigestNow } = await import('../pipeline/digest.ts');
      await withRuntime(async (runtime) => {
        const hours = Math.max(1, Number(options.hours) || runtime.env.RADAR_DIGEST_INTERVAL_HOURS);
        if (options.dryRun) {
          const { leads, messages } = await buildDigestMessages(runtime.store, runtime.env, hours);
          console.log(JSON.stringify({ leads: leads.map((lead) => lead.id), messages }, null, 2));
          return;
        }
        const summary = await sendDigestNow(
          { store: runtime.store, env: runtime.env, logger: runtime.logger, fetchImpl: fetch },
          hours,
          { chatId: options.chat },
        );
        console.log(JSON.stringify(summary));
      });
    });

  program
    .command('serve')
    .description('Start the HTTP API and dashboard')
    .option('--port <port>', 'HTTP port')
    .option('--no-scheduler', 'Do not poll sources in the background')
    .action(async (options: ServeOptions) => {
      const runtime = await createRuntime();
      if (!runtime.env.RADAR_ADMIN_TOKEN) {
        // Without a token nobody can sign in to manage sources: issue one for this run.
        runtime.env.RADAR_ADMIN_TOKEN = randomBytes(24).toString('hex');
        console.error(
          `RADAR_ADMIN_TOKEN не задан, токен администратора на этот запуск: ${runtime.env.RADAR_ADMIN_TOKEN}\n` +
            'Задайте RADAR_ADMIN_TOKEN в .env, чтобы он не менялся между запусками.',
        );
      }
      const app = createApp(runtime);
      const port = numberOption(options.port) ?? runtime.env.PORT;
      const server = startServer(app, port, runtime.env.RADAR_BIND);
      const userTelegram = userTelegramDeps(runtime);
      const runner = options.noScheduler
        ? undefined
        : new PollRunner(
            pollDeps(runtime),
            runtime.env.RADAR_POLL_INTERVAL_SEC,
            runtime.logger,
            () => deliverDueSubscriptions(subscriptionDeps(runtime)),
            userTelegram ? () => pollUserTelegramSources(userTelegram) : undefined,
          );
      if (!options.noScheduler) {
        // Warm /research and /api/index caches on an idle DB pool before 164 source polls start,
        // preventing cold-start 504 timeouts right after container deploy.
        const useModel = runtime.env.RADAR_EXTRACT_APPLY;
        const warmup = (async () => {
          try {
            const { liveReport, loadLiveSnapshot } = await import('../research/service.ts');
            const { openradarIndex, loadIndexSnapshot } = await import('../research/index.ts');
            // A snapshot from the last day is served at once while the cold build runs: the
            // first build derives a month of posts and took 206 s on production.
            if (await loadLiveSnapshot(new Date())) runtime.logger.info('research snapshot loaded');
            if (await loadIndexSnapshot(new Date())) runtime.logger.info('index snapshot loaded');
            await liveReport(runtime.store, new Date(), { useModel });
            await openradarIndex(runtime.store, new Date(), { useModel });
            runtime.logger.info('startup research cache warmed');
          } catch (err) {
            runtime.logger.warn('startup research cache warmup failed', {
              error: err instanceof Error ? err.message : String(err),
            });
          }
        })();
        const startGuard = new Promise<void>((resolve) => {
          const t = setTimeout(resolve, 12_000);
          t.unref?.();
        });
        void Promise.race([warmup, startGuard]).finally(() => {
          runner?.start();
        });

        const healTimer = setTimeout(() => {
          void (async () => {
            try {
              const { fillDirections } = await import('../pipeline/redirections.ts');
              const refilterSummary = await refilterLeads(runtime.store, { days: 30, apply: true });
              const rescoreSummary = await rescoreLeads(runtime.store, { limit: 5000, days: 30, money: true });
              const dirSummary = await fillDirections(runtime.store);
              const empSummary = await fillEmployers(runtime.store);
              runtime.logger.info('startup data hygiene completed', {
                refilter: refilterSummary,
                rescore: rescoreSummary,
                directions: dirSummary,
                employers: empSummary,
              });
            } catch (err) {
              runtime.logger.warn('startup data hygiene failed', {
                error: err instanceof Error ? err.message : String(err),
              });
            }
          })();
        }, 45_000);
        healTimer.unref?.();
      } else {
        runner?.start();
      }
      // Closure events: a lead leaving the active feed (closed, hidden as junk or scam)
      // is pushed to matching subscriptions the moment it happens, never replayed.
      leadEvents.on('lead.closed', (lead, reason) => {
        void deliverLeadClosedToSubscriptions(subscriptionDeps(runtime), lead, String(reason)).catch(() => undefined);
      });
      const bot = new AbortController();
      void startSubscriptionBot(runtime, bot.signal);

      const shutdown = (): void => {
        bot.abort();
        runner?.stop();
        server.close(async () => {
          try {
            // Buffered agent-usage counters go to the store before it closes.
            stopUsageFlush(runtime);
            await flushUsage(runtime);
            await runtime.store.close();
          } finally {
            process.exit(0);
          }
        });
      };
      process.once('SIGINT', shutdown);
      process.once('SIGTERM', shutdown);
    });

  program
    .command('export')
    .description('Export leads to JSON or CSV (--jobspy for the JobSpy-compatible columns)')
    .option('--format <format>', 'json or csv', 'json')
    .option('--jobspy', 'JobSpy-compatible CSV: the columns pandas pipelines of JobSpy expect')
    .option('--source <slug>', 'Filter by SITE slug (e.g. telegram, kwork, hh) or source id')
    .option('--type <type>', 'Filter by lead type: job or gig')
    .option('--since <when>', 'Only posts newer than 24h, 7d, 30d or an ISO date')
    .option('--out <path>', 'Output file')
    .option('--limit <n>', 'Max leads', '5000')
    .action(async (options: { format: string; jobspy?: boolean; source?: string; type?: string; since?: string; out?: string; limit: string }) => {
      const format = options.jobspy && options.format === 'json' ? 'csv' : options.format.toLowerCase();
      if (format !== 'json' && format !== 'csv') fail('format must be json or csv');
      if (options.type && options.type !== 'job' && options.type !== 'gig') fail('--type must be job or gig');
      if (options.since && !Number.isFinite(parseExportSince(options.since))) fail('--since must be <N>h, <N>d, <N>w or an ISO date');
      const out = options.out ?? (format === 'csv' ? (options.jobspy ? 'openradar-jobspy.csv' : 'radar-export.csv') : 'radar-export.json');

      await withRuntime(async (runtime) => {
        const sinceMs = parseExportSince(options.since);
        const rawLeads = await runtime.store.listLeads({
          limit: Number(options.limit) || 5000,
          type: options.type as 'job' | 'gig' | undefined,
          publishedAfter: sinceMs !== undefined ? new Date(sinceMs).toISOString() : undefined,
        });
        const kinds = new Map((await runtime.store.listSources()).map((s) => [s.id, s.kind]));
        const leads = filterJobspyLeads(rawLeads, (lead) => siteSlugFor(lead, kinds), {
          source: options.source,
          type: options.type,
          since: options.since,
        });
        if (options.jobspy) {
          if (format !== 'csv') fail('--jobspy exports CSV only');
          writeFileSync(resolve(out), jobspyCsv(leads, (lead) => siteSlugFor(lead, kinds)), 'utf8');
          console.log(`Экспортировано ${leads.length} лидов в ${resolve(out)} (колонки JobSpy)`);
          return;
        }
        if (format === 'json') {
          writeFileSync(resolve(out), JSON.stringify(leads, null, 2), 'utf8');
        } else {
          const header = ['id', 'createdAt', 'status', 'score', 'title', 'url', 'city', 'budget', 'sourceId'];
          // Leading = + - @ (and tab/CR) would make spreadsheets evaluate the cell as a formula.
          const cell = (value: unknown): string => {
            const text = String(value ?? '');
            const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
            return `"${safe.replace(/"/g, '""')}"`;
          };
          const lines = [
            header.join(','),
            ...leads.map((lead) =>
              [
                lead.id,
                lead.createdAt,
                lead.status,
                lead.score,
                lead.title,
                lead.url,
                lead.city,
                lead.budget,
                lead.sourceId,
              ]
                .map(cell)
                .join(','),
            ),
          ];
          writeFileSync(resolve(out), lines.join('\n'), 'utf8');
        }
        console.log(`Экспортировано ${leads.length} лидов в ${resolve(out)}`);
      });
    });

  program
    .command('new-connector <name>')
    .description('Generate scaffolding for a new community source adapter')
    .option('--format <format>', 'Payload format: json or html', 'json')
    .option('--force', 'Overwrite existing files if present', false)
    .action((name: string, options: { format?: string; force?: boolean }) => {
      try {
        const result = generateConnector(name, {
          format: options.format === 'html' ? 'html' : 'json',
          force: options.force,
        });
        console.log(`✓ Создан адаптер: ${result.adapterPath}`);
        console.log(`✓ Создана фикстура: ${result.fixturePath}`);
        console.log(`✓ Создан тест: ${result.testPath}`);
        console.log('\nСледующие шаги:');
        console.log(`  1. Настройте парсер в ${result.adapterPath}`);
        console.log(`  2. Добавьте реальный ответ в ${result.fixturePath}`);
        console.log(`  3. Запустите тесты: pnpm test ${result.testPath}`);
      } catch (err) {
        fail(err instanceof Error ? err.message : String(err));
      }
    });

  program
    .command('push')
    .description('Read radar/2 observations as NDJSON from stdin and ingest them (docs/PROTOCOL.md)')
    .requiredOption('--source <id>', 'source id (a webhook source)')
    .option('--url <url>', 'send to a remote node or hub instead of the local store')
    .option('--token <token>', 'source token for --url (or RADAR_PUSH_TOKEN)')
    .action(async (options: { source: string; url?: string; token?: string }) => {
      const { pushLocal, pushRemote } = await import('./push.ts');
      let summary;
      if (options.url) {
        const token = options.token ?? process.env.RADAR_PUSH_TOKEN;
        if (!token) fail('--url requires --token or RADAR_PUSH_TOKEN');
        summary = await pushRemote(process.stdin, { url: options.url, sourceId: options.source, token });
      } else {
        summary = await withRuntime(async (runtime) => {
          const source = await runtime.store.getSource(options.source);
          if (!source) fail(`source not found: ${options.source}`);
          return pushLocal(process.stdin, source, pollDeps(runtime));
        });
      }
      console.log(
        `received ${summary.received}, accepted ${summary.accepted}, duplicate ${summary.duplicate}, rejected ${summary.rejected}`,
      );
      for (const error of summary.errors) console.error(error);
    });

  program
    .command('key')
    .description('Generate a participant key for the hub (RADAR_NODE_KEY), or show the public key of one')
    .option('--show <key>', 'hex or nsec private key to show the public key of')
    .action(async (options: { show?: string }) => {
      const { generateKeyPair, importPrivateKey } = await import('../net/keys.ts');
      const pair = options.show ? importPrivateKey(options.show) : generateKeyPair();
      console.log(`pubkey  ${pair.pubKey}`);
      console.log(`npub    ${pair.npub}`);
      if (!options.show) {
        console.log(`nsec    ${pair.nsec}`);
        console.log('Keep the nsec secret: put it in RADAR_NODE_KEY. Your rating is bound to this key.');
      }
    });

  const telegram = program.command('telegram').description('Read Telegram through your own account');

  telegram
    .command('login')
    .description('Sign in once and print the session for RADAR_TELEGRAM_SESSION')
    .option('--save <file>', 'append the session line to this .env file instead of printing it')
    .action(async (options: { save?: string }) => {
      const { newTelegramClient } = await import('../sources/telegram-account.ts');
      const client = await newTelegramClient();
      const self = await client.start({
        phone: () => client.input('Phone (+7...): '),
        code: () => client.input('Code from Telegram: '),
        password: () => client.input('Two-step password: '),
      });
      const session = await client.exportSession();
      console.log(`\nSigned in as ${self.displayName}${self.username ? ` (@${self.username})` : ''}.`);
      if (options.save) {
        // The session never reaches the screen: it grants full access to the account.
        appendFileSync(options.save, `\nRADAR_TELEGRAM_SESSION=${session}\n`, { mode: 0o600 });
        console.log(`The session is saved to ${options.save}. Recreate the container to pick it up.`);
        await client.destroy();
        return;
      }
      console.log('Put this line into .env (it grants full access to the account, keep it secret):\n');
      console.log(`RADAR_TELEGRAM_SESSION=${session}\n`);
      console.log('A second account: RADAR_TELEGRAM_SESSION_<NAME>, and that name in the source settings.');
      await client.destroy();
    });

  telegram
    .command('chats')
    .description('List the channels and chats of the account, to pick sources from')
    .option('--session-env <name>', 'variable with the session', 'RADAR_TELEGRAM_SESSION')
    .option('--folder <title>', 'only the chats of this Telegram folder')
    .action(async (options: { sessionEnv: string; folder?: string }) => {
      const { newTelegramClient, TELEGRAM_SESSION_ENV_RE } = await import('../sources/telegram-account.ts');
      if (!TELEGRAM_SESSION_ENV_RE.test(options.sessionEnv)) throw new Error('--session-env must be RADAR_TELEGRAM_SESSION[_NAME]');
      const session = process.env[options.sessionEnv]?.trim();
      if (!session) throw new Error(`${options.sessionEnv} is empty: run "radar telegram login" first`);
      const client = await newTelegramClient();
      await client.importSession(session);
      await client.connect();
      const { folderChats } = await import('../sources/telegram-account.ts');
      const inFolder = options.folder ? new Set(await folderChats(client, `cli:${options.folder}`, options.folder)) : undefined;
      for await (const dialog of client.iterDialogs({ limit: 2000, archived: 'keep' })) {
        const peer = dialog.peer;
        if (peer.type === 'user') continue;
        if (inFolder && !inFolder.has(String(peer.id))) continue;
        const name = peer.username ? `@${peer.username}` : String(peer.id);
        console.log(`${name.padEnd(36)} ${peer.displayName}`);
      }
      // Folder names, for the source's «Папка Telegram» field.
      const folders = (await client.getFolders()).filters
        .map((f) => ('title' in f ? f.title : undefined))
        .map((title) => (typeof title === 'string' ? title : title?.text))
        .filter(Boolean);
      if (folders.length) console.log(`
Папки: ${folders.join(', ')}`);
      await client.destroy();
    });

  /** A client signed in with the session from the given variable. */
  const signedInClient = async (sessionEnv: string) => {
    const { newTelegramClient, TELEGRAM_SESSION_ENV_RE } = await import('../sources/telegram-account.ts');
    if (!TELEGRAM_SESSION_ENV_RE.test(sessionEnv)) throw new Error('--session-env must be RADAR_TELEGRAM_SESSION[_NAME]');
    const session = process.env[sessionEnv]?.trim();
    if (!session) throw new Error(`${sessionEnv} is empty: run "radar telegram login" first`);
    const client = await newTelegramClient();
    await client.importSession(session);
    await client.connect();
    return client;
  };

  telegram
    .command('scan')
    .description('Every channel and group of the account with its last post, one JSON line each, to pick the job ones')
    .option('--session-env <name>', 'variable with the session', 'RADAR_TELEGRAM_SESSION')
    .action(async (options: { sessionEnv: string }) => {
      const client = await signedInClient(options.sessionEnv);
      // Dialogs with people are skipped: only channels and groups can become sources.
      for await (const dialog of client.iterDialogs({ limit: 2000, archived: 'keep' })) {
        const peer = dialog.peer;
        if (peer.type === 'user') continue;
        console.log(JSON.stringify({
          id: String(peer.id),
          username: peer.username ?? undefined,
          title: peer.displayName,
          kind: peer.chatType,
          members: peer.membersCount ?? undefined,
          last: dialog.lastMessage?.date.toISOString().slice(0, 10),
          text: dialog.lastMessage?.text.replace(/\s+/g, ' ').slice(0, 200),
        }));
      }
      await client.destroy();
    });

  telegram
    .command('folder <title>')
    .description('Create a Telegram folder with these chats, or add them to the folder that exists')
    .requiredOption('--add <chats>', 'comma-separated chat ids or @names')
    .option('--session-env <name>', 'variable with the session', 'RADAR_TELEGRAM_SESSION')
    .action(async (title: string, options: { add: string; sessionEnv: string }) => {
      const client = await signedInClient(options.sessionEnv);
      const chats = options.add.split(',').map((chat) => chat.trim()).filter(Boolean);
      const peers = [];
      for (const chat of chats) peers.push(await client.resolvePeer(/^-?\d+$/.test(chat) ? Number(chat) : chat));
      const { findFolderByTitle } = await import('../sources/telegram-account.ts');
      const existing = (await findFolderByTitle(client, title)) as import('@mtcute/node').tl.RawDialogFilter | undefined;
      if (existing) {
        const have = new Set(existing.includePeers.map((peer) => JSON.stringify(peer)));
        const added = peers.filter((peer) => !have.has(JSON.stringify(peer)));
        await client.editFolder({ folder: existing, modification: { includePeers: [...existing.includePeers, ...added] } });
        console.log(`Папка «${title}»: добавлено ${added.length}, всего ${existing.includePeers.length + added.length}.`);
      } else {
        // mtcute picks the id over plain folders only, and an id taken by a shared folder makes
        // Telegram replace that folder: the id is chosen over every folder here.
        const ids = (await client.getFolders()).filters.map((filter) => ('id' in filter ? filter.id : 0));
        const id = Math.max(1, ...ids) + 1;
        // Telegram keeps up to 100 chats in a folder.
        await client.createFolder({ id, title: { _: 'textWithEntities', text: title, entities: [] }, includePeers: peers.slice(0, 100) });
        console.log(`Папка «${title}» создана: ${Math.min(peers.length, 100)} чатов.`);
      }
      await client.destroy();
    });

  const research = program.command('research').description('Market research reports');

  research
    .command('extract')
    .description('Ask the model about posts with no answer yet and print what it found')
    .option('--limit <n>', 'Posts to send', '20')
    .option('--calibrate', 'Posts whose pay the rules already know first, to measure agreement')
    .action(async (options: { limit: string; calibrate?: boolean }) => {
      const { extractionEnabled, runModelExtraction } = await import('../research/model.ts');
      const { deriveRecord } = await import('../research/derive.ts');
      await withRuntime(async (runtime) => {
        if (!extractionEnabled(runtime.env)) throw new Error('Set RADAR_EXTRACT_ENABLED=true and the provider key (OPENAI_API_KEY or GIGACHAT_AUTH_KEY) first');
        const summary = await runModelExtraction(runtime, { limit: Math.max(1, Number(options.limit) || 20), withPayFirst: options.calibrate });
        console.log(`Отправлено: ${summary.asked}, сохранено: ${summary.saved}, ошибок: ${summary.failed}`);
        for (const id of summary.ids) {
          const lead = await runtime.store.getLead(id);
          const facts = (lead?.metadata?.model as import('../research/model.ts').StoredModelFacts | undefined)?.facts;
          if (!lead || !facts) continue;
          const rules = deriveRecord(lead, { useModel: false });
          const pay = facts.currency ? `${facts.payMin ?? ''}–${facts.payMax ?? ''} ${facts.currency}/${facts.period}` : '-';
          console.log(`${lead.title.slice(0, 50).padEnd(50)} | ${facts.isPost ? '' : 'НЕ ВАКАНСИЯ '}${Math.round(facts.confidence * 100)}% | модель: ${facts.role ?? '-'} ${facts.grade ?? '-'} ${pay} | правила: ${rules.role} ${rules.grade ?? '-'} ${rules.pay ?? '-'}`);
        }
      });
    });

  research
    .command('check')
    .description('Compare the model with the rules where both answer: a rough check, research gold decides')
    .option('--days <n>', 'Posts of the last N days', '30')
    .action(async (options: { days: string }) => {
      const { modelQuality, share, APPLY_AGREEMENT } = await import('../research/quality.ts');
      await withRuntime(async (runtime) => {
        const from = new Date(Date.now() - Math.max(1, Number(options.days) || 30) * 86_400_000).toISOString();
        const leads = (await runtime.store.listLeadsForResearch?.({ from, to: new Date().toISOString(), limit: 100_000 })) ?? [];
        const q = modelQuality(leads);
        const pct = (a: { n: number; agree: number }): string => (a.n ? `${Math.round(share(a)! * 100)}% (n = ${a.n})` : 'нет данных');
        console.log(`Ответов модели: ${q.answered}, уверенных: ${q.confident}, из них не вакансии: ${q.notPost}`);
        console.log(`Совпадение с правилами: направление ${pct(q.role)}, уровень ${pct(q.grade)}, оплата ${pct(q.pay)}`);
        console.log(`Модель добавит: направление ${q.gain.role}, уровень ${q.gain.grade}, оплату ${q.gain.pay}`);
        for (const d of q.disagreements) console.log(`  ${d.field}: правила ${d.rules} / модель ${d.model} — ${d.title}`);
        console.log(q.ready
          ? `Совпадение с правилами ≥ ${APPLY_AGREEMENT * 100}%. Решение о RADAR_EXTRACT_APPLY принимается по ручной разметке: research gold.`
          : `Совпадение с правилами ниже ${APPLY_AGREEMENT * 100}% или мало сравнений. Правила тоже ошибаются: точность покажет ручная разметка (research sample, research gold).`);
        console.log(`Сейчас в цифрах: ${runtime.env.RADAR_EXTRACT_APPLY ? 'ответы модели используются' : 'ответы модели не используются'}.`);
      });
    });

  research
    .command('sample')
    .description('Write a CSV of posts to label by hand, in equal shares by platform and type')
    .option('--n <n>', 'Posts', '300')
    .option('--days <n>', 'Posts of the last N days', '30')
    .option('--salt <tag>', 'Holdout salt: use a non-empty value for a fresh, unseen sample', '')
    .requiredOption('--out <file>', 'CSV file')
    .action(async (options: { n: string; days: string; out: string; salt: string }) => {
      const { goldCsv, goldSample } = await import('../research/gold.ts');
      await withRuntime(async (runtime) => {
        const to = new Date().toISOString();
        const from = new Date(Date.parse(to) - Math.max(1, Number(options.days) || 30) * 86_400_000).toISOString();
        const leads = (await runtime.store.listLeadsForResearch?.({ from, to, limit: 100_000 })) ?? [];
        const sample = goldSample(leads, Math.max(1, Number(options.n) || 300), options.salt);
        writeFileSync(options.out, goldCsv(sample));
        writeFileSync(`${options.out}.meta.json`, JSON.stringify({
          salt: options.salt, from, to, size: sample.length,
          holdout: Boolean(options.salt), note: options.salt ? 'Fresh holdout: rules were not tuned on this sample.' : 'Tuning sample: do not use to report accuracy.',
        }, null, 2));
        console.log(`Записано постов: ${sample.length}${options.salt ? ` (holdout, salt=${options.salt})` : ' (это обучающая выборка, точность по ней завышена)'}. Заполните gold_is_post (1 или 0), gold_role (слаг направления), gold_pay (рубли) и gold_period (month, hour, project).`);
      });
    });

  research
    .command('gold <file>')
    .description('Score the rules and the model against a CSV labelled by hand')
    .option('--json', 'Machine-readable scorecard')
    .action(async (file: string, options: { json?: boolean }) => {
      const { goldScoreText, parseCsv, scoreGold } = await import('../research/gold.ts');
      const { APPLY_AGREEMENT } = await import('../research/quality.ts');
      const score = scoreGold(parseCsv(readFileSync(file, 'utf8')));
      console.log(options.json ? JSON.stringify(score, null, 2) : goldScoreText(score, APPLY_AGREEMENT));
    });

  research
    .command('publish-validation <file>')
    .description('Publish a labelled holdout as the accuracy artifact shown by /research')
    .option('--threshold <n>', 'Required accuracy, 0…1', '0.85')
    .action(async (file: string, options: { threshold: string }) => {
      const { APPLY_AGREEMENT } = await import('../research/quality.ts');
      const { saveValidation, validationFromGold } = await import('../research/validation.ts');
      const validation = validationFromGold(readFileSync(file, 'utf8'), file, new Date(), Number(options.threshold) || APPLY_AGREEMENT);
      saveValidation(validation);
      console.log(`Опубликована проверка: ${validation.n} размеченных постов, направление ${validation.accuracy.rulesRole.pct}%, оплата ${validation.accuracy.rulesPay.pct}%, порог ${Math.round(validation.threshold * 100)}% — ${validation.passed ? 'пройден' : 'не пройден'}.`);
      console.log('Артефакт: data/research-validation.json. Тексты постов в него не попадают.');
    });

  research
    .command('daily')
    .description('Save the daily counts of the openradar index; --from redoes the days from a date')
    .option('--from <day>', 'Redo from this day, e.g. 2026-10-27')
    .action(async (options: { from?: string }) => {
      if (options.from && !/^\d{4}-\d{2}-\d{2}$/.test(options.from)) throw new Error('Day must look like 2026-10-27');
      const { ensureDailyCounts, PANEL_START, addDays } = await import('../research/index.ts');
      await withRuntime(async (runtime) => {
        const from = options.from && options.from > PANEL_START ? options.from : PANEL_START;
        if (options.from) {
          // Wipe the days from the date so the next run counts them again.
          const today = new Date().toISOString().slice(0, 10);
          for (let d = from; d < today; d = addDays(d, 1)) await runtime.store.saveResearchDaily?.(d, []);
        }
        const days = await ensureDailyCounts(runtime.store, new Date(), { useModel: runtime.env.RADAR_EXTRACT_APPLY });
        console.log(days.length ? `Сохранены дни: ${days[0]} — ${days.at(-1)} (${days.length})` : 'Новых дней нет');
      });
    });

  research
    .command('freshness')
    .description('Measure the age of board numbers against the configured freshness gate')
    .option('--days <n>', 'Window in days', '30')
    .option('--json', 'Machine-readable diagnostics')
    .action(async (options: { days: string; json?: boolean }) => {
      const { freshnessDiagnostics } = await import('../research/index.ts');
      const { researchRecords } = await import('../research/service.ts');
      await withRuntime(async (runtime) => {
        const to = new Date().toISOString();
        const from = new Date(Date.parse(to) - Math.max(1, Number(options.days) || 30) * 86_400_000).toISOString();
        const records = await researchRecords(runtime.store, from, to, { useModel: runtime.env.RADAR_EXTRACT_APPLY });
        const diagnostics = freshnessDiagnostics(records);
        console.log(options.json ? JSON.stringify(diagnostics, null, 2) : diagnostics.map((d) => `${d.board}: n=${d.n}, Δid p50=${d.p50}, p95=${d.p95}, порог=${d.threshold}, выше порога=${d.overThresholdPct}%`).join('\n') || 'Номеров досок в окне нет.');
      });
    });

  research
    .command('snapshot <month>')
    .description('Build and freeze the report for a month, e.g. 2026-10 (replaces a saved one)')
    .action(async (month: string) => {
      if (!/^\d{4}-\d{2}$/.test(month)) throw new Error('Month must look like 2026-10');
      const { buildMonthReport } = await import('../research/service.ts');
      await withRuntime(async (runtime) => {
        const report = await buildMonthReport(runtime.store, month, new Date(), { useModel: runtime.env.RADAR_EXTRACT_APPLY });
        await runtime.store.saveResearchSnapshot?.(month, report);
        console.log(`${report.period.label}: ${report.totals.posts} публикаций, медиана ${report.jobs.pay.median ?? '—'} ₽ (n = ${report.jobs.pay.n})`);
      });
    });

  research
    .command('manifest')
    .description('Write a checksum manifest of frozen monthly reports for stable citations')
    .option('--json', 'Print the manifest instead of a short table')
    .action(async (options: { json?: boolean }) => {
      await withRuntime(async (runtime) => {
        const snapshots = (await runtime.store.listResearchSnapshots?.()) ?? [];
        const entries: Array<{ period: string; url: string; sha256: string; createdAt: string; version?: number }> = [];
        for (const snapshot of snapshots) {
          const stored = await runtime.store.getResearchSnapshot?.(snapshot.period);
          if (!stored) continue;
          const body = JSON.stringify(stored.report);
          const report = stored.report as { version?: number };
          entries.push({
            period: snapshot.period,
            url: `/research/${snapshot.period}`,
            sha256: createHash('sha256').update(body).digest('hex'),
            createdAt: snapshot.createdAt,
            ...(report.version ? { version: report.version } : {}),
          });
        }
        const manifest = { generatedAt: new Date().toISOString(), license: 'CC BY 4.0', entries };
        mkdirSync('data', { recursive: true });
        writeFileSync('data/research-manifest.json', JSON.stringify(manifest, null, 2));
        console.log(options.json ? JSON.stringify(manifest, null, 2) : entries.map((e) => `${e.period}  sha256:${e.sha256.slice(0, 16)}…  /research/${e.period}`).join('\n') || 'Замороженных отчётов пока нет.');
      });
    });

  program
    .command('mcp')
    .description('Run the Model Context Protocol (MCP) server over stdio')
    .action(async () => {
      // The stdio loop outlives this action: keep the runtime open until stdin closes.
      const runtime = await createRuntime();
      const { startMcpStdio } = await import('../mcp/server.ts');
      const { runLiveXRay, XRayLiveCache } = await import('../core/xray.ts');
      const { liveReport, monthSnapshot } = await import('../research/service.ts');
      const { openradarIndex } = await import('../research/index.ts');
      const xrayCache = new XRayLiveCache();
      await startMcpStdio({
        listLeads: (options) => runtime.store.listLeads(options),
        getLead: (id) => runtime.store.getLead(id),
        searchXRay: runtime.keenable
          ? (target, opts) => runLiveXRay(target, runtime.keenable, { ...opts, cache: xrayCache })
          : undefined,
        getResearchReport: async (options) => {
          if (options?.period && /^\d{4}-\d{2}$/.test(options.period)) {
            return (await monthSnapshot(runtime.store, options.period)) ?? { error: `No snapshot found for period ${options.period}` };
          }
          const { report } = await liveReport(runtime.store, new Date(), { useModel: runtime.env.RADAR_EXTRACT_APPLY });
          if (options?.role) return report.jobs.roles.find((r) => r.slug === options.role) ?? { error: `Role ${options.role} not found` };
          return report;
        },
        getResearchIndex: async () => openradarIndex(runtime.store, new Date(), { useModel: runtime.env.RADAR_EXTRACT_APPLY }),
      });
      await runtime.store.close();
    });

  return program;
}

export async function main(argv: string[] = process.argv): Promise<void> {
  const program = buildProgram();
  await program.parseAsync(argv);
}

const invokedDirectly =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (invokedDirectly) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
