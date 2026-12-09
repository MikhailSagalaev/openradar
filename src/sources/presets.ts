import type { SourceConfig, SourceKind } from '../core/types.ts';
import { ATS_COMPANIES } from './ats-companies.ts';
import { CAREER_SITE_PRESETS, HH_DIGITAL_ROLES_QUERY, HH_EMPLOYER_PRESETS, HH_NAME_EMPLOYER_PRESETS } from './career-sites.ts';
import { JSON_BOARD_PRESETS } from './json-boards.ts';

export interface SourcePreset {
  id: string;
  kind: SourceKind;
  title: string;
  description: string;
  config: SourceConfig;
}

/** The node's source that came from this preset, if any. */
export function presetSource<T extends { title: string; kind: string; config: SourceConfig }>(preset: SourcePreset, sources: T[]): T | undefined {
  return sources.find(
    (source) =>
      source.title === preset.title ||
      (preset.config.url !== undefined && source.config.url === preset.config.url) ||
      (preset.config.channel !== undefined && source.config.channel === preset.config.channel) ||
      (preset.kind === 'ats' && source.kind === 'ats' && source.config.provider === preset.config.provider),
  );
}

const BASE_PRESETS: SourcePreset[] = [
  {
    id: 'fl-all',
    kind: 'rss',
    title: 'FL.ru — Все заказы',
    description: 'Официальный RSS-фид всех новых проектов и заказов биржи FL.ru',
    config: {
      url: 'https://www.fl.ru/rss/all.xml',
    },
  },
  {
    id: 'habr-career',
    kind: 'rss',
    title: 'Хабр Карьера — Вакансии и заказы',
    description: 'Официальный RSS-фид удаленной проектной работы и вакансий Хабр Карьеры',
    config: {
      url: 'https://career.habr.com/vacancies/rss',
    },
  },
  {
    id: 'workspace-vacancies',
    kind: 'rss',
    title: 'Workspace — Вакансии IT и Digital',
    description: 'Официальный RSS-фид вакансий digital-агентств и студий: разработка, дизайн, маркетинг',
    config: {
      url: 'https://workspace.ru/vacancies/rss/',
    },
  },
  {
    id: 'kwork-all',
    kind: 'kwork',
    title: 'Kwork — Все заказы',
    description: 'Биржа Kwork: новые заказы всех разделов — разработка, дизайн, тексты, реклама, видео (нативный парсер)',
    config: {},
  },
  {
    id: 'weworkremotely',
    kind: 'rss',
    title: 'We Work Remotely — Все вакансии',
    description: 'Международный RSS-фид удалённых вакансий всех направлений',
    config: {
      url: 'https://weworkremotely.com/remote-jobs.rss',
    },
  },
  {
    id: 'trudvsem-remote',
    kind: 'trudvsem',
    title: 'Работа России — Удалённая работа',
    description: 'Официальный Open API портала «Работа России» (Минтруд РФ) — удалённые вакансии всех профессий',
    config: {
      url: 'https://opendata.trudvsem.ru/api/v1/vacancies',
      text: 'удаленная',
      // The API's full-text search also matches «удалению», «не удаленно»: keep real remote work.
      includeKeywords: ['удаленно', 'удалённо', 'удаленная работа', 'удалённая работа', 'удаленный формат', 'удалённый формат', 'дистанционн'],
      excludeKeywords: ['не удаленно', 'не удалённо', 'без удаленки', 'без удалёнки'],
    },
  },
  {
    id: 'hh-it',
    kind: 'rss',
    title: 'HeadHunter — IT-вакансии',
    description: 'RSS поиска hh.ru по IT-вакансиям. В отличие от Open API, работает и с IP дата-центров',
    config: {
      url: 'https://hh.ru/search/vacancy/rss?text=%D1%80%D0%B0%D0%B7%D1%80%D0%B0%D0%B1%D0%BE%D1%82%D1%87%D0%B8%D0%BA&professional_role=96&order_by=publication_time',
    },
  },
  {
    id: 'hh-remote-project',
    kind: 'rss',
    title: 'HeadHunter — Удалённая проектная работа',
    description: 'RSS hh.ru: удалённая проектная работа всех профессий — тексты, дизайн, аналитика, маркетинг, разработка',
    config: {
      url: 'https://hh.ru/search/vacancy/rss?schedule=remote&employment=project&order_by=publication_time',
    },
  },
  {
    id: 'geekjob',
    kind: 'rss',
    title: 'GeekJob — IT-вакансии',
    description: 'Официальный RSS GeekJob: вакансии разработчиков, аналитиков, дизайнеров с грейдом и форматом работы',
    config: {
      url: 'https://geekjob.ru/vacancies/rss',
    },
  },
  {
    id: 'freelancehunt',
    kind: 'rss',
    title: 'Freelancehunt — Все проекты',
    description: 'Официальный RSS-фид открытых проектов биржи Freelancehunt',
    config: {
      url: 'https://freelancehunt.com/projects.rss',
    },
  },
  {
    id: 'freelancer',
    kind: 'rss',
    title: 'Freelancer.com — Все проекты и заказы',
    description: 'Официальный RSS-фид открытых проектов и задач международной биржи Freelancer.com',
    config: {
      url: 'https://www.freelancer.com/rss/all.xml',
    },
  },
  {
    id: 'nodesk',
    kind: 'rss',
    title: 'NoDesk — Remote IT Jobs',
    description: 'Официальный RSS-фид удалённых вакансий для разработчиков и IT-специалистов',
    config: {
      url: 'https://nodesk.co/remote-jobs/index.xml',
    },
  },
  {
    id: 'jobicy',
    kind: 'rss',
    title: 'Jobicy — Все вакансии',
    description: 'RSS-фид удалённых вакансий всех направлений с Jobicy',
    config: {
      url: 'https://jobicy.com/feed/job_feed',
    },
  },
  {
    id: 'remoteok',
    kind: 'remoteok',
    title: 'RemoteOK — Все вакансии',
    description: 'Официальный публичный JSON API RemoteOK — международные удалённые вакансии всех направлений',
    config: {
      url: 'https://remoteok.com/api',
      limit: 20,
    },
  },
  {
    id: 'remotive',
    kind: 'remotive',
    title: 'Remotive — Все вакансии',
    description: 'Официальный открытый API Remotive — международные удалённые вакансии всех направлений',
    config: {
      url: 'https://remotive.com/api/remote-jobs',
      limit: 50,
    },
  },
  {
    id: 'arbeitnow',
    kind: 'arbeitnow',
    title: 'Arbeitnow — Вакансии Германии и ЕС',
    description: 'Официальный открытый API Arbeitnow — вакансии Германии и ЕС, в основном на английском',
    config: {
      url: 'https://www.arbeitnow.com/api/job-board-api',
      limit: 50,
    },
  },
  {
    id: 'hn-hiring',
    kind: 'hn',
    title: 'Hacker News — Who is hiring',
    description: 'Комментарии месячного треда «Ask HN: Who is hiring?» — вакансии стартапов, в основном удалённые',
    config: {
      url: 'https://hn.algolia.com/api/v1',
      limit: 100,
    },
  },
  {
    id: 'himalayas',
    kind: 'rss',
    title: 'Himalayas — Все вакансии',
    description: 'RSS-фид международной доски удалённых вакансий Himalayas',
    config: {
      url: 'https://himalayas.app/jobs/rss',
    },
  },
  {
    id: 'jobspresso',
    kind: 'rss',
    title: 'Jobspresso — Отобранные вакансии',
    description: 'RSS-фид Jobspresso — отобранные удалённые вакансии международного рынка',
    config: {
      url: 'https://jobspresso.co/feed/',
    },
  },
  {
    id: 'cryptojobslist',
    kind: 'rss',
    title: 'CryptoJobsList — Web3 вакансии',
    description: 'RSS-фид CryptoJobsList — вакансии web3, крипто и блокчейн-компаний',
    config: {
      url: 'https://api.cryptojobslist.com/jobs.rss',
    },
  },
  {
    id: 'remoteworker-uk',
    kind: 'rss',
    title: 'RemoteWorker UK — Все вакансии',
    description: 'RSS-фид RemoteWorker — удалённые вакансии Великобритании и Европы',
    config: {
      url: 'https://remoteworker.co.uk/feeds/all.xml',
    },
  },
  {
    id: 'landing-jobs',
    kind: 'rss',
    title: 'Landing.jobs — Вакансии Европы',
    description: 'Atom-лента Landing.jobs: IT-вакансии Португалии и Европы, удалённые и в офисе',
    config: {
      url: 'https://landing.jobs/feed',
    },
  },
  {
    id: 'python-jobs',
    kind: 'rss',
    title: 'Python.org — Python Job Board',
    description: 'Официальная доска вакансий Python Software Foundation',
    config: {
      url: 'https://www.python.org/jobs/feed/rss/',
    },
  },
  {
    id: 'golang-projects',
    kind: 'rss',
    title: 'Golang Projects — Go-вакансии',
    description: 'RSS Golang Projects: вакансии для Go-разработчиков, много удалённых',
    config: {
      url: 'https://www.golangprojects.com/rss.xml',
    },
  },
  {
    id: 'larajobs',
    kind: 'rss',
    title: 'LaraJobs — Laravel и PHP',
    description: 'RSS LaraJobs: вакансии для Laravel- и PHP-разработчиков',
    config: {
      url: 'https://larajobs.com/feed',
    },
  },
  {
    id: 'rails-jobs',
    kind: 'rss',
    title: 'Ruby on Rails Jobs',
    description: 'Официальная доска вакансий Ruby on Rails',
    config: {
      url: 'https://jobs.rubyonrails.org/jobs.rss',
    },
  },
  {
    id: 'elixir-jobs',
    kind: 'rss',
    title: 'Elixir Jobs',
    description: 'RSS Elixir Jobs: вакансии для Elixir- и Erlang-разработчиков',
    config: {
      url: 'https://elixirjobs.net/rss',
    },
  },
  {
    id: 'hn-jobs',
    kind: 'rss',
    title: 'Hacker News — Вакансии стартапов YC',
    description: 'RSS hnrss.org: раздел вакансий Hacker News, в основном стартапы Y Combinator',
    config: {
      url: 'https://hnrss.org/jobs',
    },
  },
  {
    id: 'dribbble-jobs',
    kind: 'rss',
    title: 'Dribbble — Вакансии дизайнеров',
    description: 'RSS доски вакансий Dribbble: продуктовые, UI/UX и графические дизайнеры',
    config: {
      url: 'https://dribbble.com/jobs.rss',
    },
  },
  {
    id: 'cryptocurrencyjobs',
    kind: 'rss',
    title: 'Cryptocurrency Jobs — Web3 вакансии',
    description: 'RSS Cryptocurrency Jobs: вакансии криптовалютных и блокчейн-компаний',
    config: {
      url: 'https://cryptocurrencyjobs.co/index.xml',
    },
  },
  {
    id: 'realworkfromanywhere',
    kind: 'rss',
    title: 'Real Work From Anywhere — Удалённо из любой страны',
    description: 'RSS вакансий, открытых для кандидатов из любой страны',
    config: {
      url: 'https://www.realworkfromanywhere.com/rss.xml',
    },
  },
  {
    id: 'aidevboard',
    kind: 'rss',
    title: 'AI Dev Jobs — AI/ML вакансии',
    description: 'RSS-фид AI Dev Jobs: вакансии для AI/ML/LLM-разработчиков и исследователей',
    config: {
      url: 'https://aidevboard.com/feed.xml',
    },
  },
  {
    id: 'nofluffjobs',
    kind: 'rss',
    title: 'No Fluff Jobs — IT-вакансии ЕС с вилками',
    description: 'Официальный RSS No Fluff Jobs: IT-вакансии Польши и Европы с обязательными зарплатными вилками',
    config: {
      url: 'https://nofluffjobs.com/rss',
    },
  },
  {
    id: '4dayweek',
    kind: 'rss',
    title: '4 Day Week — Вакансии с 4-дневной неделей',
    description: 'RSS-фид 4dayweek.io: удалённые и гибкие вакансии с 4-дневной рабочей неделей',
    config: {
      url: 'https://4dayweek.io/feed',
    },
  },
  {
    id: 'remotegamejobs',
    kind: 'rss',
    title: 'Remote Game Jobs — Удалённый геймдев',
    description: 'RSS-фид Remote Game Jobs: удалённые вакансии в игровой индустрии',
    config: {
      url: 'https://remotegamejobs.com/feed.rss',
    },
  },
  {
    id: 'typescriptjobs',
    kind: 'rss',
    title: 'TypeScript Jobs — Вакансии TypeScript',
    description: 'RSS-фид TypeScriptJobs: вакансии для TypeScript-разработчиков',
    config: {
      url: 'https://typescriptjobs.net/feed.xml',
    },
  },
  {
    id: 'authenticjobs',
    kind: 'rss',
    title: 'Authentic Jobs — Дизайн и разработка',
    description: 'RSS-фид Authentic Jobs: модерируемые вакансии в дизайне, разработке и продукте',
    config: {
      url: 'https://authenticjobs.com/job-feed.xml',
    },
  },
  {
    id: 'workingnomads',
    kind: 'workingnomads',
    title: 'Working Nomads — Удалённые вакансии',
    description: 'Открытый API Working Nomads: удалённые вакансии с компанией, категорией и тегами. Из российских сетей ответ обрывается, поэтому через прокси',
    config: {
      url: 'https://www.workingnomads.com/api/exposed_jobs/',
      proxy: true,
    },
  },
  {
    id: 'ats-greenhouse',
    kind: 'ats',
    title: 'Карьерные страницы компаний — Greenhouse',
    description: 'Публичный API системы найма Greenhouse: вакансии IT-компаний прямо с их карьерных страниц, без ключа',
    config: {
      provider: 'greenhouse',
      perPoll: 5,
      timeoutMs: 10_000,
      maxAgeDays: 30,
      companies: [
        'sportygroup=Sporty Group',
        'fivetran=Fivetran',
        'pubnub=PubNub',
        'databricks',
        'stripe',
        'anthropic',
        'cloudflare',
        'elastic',
        'datadog',
        'okta',
        'okx',
        'nebius',
        'mongodb',
        'samsara',
        'canonical',
        'brex',
        'binance',
        'adyen',
        'affirm',
        'gitlab',
        'coinbase',
        'deliveroo',
        'wolt',
        'airbnb',
        'lyft',
        'scaleai',
        'reddit',
        'pinterest',
        'robinhood',
        'figma',
        'grafanalabs',
        'twilio',
        'mozilla',
        'asana',
        'ripple',
        'intercom',
        'instacart',
        'vercel',
        'gusto',
        'chime',
        'wrike',
        'jfrog',
        'monzo',
        'neo4j',
        'duolingo',
        'fastly',
        'tailscale',
        'jetbrains',
        'discord',
        'mixpanel',
        'bitwarden',
        'bitpanda',
        'gemini',
        'n26',
        'contentful',
        'coursera',
        'fireblocks',
        'wise',
        'dropbox',
        'wikimedia',
        'circleci',
        'cockroachlabs',
        'yugabyte',
        'veriff',
        'consensys',
        'lattice',
        'planetscale',
        'typeform',
        'descript',
        'calendly',
        'aptoslabs',
        'airtable',
        'netlify',
        'stabilityai',
        'udemy',
        'tenableinc=Tenable',
        'oura=Oura',
        'enveritas=Enveritas',
        'humansignal=Human Signal',
        'fanaticsfbg=Fanatics',
        'stackadapt=StackAdapt',
        'wargamingen=Wargaming',
      ],
    },
  },
  {
    id: 'ats-ashby',
    kind: 'ats',
    title: 'Карьерные страницы компаний — Ashby',
    description: 'Публичный API системы найма Ashby: вакансии IT-компаний прямо с их карьерных страниц, без ключа',
    config: {
      provider: 'ashby',
      perPoll: 5,
      timeoutMs: 10_000,
      maxAgeDays: 30,
      companies: [
        'harvey=Harvey',
        'trm-labs=TRM Labs',
        'openai=OpenAI',
        'harvey=Harvey',
        'snowflake=Snowflake',
        'clickhouse=ClickHouse',
        'elevenlabs=ElevenLabs',
        'notion=Notion',
        'perplexity=Perplexity',
        'plaid=Plaid',
        'preply=Preply',
        'cohere=Cohere',
        '1password=1Password',
        'socure=Socure',
        'temporal=Temporal',
        'supabase=Supabase',
        'writer=Writer',
        'amplitude=Amplitude',
        'sentry=Sentry',
        'pleo=Pleo',
        'replit=Replit',
        'linear=Linear',
        'redis=Redis',
        'alchemy=Alchemy',
        'webflow=Webflow',
        'paddle=Paddle',
        'persona=Persona',
        'phantom=Phantom',
        'ledger=Ledger',
        'miro=Miro',
        'zapier=Zapier',
        'circle=Circle',
        'posthog=PostHog',
        'babbel=Babbel',
        'outschool=Outschool',
        'dune=Dune',
        'manychat=ManyChat',
        'dodo=Dodo Brands',
        'mistral=Mistral AI',
        'nethermind=Nethermind',
        'sanity=Sanity',
        'circuithub=CircuitHub',
        'oyster=Oyster',
        'voodoo=Voodoo',
        'mapbox=Mapbox',
        'vclusterlabs=VCluster Labs',
        'rain=Rain',
        'glitch=Glitch',
        'rohlik=Rohlik',
        'facilityos=FacilityOS',
        'adapty-io=Adapty',
        'mollie=Mollie',
        'turnkey=Turnkey',
      ],
    },
  },
  {
    id: 'ats-lever',
    kind: 'ats',
    title: 'Карьерные страницы компаний — Lever',
    description: 'Публичный API системы найма Lever: вакансии IT-компаний прямо с их карьерных страниц, без ключа',
    config: {
      provider: 'lever',
      perPoll: 5,
      timeoutMs: 10_000,
      maxAgeDays: 30,
      companies: [
        'palantir=Palantir',
        'xsolla=Xsolla',
        'spotify=Spotify',
        'toptal=Toptal',
        'offchainlabs=Offchain Labs',
        'sphere-laboratories=Sphere Laboratories',
        'pigment=Pigment',
        'sonarsource=SonarSource',
        'unlimit=Unlimit',
        'airslate=Airslate',
      ],
    },
  },
  {
    id: 'ats-workable',
    kind: 'ats',
    title: 'Карьерные страницы компаний — Workable',
    description: 'Публичный API системы найма Workable: вакансии компаний с их карьерных страниц, без ключа',
    config: {
      provider: 'workable',
      perPoll: 3,
      timeoutMs: 10_000,
      maxAgeDays: 30,
      companies: ['huggingface=Hugging Face', 'modash=Modash', 'blueground=Blueground', 'the-vault-2=The Vault', 'mythwright=Mythwright', 'staygenki=StayGenki'],
    },
  },
  {
    id: 'ats-workday',
    kind: 'ats',
    title: 'Карьерные страницы компаний — Workday',
    description: 'Публичное API системы найма Workday: вакансии крупнейших работодателей прямо с их карьерных страниц, без ключа',
    config: {
      provider: 'workday',
      perPoll: 2,
      timeoutMs: 15_000,
      maxAgeDays: 30,
      companies: [
        'nvidia@wd5=NVIDIA|NVIDIAExternalCareerSite',
        'boeing@wd1=Boeing|EXTERNAL_CAREERS',
        'astrazeneca@wd3=AstraZeneca|Careers',
        'pfizer@wd1=Pfizer|PfizerCareers',
        'unilever@wd3=Unilever|Unilever_Experienced_Professionals',
        'geaerospace@wd5=GE Aerospace|GE_ExternalSite',
        'ttmtech@wd5=TTM Technologies|jobs',
      ],
    },
  },
  {
    id: 'rt-solar',
    kind: 'sitemap',
    title: 'RT-Solar — Вакансии',
    description: 'Вакансии ИБ-компании RT-Solar из карты сайта team.rt-solar.ru',
    config: {
      company: 'Солар',
      listUrl: 'https://team.rt-solar.ru/vacancies/',
      pattern: String.raw`/vacancies/(\d+)`,
      perPoll: 10,
      delayMs: 1500,
      maxAgeDays: 30,
    },
  },
  {
    id: 'avito-career',
    kind: 'sitemap',
    title: 'Авито — Карьерные вакансии',
    description: 'Вакансии Авито из карты сайта career.avito.com: страницы вакансий по направлениям',
    config: {
      company: 'Авито',
      url: 'https://career.avito.com/sitemap-iblock-2.xml',
      pattern: String.raw`/vacancies/[a-z0-9_-]+/(\d+)`,
      perPoll: 10,
      delayMs: 1500,
      maxAgeDays: 30,
    },
  },
  {
    id: 'crpt',
    kind: 'sitemap',
    title: 'Честный Знак (CRPT) — Вакансии',
    description: 'Вакансии ЦРПТ («Честный знак») из карты сайта career.crpt.ru',
    config: {
      company: 'Честный Знак',
      url: 'https://career.crpt.ru/sitemap.xml',
      pattern: String.raw`/vacancies/([a-z0-9-]+)`,
      perPoll: 10,
      delayMs: 1500,
      maxAgeDays: 30,
    },
  },
  {
    id: 'croc-career',
    kind: 'sitemap',
    title: 'КРОК — Вакансии',
    description: 'Вакансии КРОК из карты сайта careers.croc.ru',
    config: {
      company: 'КРОК',
      listUrl: 'https://careers.croc.ru/vacancies/',
      pattern: String.raw`/vacancies/([a-z0-9-]+)/?$`,
      perPoll: 10,
      delayMs: 1500,
      maxAgeDays: 30,
    },
  },
  {
    id: 'nekki',
    kind: 'sitemap',
    title: 'Nekki — Вакансии',
    description: 'Вакансии Nekki из карты сайта nekki.com',
    config: {
      company: 'Nekki',
      url: 'https://nekki.com/sitemap.xml',
      pattern: String.raw`/vacancy/([a-z0-9-]+)`,
      perPoll: 10,
      delayMs: 1500,
      maxAgeDays: 30,
    },
  },
  {
    id: 'sber2b',
    kind: 'sitemap',
    title: 'Сбер2Б — Вакансии',
    description: 'Вакансии Сбер2Б из карты сайта sber2b.huntflow.io',
    config: {
      company: 'Сбер2Б',
      url: 'https://sber2b.huntflow.io/sitemap.xml',
      pattern: String.raw`/vacancy/([a-z0-9-]+)`,
      perPoll: 10,
      delayMs: 1500,
      maxAgeDays: 30,
    },
  },
  {
    id: 'jahon-school',
    kind: 'sitemap',
    title: 'Jahon School — Вакансии',
    description: 'Вакансии Jahon School из карты сайта huntflow-борда',
    config: {
      company: 'Jahon School',
      url: 'https://jahonschoolhrdepartment.huntflow.io/sitemap.xml',
      pattern: String.raw`/vacancy/([a-z0-9-]+)`,
      perPoll: 10,
      delayMs: 1500,
      maxAgeDays: 30,
    },
  },
  {
    id: 'ats-recruitee',
    kind: 'ats',
    title: 'Карьерные страницы компаний — Recruitee',
    description: 'Публичный API системы найма Recruitee: вакансии компаний с их карьерных страниц, без ключа',
    config: {
      provider: 'recruitee',
      perPoll: 3,
      maxAgeDays: 30,
      companies: ['tether=Tether', 'bunq=bunq', 'centreon=Centreon', 'mayflower=Mayflower', 'infomedijidoo=Infomedia'],
    },
  },
  {
    id: 'ats-smartrecruiters',
    kind: 'ats',
    title: 'Карьерные страницы компаний — SmartRecruiters',
    description: 'Публичный API системы найма SmartRecruiters: вакансии компаний из списка.',
    config: {
      provider: 'smartrecruiters',
      perPoll: 3,
      maxAgeDays: 30,
      companies: ['PeopleCanFly=People Can Fly'],
    },
  },
  {
    id: 'ats-pinpoint',
    kind: 'ats',
    title: 'Карьерные страницы компаний — Pinpoint',
    description: 'Публичная лента вакансий системы найма Pinpoint: компании из списка.',
    config: {
      provider: 'pinpoint',
      perPoll: 3,
      companies: ['indrive=inDrive', 'tabby=Tabby'],
    },
  },
  {
    id: 'ats-bamboohr',
    kind: 'ats',
    title: 'Карьерные страницы компаний — BambooHR',
    description: 'Публичный список вакансий BambooHR: компании из списка, без описаний.',
    config: {
      provider: 'bamboohr',
      perPoll: 3,
      companies: ['inexgroup=INEX Group', 'torrero=Torrero', 'welltory=Welltory'],
    },
  },
  {
    id: 'ats-personio',
    kind: 'ats',
    title: 'Карьерные страницы компаний — Personio',
    description: 'Публичный XML-фид вакансий европейских компаний на платформе Personio, без ключа.',
    config: {
      provider: 'personio',
      perPoll: 3,
      maxAgeDays: 30,
      companies: ['tado=tado', 'clark=Clark', 'orderbird=orderbird', 'personio-gmbh=Personio', 'tonies=tonies'],
    },
  },
  {
    id: 'ats-teamtailor',
    kind: 'ats',
    title: 'Карьерные страницы компаний — Teamtailor',
    description: 'Публичный JSON-фид вакансий компаний на платформе Teamtailor (JSON Feed + schema.org JobPosting), без ключа.',
    config: {
      provider: 'teamtailor',
      perPoll: 3,
      maxAgeDays: 30,
      companies: ['tradingview=TradingView'],
    },
  },
  {
    id: 'vuejobs',
    kind: 'rss',
    title: 'VueJobs — Вакансии Vue.js и Frontend',
    description: 'Международный RSS-фид вакансий для разработчиков Vue.js, Nuxt и современного фронтенда',
    config: {
      url: 'https://vuejobs.com/feed',
    },
  },
  {
    id: 'djangojobs',
    kind: 'rss',
    title: 'DjangoJobs — Вакансии Python и Django',
    description: 'Международный RSS-фид вакансий по Python и фреймворку Django',
    config: {
      url: 'https://djangojobs.net/jobs/feed/',
    },
  },
  {
    id: 'berlinstartupjobs',
    kind: 'rss',
    title: 'Berlin Startup Jobs — Engineering',
    description: 'Инженерные вакансии технологических стартапов Берлина и ЕС (удалёнка и релокация)',
    config: {
      url: 'https://berlinstartupjobs.com/engineering/feed/',
    },
  },
  {
    id: 'hasjob',
    kind: 'rss',
    title: 'HasJob — Инженерные вакансии и проекты',
    description: 'Официальный Atom-фид технологических вакансий и заказов сообщества HasGeek (HasJob)',
    config: {
      url: 'https://hasjob.co/feed',
    },
  },
  {
    id: 'getmatch',
    kind: 'sitemap',
    title: 'getmatch — IT-вакансии',
    description: 'IT-вакансии getmatch.ru из карты сайта: разметка JobPosting и зарплата из описания страницы (API закрыт в robots.txt и не используется)',
    config: {
      url: 'https://getmatch.ru/sitemap.xml',
      pattern: String.raw`/vacancies/(\d+)-`,
      perPoll: 15,
      delayMs: 1500,
      maxAgeDays: 30,
    },
  },
  {
    id: 'foxford',
    kind: 'sitemap',
    title: 'Фоксфорд — Вакансии',
    description: 'Вакансии онлайн-школы «Фоксфорд» из карты сайта jobs.foxford.ru: страницы без разметки JobPosting, зарплата — текстом на странице',
    config: {
      company: 'Фоксфорд',
      listUrl: 'https://jobs.foxford.ru/vacancies',
      pattern: String.raw`/vacancies/([a-z0-9-]+)`,
      perPoll: 10,
      delayMs: 1500,
      maxAgeDays: 30,
    },
  },
  {
    id: 'adzuna-us',
    kind: 'adzuna',
    title: 'Adzuna — Вакансии США',
    description: 'Официальный API Adzuna: вакансии США всех отраслей. Требует ключи RADAR_ADZUNA_APP_ID и RADAR_ADZUNA_APP_KEY в переменных окружения.',
    config: {
      country: 'us',
      limit: 50,
    },
  },
  {
    id: 'alexandria-jobs',
    kind: 'alexandria',
    title: 'Alexandria — Международные вакансии (BlitzAPI)',
    description: 'Официальный API Firecrawl Alexandria: международные корпоративные вакансии BlitzAPI (~33k живых). Требует FIRECRAWL_API_KEY в переменных окружения; кредиты Firecrawl списываются за запись, пустые ответы бесплатны.',
    config: {
      lastDays: 30,
      maxResults: 20,
    },
  },
  // --- RU-батч 1 (2026-11-04): hh по ролям через RSS (API за WAF), нишевые RSS, публичные TG-каналы ---
  {
    id: 'hh-product',
    kind: 'rss',
    title: 'HeadHunter — Продакт-менеджеры',
    description: 'RSS поиска hh.ru по роли «Менеджер продукта»: вакансии продукта всех отраслей',
    config: {
      url: 'https://hh.ru/search/vacancy/rss?professional_role=73&order_by=publication_time',
    },
  },
  {
    id: 'hh-project',
    kind: 'rss',
    title: 'HeadHunter — Проджект-менеджеры',
    description: 'RSS поиска hh.ru по роли «Руководитель проектов»: управление проектами во всех отраслях',
    config: {
      url: 'https://hh.ru/search/vacancy/rss?professional_role=107&order_by=publication_time',
    },
  },
  {
    id: 'hh-analytics',
    kind: 'rss',
    title: 'HeadHunter — Аналитики',
    description: 'RSS поиска hh.ru по аналитическим ролям: аналитик, системный, бизнес-, BI- и продуктовый аналитик',
    config: {
      url: 'https://hh.ru/search/vacancy/rss?professional_role=10&professional_role=148&professional_role=150&professional_role=156&professional_role=164&order_by=publication_time',
    },
  },
  {
    id: 'hh-design',
    kind: 'rss',
    title: 'HeadHunter — Дизайнеры',
    description: 'RSS поиска hh.ru по ролям «Дизайнер, художник», «Гейм-дизайнер» и «Арт-директор»',
    config: {
      url: 'https://hh.ru/search/vacancy/rss?professional_role=34&professional_role=25&professional_role=12&order_by=publication_time',
    },
  },
  {
    id: 'hh-qa',
    kind: 'rss',
    title: 'HeadHunter — Тестировщики (QA)',
    description: 'RSS поиска hh.ru по роли «Тестировщик»: ручное и автоматизированное тестирование',
    config: {
      url: 'https://hh.ru/search/vacancy/rss?professional_role=124&order_by=publication_time',
    },
  },
  {
    id: 'hh-devops',
    kind: 'rss',
    title: 'HeadHunter — DevOps и администрирование',
    description: 'RSS поиска hh.ru по ролям DevOps-инженер, системный администратор, сетевой и системный инженер',
    config: {
      url: 'https://hh.ru/search/vacancy/rss?professional_role=160&professional_role=113&professional_role=112&professional_role=114&order_by=publication_time',
    },
  },
  {
    id: 'hh-marketing',
    kind: 'rss',
    title: 'HeadHunter — Маркетинг и реклама',
    description: 'RSS поиска hh.ru по маркетинговым ролям: интернет-маркетолог, SMM, маркетолог-аналитик, маркетплейсы',
    config: {
      url: 'https://hh.ru/search/vacancy/rss?professional_role=68&professional_role=3&professional_role=163&professional_role=170&professional_role=182&order_by=publication_time',
    },
  },
  {
    id: 'hh-support',
    kind: 'rss',
    title: 'HeadHunter — Техподдержка',
    description: 'RSS поиска hh.ru по роли «Специалист технической поддержки»',
    config: {
      url: 'https://hh.ru/search/vacancy/rss?professional_role=121&order_by=publication_time',
    },
  },
  {
    id: 'hh-sales',
    kind: 'rss',
    title: 'HeadHunter — Продажи',
    description: 'RSS поиска hh.ru по ролям продаж: менеджер по продажам, руководитель и координатор отдела продаж',
    config: {
      url: 'https://hh.ru/search/vacancy/rss?professional_role=70&professional_role=106&professional_role=54&order_by=publication_time',
    },
  },
  {
    id: 'hh-infosec',
    kind: 'rss',
    title: 'HeadHunter — Информационная безопасность',
    description: 'RSS поиска hh.ru по ролям ИБ: специалист по информационной безопасности, AppSec, SOC, пентест',
    config: {
      url: 'https://hh.ru/search/vacancy/rss?professional_role=116&order_by=publication_time',
    },
  },
  {
    id: 'hh-1c',
    kind: 'rss',
    title: 'HeadHunter — 1С',
    description: 'RSS поиска hh.ru по запросу «1С»: программисты, консультанты и аналитики 1С',
    config: {
      url: 'https://hh.ru/search/vacancy/rss?text=1%D0%A1&search_field=name&order_by=publication_time',
    },
  },
  {
    id: 'pawetta',
    kind: 'rss',
    title: 'Pawetta — Digital-вакансии',
    description: 'Официальный RSS pawetta.ru: вакансии digital, маркетинга и дизайна',
    config: {
      url: 'https://pawetta.ru/feed/',
    },
  },
  {
    id: 'tg-forproducts',
    kind: 'telegram',
    title: 'Telegram — @forproducts: вакансии продукта',
    description: 'Публичный TG-канал о вакансиях продакт-менеджеров и product owner-ов',
    config: {
      channel: 'forproducts',
    },
  },
  {
    id: 'tg-hireproproduct',
    kind: 'telegram',
    title: 'Telegram — @hireproproduct: продукт',
    description: 'Публичный TG-канал с вакансиями продуктовых менеджеров',
    config: {
      channel: 'hireproproduct',
    },
  },
  {
    id: 'tg-product-design-jobs',
    kind: 'telegram',
    title: 'Telegram — @product_design_jobs: продуктовый дизайн',
    description: 'Публичный TG-канал с вакансиями продуктовых и UX/UI-дизайнеров',
    config: {
      channel: 'product_design_jobs',
    },
  },
  {
    id: 'tg-motion-design-jobs',
    kind: 'telegram',
    title: 'Telegram — @motion_design_jobs: motion-дизайн',
    description: 'Публичный TG-канал с вакансиями motion-дизайнеров и аниматоров',
    config: {
      channel: 'motion_design_jobs',
    },
  },
  {
    id: 'tg-juno-jobs',
    kind: 'telegram',
    title: 'Telegram — @juno_jobs: джуны и стажировки',
    description: 'Публичный TG-канал с junior-вакансиями и стажировками для начинающих',
    config: {
      channel: 'juno_jobs',
    },
  },
  {
    id: 'tg-jobs-juniors-remote',
    kind: 'telegram',
    title: 'Telegram — @jobs_juniors_remote: удалёнка для джунов',
    description: 'Публичный TG-канал с удалёнными junior-вакансиями',
    config: {
      channel: 'jobs_juniors_remote',
    },
  },
  {
    id: 'tg-job4analyst-junior',
    kind: 'telegram',
    title: 'Telegram — @job4analyst_junior: аналитики без опыта',
    description: 'Публичный TG-канал с вакансиями и стажировками для начинающих аналитиков',
    config: {
      channel: 'job4analyst_junior',
    },
  },
  {
    id: 'tg-ya-jobs',
    kind: 'telegram',
    title: 'Telegram — @ya_jobs: Яндекс нанимает',
    description: 'Корпоративный канал Яндекса с вакансиями для разработчиков',
    config: {
      channel: 'ya_jobs',
    },
  },
  {
    id: 'tg-yandexcareers',
    kind: 'telegram',
    title: 'Telegram — @yandexcareers: YandexCareers',
    description: 'Канал Яндекс Карьеры с вакансиями Яндекса',
    config: {
      channel: 'yandexcareers',
    },
  },
  {
    id: 'tg-mts-digital',
    kind: 'telegram',
    title: 'Telegram — @mts_digital: MTS Digital',
    description: 'Официальный канал МТС Digital: вакансии и новости технологических команд',
    config: {
      channel: 'mts_digital',
    },
  },
  {
    id: 'tg-sibur-career',
    kind: 'telegram',
    title: 'Telegram — @sibur_career: СИБУР',
    description: 'Карьерный канал СИБУРа: вакансии и стажировки',
    config: {
      channel: 'sibur_career',
    },
  },
  {
    id: 'tg-lamoda-tech',
    kind: 'telegram',
    title: 'Telegram — @lamoda_tech: Lamoda Tech',
    description: 'Корпоративный канал Lamoda Tech с IT-вакансиями',
    config: {
      channel: 'lamoda_tech',
    },
  },
  {
    id: 'tg-distantsiya',
    kind: 'telegram',
    title: 'Telegram — @distantsiya: Дистанция',
    description: 'Публичный TG-канал с удалёнными вакансиями',
    config: {
      channel: 'distantsiya',
    },
  },
  {
    id: 'tg-remote-job-ru',
    kind: 'telegram',
    title: 'Telegram — @remote_job_ru: удалённая работа',
    description: 'Публичный TG-канал с удалённой работой для IT-специалистов',
    config: {
      channel: 'remote_job_ru',
    },
  },
  {
    id: 'tg-stagirovky',
    kind: 'telegram',
    title: 'Telegram — @stagirovky: стажировки',
    description: 'Публичный TG-канал со стажировками и программами для студентов',
    config: {
      channel: 'stagirovky',
    },
  },
  {
    id: 'tg-startup-job-russia',
    kind: 'telegram',
    title: 'Telegram — @startup_job_russia: стартапы',
    description: 'Публичный TG-канал с вакансиями в российских стартапах',
    config: {
      channel: 'startup_job_russia',
    },
  },
  {
    id: 'tg-vacancysmm',
    kind: 'telegram',
    title: 'Telegram — @vacancysmm: SMM и маркетинг',
    description: 'Публичный TG-канал с вакансиями в SMM, контенте и маркетинге',
    config: {
      channel: 'vacancysmm',
    },
  },
  {
    id: 'tg-ai-ml-bigdata',
    kind: 'telegram',
    title: 'Telegram — @ai_machinelearning_big_data: AI/ML и Big Data',
    description: 'Публичный TG-канал Machinelearning: вакансии и новости AI, ML и Big Data',
    config: {
      channel: 'ai_machinelearning_big_data',
    },
  },
  {
    id: 'djinni',
    kind: 'rss',
    title: 'Djinni — IT-вакансии Украины',
    description: 'Крупнейшая украинская IT-доска: анонимный поиск кандидатов, много удалённых вакансий',
    config: {
      url: 'https://djinni.co/jobs/rss/',
    },
  },
  {
    id: 'dou-jobs',
    kind: 'rss',
    title: 'DOU Jobs — IT-вакансии Украины',
    description: 'Главная IT-доска Украины (jobs.dou.ua): вакансии украинских и международных компаний',
    config: {
      url: 'https://jobs.dou.ua/vacancies/feeds/',
    },
  },
  {
    id: 'hh-kz',
    kind: 'rss',
    title: 'HeadHunter Казахстан — IT и digital-вакансии',
    description: 'Поисковый RSS HeadHunter Казахстан (hh.kz): IT, аналитика, дизайн, маркетинг и продакт',
    config: {
      url: `https://hh.kz/search/vacancy/rss?${HH_DIGITAL_ROLES_QUERY}&order_by=publication_time`,
    },
  },
  {
    id: 'hh-ge',
    kind: 'rss',
    title: 'HeadHunter Грузия — IT и digital-вакансии',
    description: 'Поисковый RSS HeadHunter Грузия (headhunter.ge): IT, аналитика, дизайн, маркетинг и продакт',
    config: {
      url: `https://headhunter.ge/search/vacancy/rss?${HH_DIGITAL_ROLES_QUERY}&order_by=publication_time`,
    },
  },
  {
    id: 'zarplata-ru',
    kind: 'rss',
    title: 'Zarplata.ru — Вакансии России',
    description: 'Поисковый RSS российской доски Zarplata.ru: вакансии регионов России',
    config: {
      url: 'https://www.zarplata.ru/search/vacancy/rss',
    },
  },
  {
    id: 'jobindex-dk',
    kind: 'rss',
    title: 'Jobindex — Вакансии Дании',
    description: 'Крупнейшая доска вакансий Дании (jobindex.dk): все отрасли, включая IT',
    config: {
      url: 'https://www.jobindex.dk/jobsoegning.rss',
    },
  },
  // jsjobbs removed by plan 022/2.1a: a secondary aggregator that re-serves Microsoft and other
  // companies' vacancies with the wrong post type.
  {
    id: 'virtual-vocations',
    kind: 'rss',
    title: 'Virtual Vocations — Удалённые вакансии США',
    description: 'Проверенные удалённые вакансии США (virtualvocations.com): публичный RSS, часть описаний может быть сокращена',
    config: {
      url: 'https://www.virtualvocations.com/rss',
    },
  },
  {
    id: 'swissdevjobs',
    kind: 'rss',
    title: 'SwissDevJobs — IT-вакансии Швейцарии',
    description: 'Официальный RSS-фид IT-вакансий Швейцарии: высокие зарплаты, прозрачные вилки (swissdevjobs.ch)',
    config: {
      url: 'https://swissdevjobs.ch/rss',
    },
  },
  ...CAREER_SITE_PRESETS,
  ...JSON_BOARD_PRESETS,
  ...HH_EMPLOYER_PRESETS,
  ...HH_NAME_EMPLOYER_PRESETS,
  { id: 'tg-freeit-job', kind: 'telegram', title: 'Telegram — @freeIT_job: IT-вакансии', description: 'Публичный TG-канал с IT-вакансиями', config: { channel: 'freeIT_job' } },
  { id: 'tg-frontend-jobs-vakansii', kind: 'telegram', title: 'Telegram — @frontend_jobs_vakansii: Frontend-вакансии', description: 'Публичный TG-канал с вакансиями для Frontend-разработчиков', config: { channel: 'frontend_jobs_vakansii' } },
  { id: 'tg-python-vakansii-jobs', kind: 'telegram', title: 'Telegram — @python_vakansii_jobs: Python-вакансии', description: 'Публичный TG-канал с вакансиями для Python-разработчиков', config: { channel: 'python_vakansii_jobs' } },
  { id: 'tg-java-jobs-vakansii', kind: 'telegram', title: 'Telegram — @java_jobs_vakansii: Java-вакансии', description: 'Публичный TG-канал с вакансиями для Java-разработчиков', config: { channel: 'java_jobs_vakansii' } },
  { id: 'tg-golang-go-jobs-vakansii', kind: 'telegram', title: 'Telegram — @golang_go_jobs_vakansii: Golang-вакансии', description: 'Публичный TG-канал с вакансиями для Golang-разработчиков', config: { channel: 'golang_go_jobs_vakansii' } },
  { id: 'tg-php-jobs-vakansii', kind: 'telegram', title: 'Telegram — @php_jobs_vakansii: PHP-вакансии', description: 'Публичный TG-канал с вакансиями для PHP-разработчиков', config: { channel: 'php_jobs_vakansii' } },
  { id: 'tg-vakansii-1s-programmist', kind: 'telegram', title: 'Telegram — @vakansii_1s_programmist: 1C-вакансии', description: 'Публичный TG-канал с вакансиями для 1С-разработчиков', config: { channel: 'vakansii_1s_programmist' } },
  { id: 'tg-c-dotnet-jobs-vakansii', kind: 'telegram', title: 'Telegram — @c_dotnet_jobs_vakansii: .NET-вакансии', description: 'Публичный TG-канал с вакансиями для .NET-разработчиков', config: { channel: 'c_dotnet_jobs_vakansii' } },
  { id: 'tg-cpp-jobs-vakansii', kind: 'telegram', title: 'Telegram — @cpp_jobs_vakansii: C++ вакансии', description: 'Публичный TG-канал с вакансиями для C++ разработчиков', config: { channel: 'cpp_jobs_vakansii' } },
  { id: 'tg-node-js-jobs-vakansii', kind: 'telegram', title: 'Telegram — @node_js_jobs_vakansii: Node.js вакансии', description: 'Публичный TG-канал с вакансиями для Node.js разработчиков', config: { channel: 'node_js_jobs_vakansii' } },
  { id: 'tg-unity-jobs-vakansii', kind: 'telegram', title: 'Telegram — @unity_jobs_vakansii: Unity вакансии', description: 'Публичный TG-канал с вакансиями для Unity разработчиков', config: { channel: 'unity_jobs_vakansii' } },
  { id: 'tg-devops-jobs-vakansii', kind: 'telegram', title: 'Telegram — @devops_jobs_vakansii: DevOps вакансии', description: 'Публичный TG-канал с вакансиями для DevOps инженеров', config: { channel: 'devops_jobs_vakansii' } },
  { id: 'tg-qa-testirovshchik-jobs-vakansii', kind: 'telegram', title: 'Telegram — @qa_testirovshchik_jobs_vakansii: QA вакансии', description: 'Публичный TG-канал с вакансиями для QA инженеров', config: { channel: 'qa_testirovshchik_jobs_vakansii' } },
  { id: 'tg-ios-swift-jobs-vakansii', kind: 'telegram', title: 'Telegram — @ios_swift_jobs_vakansii: iOS вакансии', description: 'Публичный TG-канал с вакансиями для iOS разработчиков', config: { channel: 'ios_swift_jobs_vakansii' } },
  { id: 'tg-vakansii-android-jobs', kind: 'telegram', title: 'Telegram — @vakansii_android_jobs: Android вакансии', description: 'Публичный TG-канал с вакансиями для Android разработчиков', config: { channel: 'vakansii_android_jobs' } },
  { id: 'tg-flutter-dart-jobs-vakansii', kind: 'telegram', title: 'Telegram — @flutter_dart_jobs_vakansii: Flutter вакансии', description: 'Публичный TG-канал с вакансиями для Flutter разработчиков', config: { channel: 'flutter_dart_jobs_vakansii' } },
  { id: 'tg-data-engineer-vakansii', kind: 'telegram', title: 'Telegram — @data_engineer_vakansii: Data Engineer вакансии', description: 'Публичный TG-канал с вакансиями для Data Engineer-ов', config: { channel: 'data_engineer_vakansii' } },
  { id: 'tg-data-science-ml-vakansii', kind: 'telegram', title: 'Telegram — @data_science_ml_vakansii: Data Science вакансии', description: 'Публичный TG-канал с вакансиями в Data Science и ML', config: { channel: 'data_science_ml_vakansii' } },
  { id: 'tg-analitik-dannyh-vakansii', kind: 'telegram', title: 'Telegram — @analitik_dannyh_vakansii: Аналитик данных', description: 'Публичный TG-канал с вакансиями для аналитиков данных', config: { channel: 'analitik_dannyh_vakansii' } },
  { id: 'tg-sistemny-analitik-vakansii', kind: 'telegram', title: 'Telegram — @sistemny_analitik_vakansii: Системный аналитик', description: 'Публичный TG-канал с вакансиями для системных аналитиков', config: { channel: 'sistemny_analitik_vakansii' } },
  { id: 'tg-biznes-analitik-vakansii', kind: 'telegram', title: 'Telegram — @biznes_analitik_vakansii: Бизнес-аналитик', description: 'Публичный TG-канал с вакансиями для бизнес-аналитиков', config: { channel: 'biznes_analitik_vakansii' } },
  { id: 'tg-product-analyst-vakansii', kind: 'telegram', title: 'Telegram — @product_analyst_vakansii: Продуктовый аналитик', description: 'Публичный TG-канал с вакансиями для продуктовых аналитиков', config: { channel: 'product_analyst_vakansii' } },
  { id: 'tg-project-manager-pm-vakansii', kind: 'telegram', title: 'Telegram — @project_manager_pm_vakansii: Project Manager', description: 'Публичный TG-канал с вакансиями для Project Manager-ов', config: { channel: 'project_manager_pm_vakansii' } },
  { id: 'tg-product-manager-vakansii', kind: 'telegram', title: 'Telegram — @product_manager_vakansii: Product Manager', description: 'Публичный TG-канал с вакансиями для Product Manager-ов', config: { channel: 'product_manager_vakansii' } },
  { id: 'tg-hr-it-rekruter-jobs-vakansii', kind: 'telegram', title: 'Telegram — @hr_it_rekruter_jobs_vakansii: HR/Recruiter', description: 'Публичный TG-канал с вакансиями для HR и IT-рекрутеров', config: { channel: 'hr_it_rekruter_jobs_vakansii' } },
  // Tilda, No-code, Web design & Freelance gigs cluster
  { id: 'tg-tilda-experts', kind: 'telegram', title: 'Telegram — @tilda_experts: Tilda Experts — вакансии и проекты', description: 'Официальный публичный канал сообщества экспертов Tilda', config: { channel: 'tilda_experts' } },
  { id: 'tg-tildoshnaya', kind: 'telegram', title: 'Telegram — @tildoshnaya: Тильдошная — дизайн и разработка', description: 'Публичный канал и заказы сообщества Тильдошная', config: { channel: 'tildoshnaya' } },
  { id: 'tg-mari-vakansii', kind: 'telegram', title: 'Telegram — @mari_vakansii: Мари про вакансии — инфобизнес и сайты', description: 'Заказы и вакансии на сайты, лендинги и инфобизнес', config: { channel: 'mari_vakansii' } },
  { id: 'tg-job-webdev', kind: 'telegram', title: 'Telegram — @job_webdev: Работа — вёрстка и фронтенд', description: 'Заказы и вакансии по веб-разработке, сайтам и вёрстке', config: { channel: 'job_webdev' } },
  { id: 'tg-design-jobs-uxui', kind: 'telegram', title: 'Telegram — @design_jobs_uxui: UX/UI & Web Design', description: 'Вакансии и проекты по веб-дизайну и интерфейсам', config: { channel: 'design_jobs_uxui' } },
  { id: 'tg-figma-jobs', kind: 'telegram', title: 'Telegram — @figma_jobs: Figma & UI/UX вакансии', description: 'Канал вакансий и заказов для дизайнеров в Figma', config: { channel: 'figma_jobs' } },
  { id: 'tg-dribbble-jobs', kind: 'telegram', title: 'Telegram — @dribbble_jobs: Дизайн и креатив', description: 'Вакансии для веб- и графических дизайнеров', config: { channel: 'dribbble_jobs' } },
  { id: 'tg-freelance-rabota', kind: 'telegram', title: 'Telegram — @freelance_rabota: Фриланс: проекты и заказы', description: 'Проектная работа, фриланс-заказы и разработка под ключ', config: { channel: 'freelance_rabota' } },
  { id: 'tg-zakazy-freelance', kind: 'telegram', title: 'Telegram — @zakazy_freelance: Заказы фриланс', description: 'Биржа фриланс-заказов и задач на разработку', config: { channel: 'zakazy_freelance' } },
  { id: 'tg-nocode-jobs', kind: 'telegram', title: 'Telegram — @nocode_jobs: No-Code вакансии и проекты', description: 'Вакансии и заказы по разработке без кода (Tilda, Webflow, Bubble)', config: { channel: 'nocode_jobs' } },
  { id: 'tg-webflow-ru', kind: 'telegram', title: 'Telegram — @webflow_ru: Webflow Russia', description: 'Заказы и вакансии сообщества Webflow и no-code веб-разработки', config: { channel: 'webflow_ru' } },
  { id: 'tg-digital-rabota', kind: 'telegram', title: 'Telegram — @digital_rabota: Digital & IT вакансии', description: 'Вакансии и проекты в диджитал-агентствах и IT-компаниях', config: { channel: 'digital_rabota' } },
  { id: 'tg-distantsiya', kind: 'telegram', title: 'Telegram — @distantsiya: Дистанция — удаленная работа', description: 'Удаленная работа, фриланс и проектные задачи', config: { channel: 'distantsiya' } },
  { id: 'tg-normrabota', kind: 'telegram', title: 'Telegram — @normrabota: Норм работа', description: 'Качественные удаленные вакансии и проектные контракты', config: { channel: 'normrabota' } },
  { id: 'tg-finder-vc', kind: 'telegram', title: 'Telegram — @finder_vc: Finder.vc — вакансии и проекты', description: 'Удаленная работа для разработчиков, дизайнеров и маркетологов', config: { channel: 'finder_vc' } },
  { id: 'tg-theyseeku', kind: 'telegram', title: 'Telegram — @theyseeku: They Seek You — креативные вакансии', description: 'Вакансии для креаторов, дизайнеров и продуктовых команд', config: { channel: 'theyseeku' } },
  { id: 'tg-workinhead', kind: 'telegram', title: 'Telegram — @workinhead: Work in Head', description: 'Вакансии и фриланс в IT и digital', config: { channel: 'workinhead' } },
  { id: 'tg-seojobs', kind: 'telegram', title: 'Telegram — @seojobs: SEO & Маркетинг', description: 'Вакансии и заказы по SEO-оптимизации, сайтам и аналитике', config: { channel: 'seojobs' } },
  { id: 'tg-marketer-jobs', kind: 'telegram', title: 'Telegram — @marketer_jobs: Вакансии для маркетологов', description: 'Проекты и вакансии в интернет-маркетинге и лидогенерации', config: { channel: 'marketer_jobs' } },
  { id: 'tg-it-jobs-freelance', kind: 'telegram', title: 'Telegram — @it_jobs_freelance: IT & Freelance вакансии', description: 'Фриланс-заказы и проектная разработка', config: { channel: 'it_jobs_freelance' } },
  {
    id: 'tg-rabotadesign',
    kind: 'telegram',
    title: 'Telegram — @rabotadesign: Работа для дизайнеров',
    description: 'Публичный TG-канал с вакансиями и заказами для дизайнеров',
    config: {
      channel: 'rabotadesign',
    },
  },
  {
    id: 'tg-designwork-vacansii',
    kind: 'telegram',
    title: 'Telegram — @designwork_vacansii: Design Work',
    description: 'Публичный TG-канал с вакансиями в веб- и графическом дизайне',
    config: {
      channel: 'designwork_vacansii',
    },
  },
  {
    id: 'tg-vsedizaineri',
    kind: 'telegram',
    title: 'Telegram — @vsedizaineri: Всё дизайнеры',
    description: 'Публичный TG-канал с вакансиями и заказами для дизайнеров',
    config: {
      channel: 'vsedizaineri',
    },
  },
  {
    id: 'tg-vakansii-ai',
    kind: 'telegram',
    title: 'Telegram — @vakansii_ai: Вакансии AI',
    description: 'Публичный TG-канал с вакансиями и заказами в сфере ИИ',
    config: {
      channel: 'vakansii_ai',
    },
  },
  {
    id: 'tg-vakansii-dizaynerov',
    kind: 'telegram',
    title: 'Telegram — @vakansii_dizaynerov: Вакансии дизайнеров',
    description: 'Публичный TG-канал с вакансиями для дизайнеров',
    config: {
      channel: 'vakansii_dizaynerov',
    },
  },
  {
    id: 'tg-sova-freelance',
    kind: 'telegram',
    title: 'Telegram — @sova_freelance: Sova Freelance',
    description: 'Публичный TG-канал с фриланс-заказами',
    config: {
      channel: 'sova_freelance',
    },
  },
  {
    id: 'tg-board-axolotl',
    kind: 'telegram',
    title: 'Telegram — @board_axolotl: Board Axolotl',
    description: 'Публичный TG-канал с доской заказов и вакансий',
    config: {
      channel: 'board_axolotl',
    },
  },
  {
    id: 'tg-frilancekomfort',
    kind: 'telegram',
    title: 'Telegram — @frilancekomfort: Фриланс с комфортом',
    description: 'Публичный TG-канал с фриланс-заказами и вакансиями',
    config: {
      channel: 'frilancekomfort',
    },
  },
  {
    id: 'tg-iremoter',
    kind: 'telegram',
    title: 'Telegram — @IRemoter: IRemoter',
    description: 'Публичный TG-канал с удалёнными вакансиями',
    config: {
      channel: 'IRemoter',
    },
  },
  {
    id: 'tg-remoteit',
    kind: 'telegram',
    title: 'Telegram — @Remoteit: Remote IT',
    description: 'Публичный TG-канал с удалёнными IT-вакансиями и заказами',
    config: {
      channel: 'Remoteit',
    },
  },
  {
    id: 'tg-zrabota',
    kind: 'telegram',
    title: 'Telegram — @zrabota: Z Работа',
    description: 'Публичный TG-канал с вакансиями и заказами',
    config: {
      channel: 'zrabota',
    },
  },
  {
    id: 'tg-worksbcem',
    kind: 'telegram',
    title: 'Telegram — @WorksBCEM: WorksBCEM',
    description: 'Публичный TG-канал с вакансиями и заказами',
    config: {
      channel: 'WorksBCEM',
    },
  },
  {
    id: 'tg-jun-hi-vacancies',
    kind: 'telegram',
    title: 'Telegram — @jun_hi_vacancies: Junior High',
    description: 'Публичный TG-канал с вакансиями для джунов',
    config: {
      channel: 'jun_hi_vacancies',
    },
  },
];

/** An ATS preset with the boards found since: a slug listed twice is read once. */
function withBoards(preset: SourcePreset): SourcePreset {
  const provider = preset.config.provider as keyof typeof ATS_COMPANIES | undefined;
  const extra = preset.kind === 'ats' && provider ? ATS_COMPANIES[provider] : undefined;
  if (!extra?.length) return preset;
  const companies = [...(preset.config.companies as string[]), ...extra];
  const unique = [...new Map(companies.reverse().map((entry) => [entry.split('=')[0]!.toLowerCase(), entry])).values()].reverse();
  return { ...preset, config: { ...preset.config, companies: unique, perPoll: 15 } };
}

export const SOURCE_PRESETS: SourcePreset[] = BASE_PRESETS.map(withBoards);
