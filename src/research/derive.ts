/**
 * One research record per lead: role, grade, language, region, employer and pay in
 * roubles per month (vacancies) or per project (orders). Everything is derived when the
 * report is built, so a better rule applies to the whole history at once; published
 * monthly reports are frozen snapshots and do not move.
 */
import { isOutletName } from '../core/company.ts';
import { extractCity } from '../core/extract.ts';
import { RUB_PER } from '../core/fx.ts';
import { isGigBoardUrl, isJobBoardUrl } from '../core/prepare.ts';
import { qualityFlagsOf, offersNoPay } from '../core/quality.ts';
import { normalizeMoneyText } from '../core/salary.ts';
import { extractTechSkills, normalizeWhitespace } from '../core/text.ts';
import type { Lead, LeadType } from '../core/types.ts';
import type { PageFacts, PageSalary } from './facts.ts';
import type { ModelFacts, StoredModelFacts } from './model.ts';
import { ratesOf } from './fx.ts';

export { RUB_PER };

export type Market = 'ru' | 'intl';
export type Grade = 'intern' | 'junior' | 'middle' | 'senior' | 'lead';

export const GRADE_LABELS: Record<Grade, string> = {
  intern: 'Стажёр',
  junior: 'Junior',
  middle: 'Middle',
  senior: 'Senior',
  lead: 'Lead',
};
export const GRADE_ORDER: Grade[] = ['intern', 'junior', 'middle', 'senior', 'lead'];

export interface Pay {
  min?: number;
  max?: number;
  currency: string;
  period: 'month' | 'year' | 'hour' | 'project';
  /** Where the pay came from: the board's page markup, the text, or the stored budget. */
  origin: 'page' | 'text' | 'budget' | 'model';
}

export interface ResearchRecord {
  id: string;
  date: string;
  type: LeadType;
  platform: string;
  role: string;
  grade?: Grade;
  language?: string;
  region: 'Москва' | 'Санкт-Петербург' | 'Другие города' | 'Не указан';
  city?: string;
  remote: boolean;
  company?: string;
  skills: string[];
  ai: boolean;
  market?: Market;
  /** Roubles: per month for vacancies, per project for orders, per hour when the post says so. */
  payMin?: number;
  payMax?: number;
  /** Single figure per post: the middle of a range, else the one bound given. */
  pay?: number;
  payPeriod?: 'month' | 'hour' | 'project';
  payOrigin?: Pay['origin'];
  currency?: string;
  /** The model is sure this is an ad, a resume or chatter: left out of every figure. */
  excluded?: boolean;
  /** Russian-language posts make the main report; the rest are the international section. */
  scope: 'ru' | 'intl';
  /** Which feeds saw the post: the index counts its fixed panel. */
  sourceId?: string;
  seenBy?: string[];
  /** The board's running number, which tells a new vacancy from an old one raised in search. */
  number?: { board: string; id: number };
}

// ---------- Roles ----------

export interface RoleDef {
  slug: string;
  label: string;
  /** Plural form for headlines: «Python-разработчики». */
  plural: string;
  pattern: RegExp;
  types: LeadType[];
}

const W = String.raw`(?<![\p{L}\d])`; // start of a word
const E = String.raw`(?![\p{L}])`; // end of a word
const rx = (body: string): RegExp => new RegExp(body, 'iu');

/**
 * Someone who builds AI, as opposed to a marketer or a writer who uses it: «Маркетолог со
 * знанием нейросетей» is a marketer. A vacancy gets the AI role at once only for these
 * words; a bare mention counts after every profession has had its turn.
 */
const AI_ENGINEER = rx(`вайб|vibe|${W}llm${E}|prompt[- ]?engineer|промпт[- ]?инженер|genai|${W}ai[- ]?(?:engineer|инженер|разработчик|developer|агент|agent)|(?:инженер|разработчик|developer|engineer)\\p{L}*\\s+(?:по\\s+)?(?:ии|ai|нейросет)|n8n|${W}rag${E}|mlops`);

/** A bare «Engineer» means software only after every profession has had its turn: «Sales Engineer» sells. */
const ANY_ENGINEER = rx(`developer|engineer`);
const NOT_SOFTWARE = rx(`process|civil|mechanical|electrical|hardware|manufactur|chemical|field|curriculum|relations|facilit|environment`);

/**
 * Physical construction, HVAC, civil engineering, furniture, and interior design work where
 * words like «разработка» («разработка раздела ОВ», «разработка мебели») or «инженер-проектировщик»
 * mean blueprints and physical goods rather than software.
 */
export const NON_IT_PHYSICAL_WORK = rx(
  `проектировщик|инженер[- ]?проектировщик|инженер\\s*пто|раздел\\p{L}*\\s+(?:ов|вк|кж|км|эом|ар|ппр|гп|тх|сс|овик|аов)(?![\\p{L}])|отоплени|вентиляц|водоснабжен|канализац|газоснабжен|электроснабжен|сметчик|сметн\\p{L}*\\s+документац|мебел[ьи]|коттедж|планировочн\\p{L}*\\s+решен|дизайн[- ]?проект\\s+(?:интерьер|квартир|дом|коттедж)|(?:главн\\p{L}*\\s+)?архитектор[- ]?(?:проектировщик|градостроител|реставратор|дизайнер|интерьер|ландшафт)|(?:ландшафтн\\p{L}*|интерьерн\\p{L}*|строительн\\p{L}*)\\s+архитектор|(?:landscape|interior|naval|civil|building|construction)\\s+architect|ландшафтн\\p{L}*|градостроит|геодез|кадастр|сантехник|сварщик|токарь|фрезеровщик|чертеж\\p{L}*\\s+(?:км|кж|мебел|детал)|конструктор\\s+мебели|швея|закройщик|флорист|мозаичист|копицентр|судебн\\p{L}*\\s+пристав|транспортн\\p{L}*\\s+безопасн`
);
const EXPLICIT_SOFTWARE_IN_TITLE = rx(`\\b(?:1[сc]|python|java|javascript|typescript|react|vue|angular|node\\.?js|php|golang|rust|kotlin|swift|flutter|django|fastapi|laravel|wordpress|tilda|тильд|битрикс|bitrix|sql|postgres|docker|kubernetes|devops|qa|тестировщик|сайт|лендинг|интернет-магазин|telegram[- ]?бот|чат[- ]?бот|парсер|парсинг|фронтенд|бэкенд|frontend|backend|fullstack|ios|android)\\b`);

export function isPhysicalNonItWork(title: string, text = ''): boolean {
  if (EXPLICIT_SOFTWARE_IN_TITLE.test(title)) return false;
  if (NON_IT_PHYSICAL_WORK.test(title)) return true;
  if (text && NON_IT_PHYSICAL_WORK.test(text) && !EXPLICIT_SOFTWARE_IN_TITLE.test(text)) return true;
  return false;
}

/** Ordered: the first match wins, so narrow roles go before broad ones. */
export const ROLES: RoleDef[] = [
  { slug: 'ai', label: 'AI-инженер и вайб-кодинг', plural: 'AI-инженеры', types: ['job', 'gig'],
    pattern: rx(`вайб|vibe|${W}llm${E}|prompt|промпт|genai|${W}ai[- ]?(?:engineer|инженер|разработчик|developer|агент|agent)|${W}ии${E}|нейросет|n8n|${W}rag${E}`) },
  { slug: '1c', label: 'Программист 1С', plural: 'программисты 1С', types: ['job', 'gig'],
    pattern: rx(`${W}1\\s?[сc]${E}`) },
  { slug: 'security', label: 'Информационная безопасность', plural: 'специалисты по ИБ', types: ['job'],
    pattern: rx(`информационн\\p{L}*\\s+безопасн|кибербезопасн|компьютерн\\p{L}*\\s+безопасн|безопасн\\p{L}*\\s+(?:информац|приложен|данн|сет|код|ит|it|разработк)|защит\\p{L}*\\s+информац|(?<!physical\\s)(?<!building\\s)(?<!campus\\s)(?<!store\\s)(?<!mall\\s)security|pentest|пентест|appsec|devsecops|${W}soc${E}|${W}иб${E}|siem|антифрод|antifraud`) },
  { slug: 'qa', label: 'Тестировщик (QA)', plural: 'тестировщики', types: ['job', 'gig'],
    pattern: rx(`тестиров|${W}qa${E}|sdet|автотест|test engineer|quality assurance`) },
  { slug: 'devops', label: 'DevOps и SRE', plural: 'DevOps-инженеры', types: ['job'],
    pattern: rx(`devops|${W}sre${E}|site reliability|platform engineer|kubernetes|инфраструктур`) },
  { slug: 'architect', label: 'Архитектор ПО', plural: 'архитекторы ПО', types: ['job'],
    pattern: rx(`(?<!ландшафтн\\p{L}*\\s)(?<!интерьерн\\p{L}*\\s)(?<!строительн\\p{L}*\\s)(?<!главн\\p{L}*\\s+архитектор\\s+проект\\p{L}*\\s)(?:архитектор(?!\\s*[-–—]?\\s*(?:проектировщик|градостроител|реставратор|дизайнер|интерьер|ландшафт|здани|сооружени|кж|км|ар|генплан))|(?<!landscape\\s)(?<!interior\\s)(?<!naval\\s)(?<!civil\\s)(?<!building\\s)(?<!construction\\s)architect(?!\\s+of\\s+buildings))`) },
  { slug: 'sysadmin', label: 'Системный администратор', plural: 'системные администраторы', types: ['job'],
    pattern: rx(`сисадмин|системн\\p{L}* инженер|инженер linux|${W}linux${E}|системн\\p{L}* администратор|администратор (?:linux|серверов|систем|сети|баз)|system administrator|сетев\\p{L}* инженер|network engineer|${W}dba${E}|виртуализац|сопровожден\\p{L}* (?:платформ|систем|инфраструктур)`) },
  { slug: 'data-engineer', label: 'Data-инженер', plural: 'data-инженеры', types: ['job'],
    pattern: rx(`data engineer|инженер данных|${W}dwh${E}|${W}etl${E}|big data|hadoop|airflow`) },
  { slug: 'analyst-system', label: 'Системный аналитик', plural: 'системные аналитики', types: ['job'],
    pattern: rx(`системн\\p{L}* аналитик|system analyst|systems analyst`) },
  { slug: 'analyst-business', label: 'Бизнес-аналитик', plural: 'бизнес-аналитики', types: ['job'],
    pattern: rx(`бизнес[- ]аналитик|business analyst`) },
  { slug: 'analyst-data', label: 'Аналитик данных и продуктовый аналитик', plural: 'аналитики данных', types: ['job', 'gig'],
    pattern: rx(`аналитик данных|data analyst|${W}bi${E}|продуктов\\p{L}* аналитик|product analyst|веб-аналитик|аналитик`) },
  { slug: 'ml', label: 'Data Science и ML', plural: 'специалисты по Data Science и ML', types: ['job'],
    pattern: rx(`data scien|${W}ml${E}|machine learning|машинн\\p{L}* обучен|computer vision|${W}nlp${E}|${W}cv${E} engineer|deep learning`) },
  { slug: 'product', label: 'Продакт-менеджер', plural: 'продакт-менеджеры', types: ['job'],
    pattern: rx(`product manager|product owner|product lead|лидер продукта|менеджер продукта|продакт|продуктов\\p{L}* менеджер|${W}cpo${E}|${W}head of product`) },
  { slug: 'project', label: 'Проджект-менеджер', plural: 'проджект-менеджеры', types: ['job'],
    pattern: rx(`project manager|проджект|руководител\\p{L}* проект|менеджер проект|scrum|delivery manager|${W}pm${E}`) },
  { slug: 'design', label: 'Дизайнер', plural: 'дизайнеры', types: ['job', 'gig'],
    pattern: rx(`дизайн|designer|${W}ui${E}|${W}ux${E}|figma|фигм|логотип|баннер|иллюстрац`) },
  { slug: 'gamedev', label: 'Разработчик игр', plural: 'разработчики игр', types: ['job', 'gig'],
    pattern: rx(`${W}unity${E}|${W}unreal${E}|gamedev|геймдев|game developer|game designer|${W}игров\\p{L}*\\s+(?:разработ|движк|проект|студ|индустри|дизайн)|(?:разработ|создан)\\p{L}*\\s+игр\\p{L}*`) },
  { slug: 'mobile', label: 'Мобильный разработчик', plural: 'мобильные разработчики', types: ['job', 'gig'],
    pattern: rx(`${W}ios${E}|android|flutter|react native|мобильн\\p{L}*\\s+(?:разработ\\p{L}*|приложен\\p{L}*|игр\\p{L}*|платформ\\p{L}*)|разработ\\p{L}*\\s+мобильн\\p{L}*|swift|kotlin multiplatform`) },
  { slug: 'fullstack', label: 'Fullstack-разработчик', plural: 'fullstack-разработчики', types: ['job'],
    pattern: rx(`full[- ]?stack|фулстек|фуллстек`) },
  { slug: 'frontend', label: 'Frontend-разработчик', plural: 'frontend-разработчики', types: ['job'],
    pattern: rx(`front[- ]?end|фронтенд|фронт-енд|верстальщик|${W}react(?:\\.js|js)?${E}|(?<!pearson\\s)${W}vue(?:\\.js|js)?${E}|angular|next\\.?js|nuxt|svelte|javascript-разработчик|js-разработчик|разработчик\\s+(?:интерфейсов|ui)|разработка\\s+интерфейсов|ui[- ]?(?:developer|engineer|разработчик)`) },
  { slug: 'embedded', label: 'Embedded-разработчик', plural: 'embedded-разработчики', types: ['job'],
    pattern: rx(`embedded|встраиваем|микроконтрол|${W}плис${E}|fpga|${W}stm32`) },
  { slug: 'backend', label: 'Backend-разработчик', plural: 'backend-разработчики', types: ['job'],
    pattern: rx(`back[- ]?end|бэкенд|бекенд|разработчик|программист|software (?:developer|engineer)|инженер-программист|${W}(?:(?:go[- ]?(?:разработчик|developer|engineer|backend|бэкенд|dev|программист|lead|тимлид)|(?:lead|тимлид|senior|middle|junior|разработчик|программист|developer|engineer|backend|бэкенд)[- ]+go)|golang|java|python|php|c#|\\.net|c\\+\\+|rust|scala|ruby|kotlin)${E}`) },
  { slug: 'education', label: 'Преподавание и менторство', plural: 'преподаватели', types: ['job'],
    pattern: rx(`преподавател|учител|ментор|наставник|автор (?:курс|дисциплин)|методист|tutor|teacher`) },
  { slug: 'support', label: 'Техподдержка', plural: 'специалисты техподдержки', types: ['job'],
    pattern: rx(`поддержк|support|helpdesk|service desk|оператор\\p{L}*\\s+(?:поддержк|техподдержк|колл[- ]?центр|call[- ]?center|контакт[- ]?центр|горяч\\p{L}*\\s+лини|входящ\\p{L}*\\s+лини|исходящ\\p{L}*\\s+лини|чат)|customer success|customer care|customer reliability|kundenbetreuer`) },
  { slug: 'marketing', label: 'Маркетинг и реклама', plural: 'маркетологи', types: ['job', 'gig'],
    pattern: rx(`маркетолог|бренд[- ]?менеджер|brand[- ]?manager|marketing|marketer|маркетинг|${W}smm|${W}seo${E}|${W}aso${E}|таргет|директолог|яндекс[. ]директ|реклам|продвижен|авито|инфлюенс|influenc|affiliate|communications manager|${W}pr[- ]менеджер`) },
  { slug: 'content', label: 'Тексты и контент', plural: 'авторы и контент-менеджеры', types: ['job', 'gig'],
    pattern: rx(`копирайт|рерайт|текст|стать|контент|редактор|писател|copywriter|writer|editor`) },
  { slug: 'sales', label: 'Продажи', plural: 'менеджеры по продажам', types: ['job'],
    pattern: rx(`продаж|продавец|продавц|торгов\\p{L}*\\s+представител|sales|account manager|account executive|account development|менеджер по работе с клиентами|развити\\p{L}* бизнеса|business development|${W}kam${E}|${W}sdr${E}|${W}bdr${E}|solutions? consult|partnerships?${E}|пресейл|presale|аккаунт`) },
  { slug: 'hr', label: 'HR и рекрутинг', plural: 'HR-специалисты', types: ['job'],
    pattern: rx(`${W}hr${E}|${W}hrbp${E}|рекрутер|рекрутмент|${W}(?:recruiter|recruitment|recruiting|sourcer)${E}|сорсер|${W}talent\\s+(?:acquisition|partner|manager|lead|specialist)|people (?:partner|relations|business)|employer brand|organization development|training & development|подбор\\p{L}*(?:\\s+и\\s+\\p{L}+)?\\s+персонала|специалист\\s+по\\s+персоналу|менеджер\\s+по\\s+персоналу|кадр`) },
  { slug: 'finance', label: 'Бухгалтерия и финансы', plural: 'бухгалтеры и финансисты', types: ['job', 'gig'],
    pattern: rx(`бухгалтер|главбух|финанс|экономист|первичк|зарплат|банк-клиент|налог|аудит|казначей|сверк|finance|accountant|financial|tax|cfa|accrual|ledger|bookkeeper|инвестиц|биллинг|billing`) },
  { slug: 'legal', label: 'Юриспруденция и право', plural: 'юристы', types: ['job', 'gig'],
    pattern: rx(`юрист|юрисконсульт|адвокат|договорн\\p{L}*\\s+работ|претензионн|комплаенс|compliance|legal|counsel|lawyer|судебн\\p{L}*\\s+(?:практик|защит|дел)|нотариус|правовед`) },
  { slug: 'logistics', label: 'Логистика, склад и закупки', plural: 'специалисты по логистике и закупкам', types: ['job', 'gig'],
    pattern: rx(`логист|логистик|вэд|таможенн|закупк|снабжен|склад|кладовщик|товаровед|диспетчер|перевозк|фрахт|грузоперевозк|supply chain|procurement|logistics|warehouse|грузоперевоз|пвз|пункт\\p{L}*\\s+выдач`) },
  { slug: 'admin', label: 'Административный персонал', plural: 'ассистенты и администраторы', types: ['job', 'gig'],
    pattern: rx(`ассистент|помощник|секретар|делопроизвод|офис[- ]?менеджер|office manager|personal assistant|executive assistant|бизнес[- ]?ассистент|оператор\\p{L}*\\s+(?:пк|баз\\p{L}*|ввода|1с)|ввод данных|data entry|администратор\\p{L}*\\s+(?:офис|магазин|клиник|салон|гостиниц|отел)`) },
  { slug: 'engineering', label: 'Инженерия и производство', plural: 'инженеры и технологи', types: ['job', 'gig'],
    pattern: rx(`инженер[- ]?проектировщик|инженер\\s*пто|инженер[- ]?технолог|инженер[- ]?конструктор|технолог|сметчик|сметн|наладчик|чпу|токар|фрезер|сварщик|cad|autocad|компас[- ]?3d|solidworks|revit|bim|производств|механик|энергетик|электрик|электромонтаж|tooling technician|maintenance technician`) },
  // Orders only: the kinds of work that rarely come as vacancies.
  { slug: 'web', label: 'Сайты', plural: 'веб-разработчики', types: ['gig'],
    pattern: rx(`сайт|лендинг|landing|wordpress|tilda|тильд|битрикс|bitrix|верстк|интернет-магазин|${W}cms${E}|opencart|woocommerce`) },
  { slug: 'bots', label: 'Боты', plural: 'разработчики ботов', types: ['gig'],
    pattern: rx(`${W}бот|${W}bot${E}|чат-бот|telegram-бот`) },
  { slug: 'parsing', label: 'Парсинг и автоматизация', plural: 'разработчики парсеров', types: ['gig'],
    pattern: rx(`парс|scrap|автоматизац|скрипт|интеграц|${W}api${E}`) },
  { slug: 'marketplaces', label: 'Маркетплейсы', plural: 'специалисты по маркетплейсам', types: ['gig'],
    pattern: rx(`маркетплейс|wildberries|${W}wb${E}|ozon|озон|карточ\\p{L}* товар|инфографик`) },
  { slug: 'video', label: 'Видео и анимация', plural: 'видеомонтажёры', types: ['gig'],
    pattern: rx(`видео|монтаж|reels|shorts|анимац|motion|моушн|youtube|ролик`) },
  { slug: 'translation', label: 'Переводы', plural: 'переводчики', types: ['gig'],
    pattern: rx(`перевод|translat|переводчик`) },
  { slug: 'dev-other', label: 'Другая разработка', plural: 'разработчики', types: ['gig'],
    pattern: rx(`разработ|программ|доработ|python|php|javascript|${W}js${E}|developer|код${E}`) },
];

export const OTHER_ROLE = { slug: 'other', label: 'Другое', plural: 'другие специалисты' };

export const ROLE_LABELS_EN: Record<string, string> = {
  ai: 'AI Engineer & Vibe Coding',
  '1c': '1C Developer',
  security: 'Information Security',
  qa: 'QA Engineer',
  devops: 'DevOps & SRE',
  architect: 'Software Architect',
  sysadmin: 'System Administrator',
  'data-engineer': 'Data Engineer',
  'analyst-system': 'Systems Analyst',
  'analyst-business': 'Business Analyst',
  'analyst-data': 'Data & Product Analyst',
  ml: 'Data Science & ML',
  product: 'Product Manager',
  project: 'Project Manager',
  design: 'Designer',
  gamedev: 'Game Developer',
  mobile: 'Mobile Developer',
  fullstack: 'Fullstack Developer',
  frontend: 'Frontend Developer',
  embedded: 'Embedded Developer',
  backend: 'Backend Developer',
  education: 'Teaching & Mentoring',
  support: 'Tech Support',
  marketing: 'Marketing & Advertising',
  content: 'Content & Copywriting',
  sales: 'Sales & BizDev',
  hr: 'HR & Recruiting',
  finance: 'Finance & Accounting',
  legal: 'Legal & Compliance',
  logistics: 'Logistics & Procurement',
  admin: 'Office & Administration',
  engineering: 'Engineering & Manufacturing',
  web: 'Websites & CMS',
  bots: 'Bots & Chatbots',
  parsing: 'Scraping & Automation',
  marketplaces: 'E-commerce & Marketplaces',
  video: 'Video & Animation',
  translation: 'Translation & Localization',
  'dev-other': 'Other Development',
  other: 'Other',
};

/**
 * Roles whose order of checks needs care in orders: a «бот на нейросетях» is a bot and a
 * «сайт на Битриксе» a site, so for orders the AI role only wins when the title says so.
 */
const GIG_ORDER = [
  '1c', 'marketplaces', 'bots', 'parsing', 'qa', 'mobile', 'gamedev', 'design', 'web', 'video',
  'content', 'translation', 'marketing', 'analyst-data', 'ai', 'finance', 'legal', 'logistics', 'admin', 'engineering', 'dev-other',
];

export function roleDef(slug: string): RoleDef | undefined {
  return ROLES.find((role) => role.slug === slug);
}

export function roleLabel(slug: string, lang: 'ru' | 'en' = 'ru'): string {
  if (lang === 'en') {
    return ROLE_LABELS_EN[slug] ?? roleDef(slug)?.label ?? 'Other';
  }
  return roleDef(slug)?.label ?? OTHER_ROLE.label;
}

const NON_IT_1C_USER_TITLE = /(?:менеджер\s+по\s+продаж|продавец|торгов\p{L}*\s+представител|бухгалтер|кассир|кладовщик|товаровед|оператор\s+(?:1\s*[-–—]?\s*[сc]|пк|склад|баз)|секретарь|делопроизводител)/iu;

export function classifyRole(type: LeadType, title: string, extra = '', skills?: string[]): string {
  if (isPhysicalNonItWork(title, extra)) {
    if (roleDef('engineering')!.pattern.test(title)) return 'engineering';
    return OTHER_ROLE.slug;
  }
  if (type === 'gig') {
    // The title decides; the text helps when the title is «Нужна помощь».
    for (const slug of GIG_ORDER) if (roleDef(slug)!.pattern.test(title)) return slug;
    for (const slug of GIG_ORDER) if (slug !== 'ai' && roleDef(slug)!.pattern.test(extra)) return slug;
    return OTHER_ROLE.slug;
  }
  const skip1c = NON_IT_1C_USER_TITLE.test(title);
  // A vacancy is named by its title; the board's specialization helps when the title is vague.
  const jobRole = (source: string, isExtra = false): string | undefined =>
    ROLES.find(
      (role) =>
        role.types.includes('job') &&
        !(role.slug === '1c' && (skip1c || isExtra)) &&
        (role.slug === 'ai' ? AI_ENGINEER : role.pattern).test(source),
    )?.slug;
  const ai = roleDef('ai')!.pattern;
  const titleRole = jobRole(title, false) ?? (ai.test(title) ? 'ai' : undefined);
  if (titleRole && titleRole !== 'backend') return titleRole;

  // When title specifically names backend or a backend language (e.g. "Python Backend Developer", "Senior Разработчик C++"), keep backend
  const isExplicitBackend = rx(
    `${W}(?:back[- ]?end|бэкенд|бекенд|golang|python|java(?!script)|php|rust|scala|ruby)${E}|${W}go(?=$|[\\s/,)|»"]|-(?:разработчик|developer|engineer|инженер|программист))|${W}(?:c\\+\\+|c#)(?![\\p{L}\\d])|(?<![\\p{L}\\d])\\.net(?![\\p{L}\\d])`,
  ).test(title);
  if (isExplicitBackend) return 'backend';

  // If title was a generic developer title or matched default backend, check skills and extra text for specific specialization
  const isGenericSoftware = titleRole === 'backend' || (ANY_ENGINEER.test(title) && !NOT_SOFTWARE.test(title));
  if (isGenericSoftware) {
    if (skills && skills.length > 0) {
      const hasFrontendSkill = skills.some((s) => rx(`\\b(?:react|vue|angular|next\\.?js|nuxt|svelte|tailwind|css|html|frontend|фронтенд)\\b`).test(s));
      const hasBackendSkill = skills.some((s) => rx(`\\b(?:python|golang|java(?!script)|c#|\\.net|php|c\\+\\+|rust|scala|ruby|kotlin|1[сc]|backend|бэкенд)\\b`).test(s));
      if (hasFrontendSkill && !hasBackendSkill) return 'frontend';
      if (hasFrontendSkill && hasBackendSkill) return 'fullstack';
      if (skills.some((s) => rx(`\\b(?:ios|android|flutter|swift|react native)\\b`).test(s))) return 'mobile';
      if (skills.some((s) => rx(`\\b(?:qa|тестиров|sdet)\\b`).test(s))) return 'qa';
      if (skills.some((s) => rx(`\\b(?:devops|sre|kubernetes)\\b`).test(s))) return 'devops';
    }
    if (extra) {
      const extraRole = jobRole(extra, true);
      if (extraRole && ['frontend', 'fullstack', 'mobile', 'qa', 'devops', 'security', 'data-engineer', 'ml', 'ai', 'architect', 'sysadmin', 'gamedev', 'embedded'].includes(extraRole)) {
        return extraRole;
      }
    }
    return 'backend';
  }

  const engineer = ANY_ENGINEER.test(title) && !NOT_SOFTWARE.test(title) ? 'backend' : undefined;
  return titleRole ?? engineer ?? (extra ? jobRole(extra, true) : undefined) ?? OTHER_ROLE.slug;
}

// ---------- Languages ----------

const LANGUAGES: Array<[string, RegExp]> = [
  ['Java', rx(`${W}java${E}(?!\\s*script)`)],
  ['Python', rx(`python|питон|django|fastapi`)],
  ['Go', rx(`golang|${W}go[- ]?(?:разработчик|developer|engineer|backend|бэкенд)|${W}go${E}`)],
  ['PHP', rx(`${W}php|laravel|symfony|yii`)],
  ['C#/.NET', rx(`c#|\\.net|${W}dotnet|asp\\.net`)],
  ['Node.js', rx(`node\\.?js|nest\\.?js|${W}node${E}`)],
  ['C++', rx(`c\\+\\+`)],
  ['Kotlin', rx(`kotlin`)],
  ['Ruby', rx(`${W}ruby|rails`)],
  ['Rust', rx(`${W}rust${E}`)],
  ['Scala', rx(`${W}scala${E}`)],
  ['TypeScript', rx(`typescript|${W}ts${E}`)],
  ['JavaScript', rx(`javascript|${W}js${E}`)],
  ['Swift', rx(`${W}swift${E}`)],
  ['1С', rx(`1[cс]:?\\s*предприят|(?:программист|разработчик)\\s+1[cс]`)],
];

/** Main language of a developer vacancy: from the title first, then the listed skills. */
export function detectLanguage(title: string, skills: string[]): string | undefined {
  for (const [name, pattern] of LANGUAGES) if (pattern.test(title)) return name;
  const listed = skills.join(', ');
  for (const [name, pattern] of LANGUAGES) if (pattern.test(listed)) return name;
  return undefined;
}

// ---------- Grade ----------

const EXPLICIT_GRADE_PATTERNS: Array<[Grade, RegExp]> = [
  ['lead', rx(`${W}(?:team ?lead|tech ?lead|lead|лид|тимлид|техлид|head|principal|architect|архитектор|cto)${E}`)],
  ['senior', rx(`${W}(?:senior|сеньор|синьор|sr\\.?)${E}`)],
  ['middle', rx(`${W}(?:middle|мидл|mid)${E}`)],
  ['junior', rx(`${W}(?:junior|джуниор|джун|jr\\.?)${E}`)],
  ['intern', rx(`${W}(?:intern|internship|стаж[её]р\\p{L}*|стажировк\\p{L}*|trainee|практикант\\p{L}*)${E}`)],
];

const GRADE_PATTERNS: Array<[Grade, RegExp]> = [
  ['lead', rx(`${W}(?:team ?lead|tech ?lead|lead|лид|тимлид|техлид|head|principal|architect|архитектор|руководител\\p{L}*|cto)${E}`)],
  ['senior', rx(`${W}(?:senior|сеньор|синьор|старш\\p{L}*|ведущ\\p{L}*|sr\\.?)${E}`)],
  ['middle', rx(`${W}(?:middle|мидл|mid)${E}`)],
  ['junior', rx(`${W}(?:junior|джуниор|джун|младш\\p{L}*|jr\\.?)${E}`)],
  ['intern', rx(`${W}(?:intern|internship|стаж[её]р\\p{L}*|стажировк\\p{L}*|trainee|практикант\\p{L}*)${E}`)],
];

const RETAIL_CLERK_GRADE_TITLE =
  /(?:продавец|кассир|кладовщик|работник\s+торгового|сборщик|комплектовщик|курьер|водител|охранник|уборщ|мойщ|пекар|повар|бариста|официант|горничн|грузчик|фасовщ|мерчандайзер|товаровед|директор\s+магазин|управляющ\p{L}*\s+магазин|заведующ\p{L}*\s+(?:магазин|склад|аптек|производств|отдел|хозяйств)|начальник\s+(?:склад|смен|цех|участк|котельн|гараж)|администратор\s+(?:магазин|торгового|зал|клуб|отел|гостиниц|салон|клиник|ресторан|кафе)|старш\p{L}*\s+(?:смен|кассир|продавец|кладовщик|администратор\s+магазин))/iu;

const TEXT_GRADE_LABEL =
  /(?:^|\n|[.;•])\s*(?:грейд|уровень(?:\s+позиции|\s+вакансии)?|квалификация|grade|level|seniority)\s*[:—–-]\s*([^\n.;,]{2,35})/iu;

/** Seniority from the title, the board's own grade, explicit grade label in text, or Хабр's #junior/#middle tags. */
export function detectGrade(title: string, text: string, boardGrade?: string, role?: string): Grade | undefined {
  const explicitOnly = RETAIL_CLERK_GRADE_TITLE.test(title) || (role !== undefined && (role === OTHER_ROLE.slug || role === 'sales' || role === 'support'));
  const patterns = explicitOnly ? EXPLICIT_GRADE_PATTERNS : GRADE_PATTERNS;
  // «Middle+/Senior» means senior: the highest grade named wins.
  for (const [grade, pattern] of patterns) if (pattern.test(title)) return grade;
  if (boardGrade) for (const [grade, pattern] of patterns) if (pattern.test(boardGrade)) return grade;
  const labeled = text.match(TEXT_GRADE_LABEL)?.[1];
  if (labeled) {
    for (const [grade, pattern] of EXPLICIT_GRADE_PATTERNS) if (pattern.test(labeled)) return grade;
  }
  const tag = text.match(/#(intern|junior|middle|senior|lead)\b/i)?.[1]?.toLowerCase();
  return tag ? (tag as Grade) : undefined;
}

// ---------- Employer ----------

export function detectCompany(lead: Pick<Lead, 'author' | 'text' | 'type' | 'sourceRef' | 'company'>, facts?: PageFacts): string | undefined {
  const fromText =
    lead.text.match(/Вакансия компании:\s*([^\n]{2,80})/u)?.[1] ??
    lead.text.match(/Компания «(.{2,80}?)» ищет/u)?.[1] ??
    lead.text.match(/Компания «([^»]{2,80})»/u)?.[1] ??
    lead.text.match(/Компания\s+([^\n«»]{2,60}?)\s+ищет\s+(?:хорошего\s+)?специалиста\s+на\s+вакансию/u)?.[1] ??
    lead.text.match(/^(?:Компания|Company):\s*([^\n]{2,80})/mu)?.[1];
  // Page markup and explicit text patterns first, then the structured employer field the
  // adapters already fill (lead.company), then the author of a vacancy. Without lead.company
  // an English board post that names its employer only in the structured field had no company.
  const named = [facts?.company, fromText, lead.company, lead.type === 'job' ? lead.author : undefined];
  const raw = named.map((name) => name?.replace(/\s+/g, ' ').trim()).find((name) => name && !isOutletName(name, lead.sourceRef?.channelTitle));
  if (!raw) return undefined;
  const cleaned = raw.replace(/,\s*розничная\s+сеть$/iu, '').trim();
  if (/^(?:unknown|n\/a|none|null|undefined|confidential|undisclosed|anonymous|не указан\p{L}*|частное лицо|-)$/iu.test(cleaned)) return undefined;
  if (/^Сбер(?:\.\s*(?:IT|ИТ|Tech|Тех|Бизнес|Финансы|Здоровье|Маркетинг|Данные|Кибербезопасность)|Тех|банк)?$/iu.test(cleaned)) return 'Сбер';
  if (/^(?:RWB|РВБ|Wildberries\s*(?:&\s*Russ|и\s*Русс)?)$/iu.test(cleaned)) return 'Wildberries';
  return cleaned;
}

// ---------- Pay ----------

const NUM = String.raw`(\d{1,3}(?:[   ,]\d{3})+|\d+(?:[.,]\d+)?)\s*(к|k|тыс\.?|тысяч)?`;
const UNIT = String.raw`(₽|руб\p{L}*\.?|р\.|rub|\$|usd|долл\p{L}*|€|eur|евро|₸|тенге|kzt|byn|грн|uah)`;

function toNumber(raw: string | undefined, thousands?: string): number | undefined {
  if (!raw) return undefined;
  // «184,800» is a thousands comma, «1,5 тыс» a decimal one.
  const value = Number.parseFloat(raw.replace(/[   ]/g, '').replace(/,(?=\d{3}(?!\d))/g, '').replace(',', '.'));
  if (!Number.isFinite(value) || value <= 0) return undefined;
  return Math.round(thousands ? value * 1000 : value);
}

function currencyOf(unit: string): string {
  const u = unit.toLowerCase();
  if (u === '$' || u.startsWith('usd') || u.startsWith('долл')) return 'USD';
  if (u === '€' || u.startsWith('eur') || u.startsWith('евро')) return 'EUR';
  if (u === '₸' || u.startsWith('тенге') || u === 'kzt') return 'KZT';
  if (u === 'byn') return 'BYN';
  if (u.startsWith('грн') || u === 'uah') return 'UAH';
  return 'RUB';
}

function periodNear(text: string, index: number, type: LeadType): Pay['period'] {
  const tail = text.slice(index, index + 60).toLowerCase();
  if (/(?:в|за|\/)\s*час|per hour|\/\s*h(?:r|our)?\b|hourly/.test(tail)) return 'hour';
  if (/(?:в|за|\/)\s*год|per year|annual|\/\s*y(?:ea)?r\b/.test(tail)) return 'year';
  if (/(?:в|за|\/)\s*мес|per month|ежемесячн/.test(tail)) return 'month';
  return type === 'job' ? 'month' : 'project';
}

/**
 * Pay written in the text, keeping what the bounds mean: «от 150 000 ₽» is a lower bound,
 * «до 200 000 ₽» an upper one. A number counts only next to a currency, so «3–5 лет
 * опыта» is never a salary.
 */
export function parsePayText(text: string, type: LeadType): Pay | undefined {
  // The shared reader of amounts: «€30.000», «150к», and no figures that are not pay.
  const source = normalizeWhitespace(normalizeMoneyText(text.replace(/[  ]/g, ' ')));
  const patterns: Array<[RegExp, (m: RegExpExecArray) => Pay | undefined]> = [
    // «от 180 000 до 240 000 ₽», «180–240 тыс. руб»
    [new RegExp(`(?:от\\s*)?${NUM}\\s*(?:-|–|—|до)\\s*${NUM}\\s*${UNIT}`, 'iu'), (m) => ({
      min: toNumber(m[1], m[2] ?? m[4]), max: toNumber(m[3], m[4]), currency: currencyOf(m[5]!), period: periodNear(source, m.index + m[0].length, type), origin: 'text',
    })],
    // «$3000 - $5000»
    [/([$€])\s*(\d{1,3}(?:,\d{3})+|\d[\d ]{0,9}\d|\d)\s*(k)?\s*(?:-|–|—)\s*[$€]?\s*(\d{1,3}(?:,\d{3})+|\d[\d ]{0,9}\d|\d)\s*(k)?/iu, (m) => ({
      min: toNumber(m[2], m[3] ?? m[5]), max: toNumber(m[4], m[5]), currency: currencyOf(m[1]!), period: periodNear(source, m.index + m[0].length, type), origin: 'text',
    })],
    // «от 290 000 ₽»
    [new RegExp(`от\\s*${NUM}\\s*${UNIT}`, 'iu'), (m) => ({
      min: toNumber(m[1], m[2]), currency: currencyOf(m[3]!), period: periodNear(source, m.index + m[0].length, type), origin: 'text',
    })],
    // «до 188 000 ₽»
    [new RegExp(`до\\s*${NUM}\\s*${UNIT}`, 'iu'), (m) => ({
      max: toNumber(m[1], m[2]), currency: currencyOf(m[3]!), period: periodNear(source, m.index + m[0].length, type), origin: 'text',
    })],
    // «150 000 ₽», «бюджет 5000 руб»
    [new RegExp(`${NUM}\\s*${UNIT}`, 'iu'), (m) => {
      const value = toNumber(m[1], m[2]);
      return { min: value, max: value, currency: currencyOf(m[3]!), period: periodNear(source, m.index + m[0].length, type), origin: 'text' };
    }],
    // «$5000»
    [/([$€])\s*(\d{1,3}(?:,\d{3})+|\d[\d ]{0,9}\d|\d)\s*(k)?/iu, (m) => {
      const value = toNumber(m[2], m[3]);
      return { min: value, max: value, currency: currencyOf(m[1]!), period: periodNear(source, m.index + m[0].length, type), origin: 'text' };
    }],
  ];
  for (const [pattern, build] of patterns) {
    const match = pattern.exec(source);
    if (!match) continue;
    const pay = build(match);
    if (pay && (pay.min !== undefined || pay.max !== undefined)) {
      if (pay.min !== undefined && pay.max !== undefined && pay.min > pay.max) [pay.min, pay.max] = [pay.max, pay.min];
      return pay;
    }
  }
  return undefined;
}

function payFromPage(salary: PageSalary | undefined): Pay | undefined {
  if (!salary || (salary.min === undefined && salary.max === undefined)) return undefined;
  return { ...salary, origin: 'page' };
}

/** Sane bounds in roubles; anything outside is a parsing slip, not a salary. */
const BOUNDS: Record<'month' | 'hour' | 'project', [number, number]> = {
  month: [12_000, 3_000_000],
  hour: [150, 30_000],
  project: [300, 20_000_000],
};

/**
 * Pay read out of free text goes no higher than this, a month or an order. The top of the
 * Russian market sits under it; above it stood a commission, a typed-in joke and a Tashkent
 * salary in sums. One such post could lead a whole direction in the sum of budgets.
 * Pay from a board's own markup keeps the wide bound.
 */
const TEXT_CEILING = 1_000_000;
/** On boards with a budget field a larger sum in the text is the client's ad spend or turnover. */
const TEXT_ORDER_CEILING = 150_000;
/** Boards with a budget field of their own: it beats any sum in the description. */
const BUDGET_BOARDS = /^https?:\/\/(?:www\.)?(?:kwork\.ru|fl\.ru|freelancehunt\.com|freelancer\.com)\//i;

interface NormalizedPay {
  min?: number;
  max?: number;
  point: number;
  period: 'month' | 'hour' | 'project';
}

export function normalizePay(pay: Pay, type: LeadType, rates: Record<string, number> = RUB_PER): NormalizedPay | undefined {
  const rate = rates[pay.currency.toUpperCase()];
  if (!rate) return undefined;
  let factor = rate;
  let period: NormalizedPay['period'];
  if (pay.period === 'hour') period = 'hour';
  // An order paid by the month is a retainer: it stays out of the project budgets.
  else if (type === 'gig' && pay.period === 'project') period = 'project';
  else {
    period = 'month';
    if (pay.period === 'year') factor = rate / 12;
  }
  const min = pay.min === undefined ? undefined : Math.round(pay.min * factor);
  const max = pay.max === undefined ? undefined : Math.round(pay.max * factor);
  // A vacancy «monthly» figure above the ceiling with no year marker is a yearly salary
  // from an international board (Jobicy, RemoteOK).
  if (period === 'month' && pay.period !== 'year' && pay.currency !== 'RUB' && (max ?? min ?? 0) > BOUNDS.month[1] / 2) {
    return normalizePay({ ...pay, period: 'year' }, type, rates);
  }
  if (pay.origin === 'text' && period === 'month' && max !== undefined && max > TEXT_CEILING && min !== undefined && min >= BOUNDS.month[0] && min <= TEXT_CEILING) {
    // «от 400 000 до 5 000 000»: the lower bound is the offer, the upper one a boast.
    return { min, max: undefined, point: min, period };
  }
  const point = min !== undefined && max !== undefined ? Math.round((min + max) / 2) : (min ?? max)!;
  const [low, high] = BOUNDS[period];
  if (point < low || point > (pay.origin === 'text' && period !== 'hour' ? TEXT_CEILING : high)) return undefined;
  return { min, max, point, period };
}

// ---------- Record ----------

const AI_MENTION = rx(`нейросет|${W}llm${E}|${W}gpt|chatgpt|openai|langchain|${W}rag${E}|генеративн|prompt|промпт|вайб|vibe|cursor|copilot|${W}ии${E}|${W}ai${E}|machine learning|машинн\\p{L}* обучен`);
const REMOTE = /удал[её]нн|удал[её]нк|можно\s+удал|дистанц|remote|anywhere/i;

const INTL_CITY_MAP: Array<[RegExp, string]> = [
  [/^(?:warsaw|warszawa)(?:,\s*poland)?$/iu, 'Warsaw'],
  [/^(?:krak[oó]w|cracow)(?:,\s*poland)?$/iu, 'Krakow'],
  [/^(?:wroc[lł]aw)(?:,\s*poland)?$/iu, 'Wroclaw'],
  [/^(?:gda[nń]sk)(?:,\s*poland)?$/iu, 'Gdansk'],
  [/^(?:pozna[nń])(?:,\s*poland)?$/iu, 'Poznan'],
  [/^london(?:,\s*(?:uk|united kingdom|england|gb))?$/iu, 'London'],
  [/^berlin(?:,\s*germany)?$/iu, 'Berlin'],
  [/^(?:munich|m[uü]nchen)(?:,\s*germany)?$/iu, 'Munich'],
  [/^amsterdam(?:,\s*(?:netherlands|nl))?$/iu, 'Amsterdam'],
  [/^(?:zurich|z[uü]rich)(?:,\s*switzerland)?$/iu, 'Zurich'],
  [/^(?:new york|new york city|nyc)(?:,\s*(?:ny|usa|us|united states))?$/iu, 'New York'],
  [/^(?:san francisco|sf)(?:,\s*(?:ca|usa|us|united states))?$/iu, 'San Francisco'],
  [/^limassol(?:,\s*cyprus)?$/iu, 'Limassol'],
];

const EN_RU_CITY_MAP: Array<[RegExp, string]> = [
  [/^(?:москв\p{L}*|зеленоград|moscow)$/iu, 'Москва'],
  [/^(?:санкт[- ]?петербург|петербург|спб|петроград|ленинград|saint[- ]?petersburg|st\.?\s*petersburg)$/iu, 'Санкт-Петербург'],
  [/^(?:новосибирск|novosibirsk)$/iu, 'Новосибирск'],
  [/^(?:екатеринбург|yekaterinburg|ekaterinburg)$/iu, 'Екатеринбург'],
  [/^(?:казан[ьи]|kazan)$/iu, 'Казань'],
  [/^(?:нижн\p{L}*\s+новгород|nizhn[iy]\s+novgorod)$/iu, 'Нижний Новгород'],
  [/^(?:краснодар|krasnodar)$/iu, 'Краснодар'],
  [/^(?:самар[аеу]|samara)$/iu, 'Самара'],
  [/^(?:ростов[- ]на[- ]дону|rostov[- ]on[- ]don)$/iu, 'Ростов-на-Дону'],
  [/^(?:воронеж|voronezh)$/iu, 'Воронеж'],
  [/^(?:перм[ьи]|perm)$/iu, 'Пермь'],
  [/^(?:уф[аеу]|ufa)$/iu, 'Уфа'],
  [/^(?:челябинск|chelyabinsk)$/iu, 'Челябинск'],
  [/^(?:омск|omsk)$/iu, 'Омск'],
  [/^(?:красноярск|krasnoyarsk)$/iu, 'Красноярск'],
  [/^(?:волгоград|volgograd)$/iu, 'Волгоград'],
  [/^(?:тюмен[ьи]|tyumen)$/iu, 'Тюмень'],
  [/^(?:владивосток|vladivostok)$/iu, 'Владивосток'],
  [/^(?:калининград|kaliningrad)$/iu, 'Калининград'],
  [/^(?:иннополис|innopolis)$/iu, 'Иннополис'],
];

function normalizeCityName(rawCity: string | undefined): string | undefined {
  if (!rawCity) return undefined;
  const trimmed = rawCity.trim();
  if (!trimmed || /^(?:онлайн|удал|не указан|россия|рф|remote|anywhere)/i.test(trimmed)) return undefined;
  for (const [rxCity, canonical] of EN_RU_CITY_MAP) {
    if (rxCity.test(trimmed)) return canonical;
  }
  for (const [rxCity, canonical] of INTL_CITY_MAP) {
    if (rxCity.test(trimmed)) return canonical;
  }
  if (/москв|зеленоград/i.test(trimmed)) return 'Москва';
  if (/петербург|спб|петроград/i.test(trimmed)) return 'Санкт-Петербург';
  const extracted = extractCity(`Город: ${trimmed}`);
  if (extracted && extracted !== 'Онлайн') {
    for (const [rxCity, canonical] of EN_RU_CITY_MAP) {
      if (rxCity.test(extracted)) return canonical;
    }
    return extracted;
  }
  return trimmed.length <= 30 ? trimmed : undefined;
}

function regionOf(city: string | undefined): ResearchRecord['region'] {
  if (!city || /^(?:онлайн|удал)/i.test(city)) return 'Не указан';
  if (/москв|moscow/i.test(city)) return 'Москва';
  if (/петербург|спб|petersburg/i.test(city)) return 'Санкт-Петербург';
  return 'Другие города';
}

function platformOf(url: string | undefined, fallback: string): string {
  if (!url) return fallback;
  try {
    const host = new URL(url).hostname.replace(/^www\./, '');
    // One board under several names: public channels and the national sites of Arbeitnow.
    if (host === 't.me') return 'telegram';
    return /^arbeitnow\.[a-z.]+$/.test(host) ? 'arbeitnow.com' : host;
  } catch {
    return fallback;
  }
}

export function factsOf(lead: Pick<Lead, 'metadata'>): PageFacts | undefined {
  const facts = lead.metadata?.facts;
  return facts && typeof facts === 'object' ? (facts as PageFacts) : undefined;
}

/** Model answers below this confidence are kept but never used in figures. */
export const MIN_CONFIDENCE = 0.7;

/** The model's answer when it is current and confident enough to use. */
export function modelFactsOf(lead: Pick<Lead, 'metadata'>): ModelFacts | undefined {
  const stored = lead.metadata?.model as StoredModelFacts | undefined;
  const facts = stored?.facts;
  return facts && typeof facts === 'object' && facts.confidence >= MIN_CONFIDENCE ? facts : undefined;
}

/** A post written mostly in Cyrillic belongs to the Russian-language market. */
export function scopeOf(title: string, text: string): 'ru' | 'intl' {
  const sample = `${title} ${text.slice(0, 600)}`;
  const cyrillic = sample.match(/[а-яё]/gi)?.length ?? 0;
  const latin = sample.match(/[a-z]/gi)?.length ?? 0;
  return cyrillic > 0 && cyrillic >= 0.25 * (cyrillic + latin) ? 'ru' : 'intl';
}

export interface DeriveOptions {
  /** Use the model's answers; off while their quality is being checked. */
  useModel?: boolean;
  /** Bank of Russia rates by month, «2026-11». */
  fx?: Record<string, Record<string, number>>;
}

/** The running number of a vacancy on boards that number them in order. */
export function boardNumber(url: string | undefined): { board: string; id: number } | undefined {
  const hh = url?.match(/hh\.ru\/vacancy\/(\d+)/);
  if (hh) return { board: 'hh', id: Number(hh[1]) };
  const habr = url?.match(/career\.habr\.com\/vacancies\/(\d+)/);
  return habr ? { board: 'habr', id: Number(habr[1]) } : undefined;
}

export function deriveRecord(lead: Lead, options: DeriveOptions = {}): ResearchRecord {
  const facts = factsOf(lead);
  const model = options.useModel === false ? undefined : modelFactsOf(lead);
  // Boards that publish only vacancies, whatever type an older post was stored with.
  const type = isJobBoardUrl(lead.url) ? 'job' : isGigBoardUrl(lead.url) ? 'gig' : (lead.type ?? 'gig');
  const head = lead.text.slice(0, 3000);
  const skills = Array.from(new Set([...(lead.skills ?? []), ...(facts?.skills ?? []), ...extractTechSkills(`${lead.title}\n${head}`, 12), ...(model?.skills ?? [])]));
  // Rules and page markup first; the model fills what they left open.
  // A vague vacancy title («Специалист») gets help from the opening of the text, past the feed's own header.
  const opening = head.replace(/^Вакансия компании:[^\n]*\n?|^Создана:[^\n]*\n?|^Регион:[^\n]*\n?/gmu, '').slice(0, 250);
  // English company blurbs open with what the company does, so only Russian posts get this help.
  const hint = scopeOf(lead.title, head) === 'ru' ? opening : '';
  const ruled = classifyRole(type, lead.title, type === 'gig' ? head.slice(0, 600) : `${facts?.specialization ?? ''}\n${hint}`, skills);
  const role = ruled === OTHER_ROLE.slug && model?.role ? model.role : ruled;

  const fromModel: Pay | undefined = model?.currency && model.period
    ? { min: model.payMin, max: model.payMax, currency: model.currency, period: model.period, origin: 'model' }
    : undefined;
  const stored: Pay | undefined = typeof lead.budget === 'number' && lead.budget > 0
    ? { min: lead.budget, max: lead.budget, currency: lead.currency ?? 'RUB', period: lead.paymentPeriod === 'hourly' ? 'hour' as const : lead.paymentPeriod === 'yearly' ? 'year' as const : type === 'job' ? 'month' as const : 'project' as const, origin: 'budget' as const }
    : undefined;
  const flags = qualityFlagsOf(lead);
  const fromText = offersNoPay(flags) ? undefined : parsePayText(`${lead.title}\n${head}`, type);
  const board = Boolean(lead.url && BUDGET_BOARDS.test(lead.url));
  const pay = payFromPage(facts?.salary) ?? (board ? stored ?? fromText : fromText ?? stored) ?? fromModel;
  const date = (lead.publishedAt ?? lead.createdAt).slice(0, 10);
  const rates = ratesOf(date.slice(0, 7), options.fx);
  const reckoned = pay ? normalizePay(pay, type, rates) : undefined;
  const normalized = board && pay?.origin === 'text' && reckoned && reckoned.period === 'project' && reckoned.point > TEXT_ORDER_CEILING ? undefined : reckoned;
  const currency = pay?.currency.toUpperCase();
  const developer = ['backend', 'fullstack', 'frontend', 'mobile', 'data-engineer', 'ml', 'qa', 'gamedev', 'embedded', '1c', 'ai', 'architect'].includes(role);
  const city = lead.city ?? head.match(/Регион:\s*([^\n]{2,40})/u)?.[1] ?? head.match(/\.\s*([А-ЯЁ][а-яё-]+(?: [А-ЯЁ][а-яё-]+)?) \(Россия\)/u)?.[1] ?? model?.city;

  return {
    id: lead.id,
    sourceId: lead.sourceId,
    seenBy: lead.seenBy,
    number: boardNumber(lead.url),
    date,
    type,
    platform: lead.sourceRef?.platform === 'telegram' ? 'telegram' : platformOf(lead.url, lead.sourceRef?.platform ?? 'other'),
    role,
    grade: type === 'job' ? detectGrade(lead.title, head, facts?.grade, role) ?? (role !== OTHER_ROLE.slug ? model?.grade : undefined) : undefined,
    language: type === 'job' && developer
      ? detectLanguage(lead.title, role === 'frontend' ? skills.filter((skill) => /script|^js$|^ts$/i.test(skill)) : skills)
        ?? (model?.language ? detectLanguage(model.language, []) : undefined)
      : undefined,
    region: regionOf(city),
    city: normalizeCityName(city),
    remote: Boolean(facts?.remote) || Boolean(model?.remote) || REMOTE.test(`${lead.title}\n${head}`) || /^(?:онлайн|удал)/i.test(lead.city ?? ''),
    company: detectCompany(lead, facts) ?? model?.company,
    skills,
    ai: AI_MENTION.test(`${lead.title}\n${head}`),
    market: normalized ? (currency === 'RUB' || currency === 'RUR' || currency === 'KZT' || currency === 'BYN' ? 'ru' : 'intl') : undefined,
    payMin: normalized?.min,
    payMax: normalized?.max,
    pay: normalized?.point,
    payPeriod: normalized?.period,
    payOrigin: normalized ? pay!.origin : undefined,
    currency: normalized ? currency : undefined,
    scope: scopeOf(lead.title, head),
    // Ads, a channel's own articles and roundups are no single offer: no figure counts them.
    ...(model?.isPost === false || offersNoPay(flags) ? { excluded: true } : {}),
  };
}
