# ParadeDB: почему полнотекстовый поиск идёт 4–8 с и что с этим делать

Исследование первоисточников (docs.paradedb.com, github.com/paradedb/paradedb) под наш запрос на `paradedb/paradedb:0.26.5-pg18`.
Дата: 30.11.2026. Версия ParadeDB на момент исследования: **0.27.1** (`Latest`, релиз 24.11.2026).

Все утверждения ниже либо имеют ссылку на конкретный файл документации / issue / PR, либо помечены как «не нашёл».

---

## 0. TL;DR

Причина наших 4–8 с — не медленный Tantivy, а **три вещи, которые происходят подряд**:

1. **Top K scan не включается** (`Exec Method: NormalScanExecState`). В индекс не входят `created_at` и `id` как сортируемые поля, поэтому `ORDER BY created_at DESC, id DESC` не проталкивается. Индекс обязан отдать **все** совпадения, Postgres их сортирует.
2. **Все скалярные фильтры работают как `heap_filter` внутри Tantivy-запроса.** Они применяются **после** скоринга и поиска по постингам, по одной строке, через heap-выборку по `ctid`. Фильтр «удалёнка/город» — это `OR` из четырёх ветвей, три из которых (regex `city ~* '^(онлайн|удал)'`, `btrim(city)=''`, `COALESCE(type,'gig') <> 'job'`) для движка непрозрачны. Отсюда «Other ~1,8 млн буферов» и разница 8,5 → 2,8 с.
3. **27 сегментов при 372k строк** — это не «норма» и не катастрофа, но нормальный `target_segment_count` для непартиционированного индекса — `max(4, max_parallel_workers_per_gather)`, то есть 4–16. Лишние сегменты умножают накладные расходы на каждый из ~1,8 млн кандидатов.

Главный вывод: **основной выигрыш даёт не обновление версии и не тюнинг сегментов, а переустройство индекса** — включить в индекс поля фильтра и сортировки, а `OR`-фильтр по городу заменить предвычисленной скалярной колонкой-булевым флагом. Это делает запрос полностью pushdown'абельным и включает Top K. Ожидаемо: с 4,0–4,6 с до **десятков–сотен миллисекунд**.

---

## 1. Как ParadeDB выбирает TopK vs Normal scan

### 1.1 Условия Top K

Первоисточник: `docs.paradedb.com/reference/full-text/top-k` (страница «Top K»; в репозитории — `docs/documentation/sorting/topk.mdx`, проверено через поисковую выдачу по `github.com/paradedb/paradedb/blob/main/docs/documentation/sorting/topk.mdx`).

Чтобы запрос выполнился как Top K scan, **одновременно** должны выполняться:

1. **Все** поля из `ORDER BY` должны быть в индексе. Текстовые — только через токенайзер `literal` / `literal_normalized`.
2. Для single-table скана в том же уровне запроса (рядом с `ORDER BY … LIMIT`) должен присутствовать хотя бы один поисковый оператор ParadeDB (`@@@`, `|||`, `&&&`, `===`, `###`).
3. В запросе должен быть `LIMIT`.
4. Сортировка по выражениям не поддерживается, **кроме** `lower(...)`. Только «сырые» поля.
5. Текстовые поля в `ORDER BY` должны иметь байтовую collation (`C`, `POSIX`, `builtin` на PG17+). ICU и libc-локали — нет.

Диагностика в плане: `Custom Scan (ParadeDB Base Scan) … Exec Method: TopKScanExecState` плюс блок `TopK Order By` / `TopK Limit`.

Наше сообщение
```
Query has LIMIT 200 but is not using Top K scan (using Normal instead).
Reason: ORDER BY columns cannot be pushed down to the index.
```
— это ровно **условие 1**. Есть и «параллельная» версия сообщения для неверной collation (пример прямо в документации): `ORDER BY columns whose collation is not byte-ordered (C-like) cannot be pushed down to the index`.

Дополнительные ограничения, найденные на той же странице:
- **не более 3 колонок в `ORDER BY`** для эффективного Top K (у нас две — `created_at`, `id`, вписываемся);
- **разделитель-ключ тоже должен быть в индексе** («As noted above, all tiebreaker columns must be indexed to receive the Top K optimization»);
- текст-разделитель должен быть в байтовой collation, **предпочтительно целочисленный** («Prefer an integer tiebreaker where one is available»). У нас `id TEXT` — это прямой намёк;
- сортировка по JSON-подполю напрямую **не** поддерживается, обход — `pdb.alias` на спроецированное выражение.

### 1.2 Можно ли сортировать по `created_at`

**Да, и это дешёвый шаг.** `timestamptz` — колоночный (columnar) тип по умолчанию. `docs.paradedb.com/reference/indexing/columnar`: «By default, all non-text and non-JSON columns are indexed using ParadeDB's columnar format. This enables fast filtering pushdown, **Top K ordering**, and aggregates over these columns». Никакой токенайзер для `timestamptz` не нужен — специальные меры (`pdb.literal`) требуются только для **текста**.

Для `id TEXT` есть развилка:
- оставить как есть и добавить в индекс сырым — **не сработает**, текст в `ORDER BY` требует literal-токенайзер;
- добавить `(id::pdb.literal)` в индекс — сработает;
- **лучше** — не сортировать по текстовому id вовсе, а ввести монотонный целочисленный разделитель (см. §6).

### 1.3 Что Top K не решает

Top K — это про **порядок выдачи**, а не про **число кандидатов**. Даже с Top K сканер не может «прыгнуть» к свежим документам, если нет сортированной выдачи из индекса. В issue **#3053** («Accelerate queries via sorting and/or metadata», открыт, priority-high, assignees `mithuncy`, `barbarj`, `mdashti`) прямо сказано (комментарий stuhood, 17.12.2025): «another critical use case for this would be *actually* providing sorted access out of the index for `Normal` and `FastField` scans». Подтверждает: **сортированный доступ к индексу пока не реализован**, Top K работает за счёт сокращения набора, а не за счёт ленивого обхода.

Практический вывод: Top K + pushdown фильтров уменьшит работу **во много раз**, но «idle-скорость» запроса всё равно будет определяться числом кандидатов, прошедших текстовый поиск (`python` → 112 строк — это уже после всех фильтров; до фильтров у нас шире).

---

## 2. `heap_filter` / `always_filters`: что это и почему дорого

### 2.1 Определение

Первоисточник, помимо наших планов, — issue **#6739** (Tilendlesa, 08.10.2026, closed through PR **#6782**), где приведён полный `Tantivy Query` и объяснение источника в коде:

> `pg_search/src/query/heap_field_filter.rs`, `HeapFieldFilter::evaluate_expression_inner()` вызывает `pg_sys::ExecEvalExpr(expr_state, econtext, …)`, а цикл `heap_field_filter.rs#L561-L575` «repeatedly evaluates rejected candidates without returning an output row».

То есть `heap_filter` — это предикат, который ParadeDB **не смог** превратить в условие над индексом и поэтому выполняет **во время сканирования, по каждой кандидатной строке**, вызывая обычный Postgres-исполнитель выражений (и, следовательно, выборку из heap по `ctid`). `always_filters` — список таких предикатов, прикреплённых к узлу.

Именно этот паттерн описан в issue **#4678** («feat: Fast Field Filtered TopK Range / Equality», jamessewell, 07.04.2026, closed 11.09.2026). Цитата из комментария пользователя jippi (12.04.2026), ситуация дословно наша:

> «our search queries use `AND state = 'active'` as a heap filter alongside `ORDER BY pdb.score(id) DESC`. The EXPLAIN shows this as a `heap_filter` inside the tantivy query rather than a fast-field filter pushdown … Currently it's evaluated as a heap filter **after the TopK scorer runs**, which means the scorer evaluates candidates that will be filtered out anyway.»

И далее: «our Scores: true queries have a 500ms floor … regardless of query complexity». То есть **фильтр после скорера** — известная, документированная сообществом и признанная компанией особенность. В #4678 ответ `stuhood` (04.08.2026): «The next improvement in this area will come via #3053». То есть **на 0.27.1 эта проблема не закрыта**: #4678 закрыт как «perf-parity on the website», а не как полное решение.

### 2.2 Что превращается в pushdown, а что нет

Первоисточник: `docs.paradedb.com/reference/filtering/indexed`. Таблица «Filter Pushdown» перечисляет допустимые типы и операторы:

| Оператор | Типы (слева/справа) |
| --- | --- |
| `=`, `<`, `>`, `<=`, `>=`, `<>`, `BETWEEN` | `int2/4/8`, `float4/8`, `numeric`, `date`, `time`, `timetz`, `timestamp`, `timestamptz`, `uuid` |
| `=` | `bool` |
| `IN`, `ANY`, `ALL` | те же типы + массивы (`timestamptz[]` и т. д.) |
| `IS`, `IS NOT` | `bool` |
| `IS NULL`, `IS NOT NULL` | `bool`, числовые, даты/время, `timestamptz`, `uuid` |

**Текстовые колонки** — только через literal-токенайзер: `docs.paradedb.com/reference/filtering/indexed`, раздел «Text Columns»: «To push down the `category = 'Footwear'` filter, `category` must be indexed using the literal tokenizer» (`(category::pdb.literal)`). То же для `IN` по тексту.

Отдельно — tokenizer `literal` (`docs.paradedb.com/reference/tokenizers/available-tokenizers/literal`): «Because the literal tokenizer preserves the source text exactly, **token filters cannot be configured for this tokenizer**». Важное следствие для `lang`.

### 2.3 Что из наших фильтров НЕ пушится

Разбор нашего `WHERE`:

| Условие | Пушится? | Почему |
| --- | --- | --- |
| `archived_at IS NULL` | Да — если `archived_at` в индексе и тип `timestamptz` | `IS NULL` для `timestamptz` в таблице |
| `state = 'active'` | **Нет** сейчас: `state TEXT`, нет в индексе | Нужно `(state::pdb.literal)` в индексе |
| `status <> 'rejected'` | **Нет** | Аналогично; `<>` по тексту в таблице pushdown не перечислен (только `=` и `IN` для текста) |
| `((type='job' AND created_at >= X) OR (type<>'job' AND created_at >= Y))` | **Нет как целое**: `OR` с участием текстового `type` | Требует разложения (см. §6) |
| `created_at <= now()` | Да, если `now()` резолвится в `timestamptz`-константу | `timestamptz <= timestamptz` |
| `(is_remote = true OR workplace_type='remote' OR city ~* '…' OR (COALESCE(…)))` | **Нет.** Три из четырёх ветвей — выражения над текстом (`~*`, `btrim`, `COALESCE`) | Прямая причина «Other 1,8 млн» |
| `lang = 'ru'` | Только если `lang::pdb.literal` в индексе. **Внимание:** `lang` объявлен как `CHAR(2)` (`migrations/002_hub_community.sql`) — `CHAR` дописывает пробелы, группировки/SQL pushdown по нему надёжнее делать через `varchar` | |
| `leads @@@ paradedb.parse('python', lenient => true)` | Да, это и есть поиск | — |

**Всё, что попало в «нет», ParadeDB вынужден проверять как `heap_filter` после поиска.** Каждый такой предикат — ещё и цепочка вызовов Postgres-исполнителя по каждой кандидатной строке.

### 2.4 Как перенести фильтры в саму BM25-проверку

Есть три легальных механизма, все документированы:

1. **Добавить колонку в индекс** (фильтр остаётся обычным SQL, но уходит в индекс). `docs/reference/filtering/indexed`: «filtering performance over non-text columns can be improved by including them in the ParadeDB index. When these columns are part of the index, `WHERE` clauses that reference them can be pushed down into the index scan itself».
2. **Literal-токенайзер для текстовых колонок** (см. выше).
3. **Предвычисленное выражение с `pdb.alias`** (`docs/reference/indexing/indexing-expressions`, `::pdb.alias('name')`) — для случая, когда фильтр по выражению, а не по сырой колонке. Это официально рекомендованный обход и для JSON, и для сортировки (`docs/reference/full-text/top-k`, раздел «Sorting by JSON»).

Отдельно про `pdb.parse`: синтаксис Tantivy поддерживает условия по полям — `docs/reference/full-text/query-parser`: `pdb.parse('description:(sleek shoes) AND rating:>3')`, и в документации прямо есть пример с `rating:>3`. **Однако** по этой документации не ясно, превратится ли такое условие над скалярным полем в пушимый фильтр по fast field или снова в `always_filters`. Я собирал это косвенно — **прямого подтверждения в документации не нашёл**. Если пользуетесь `pdb.parse` (а он у нас нужен для `lenient`), безопаснее **не** смешивать пользовательский синтаксис и скалярные фильтры, а держать фильтры обычным SQL и добавить колонки в индекс.

---

## 3. `SELECT *` против узкого списка полей

**Наши замеры подтверждаются документацией.** Ответ: на **скан** узкий `SELECT` не влияет; влияет на **выборку из heap**.

- Top K сканер всё равно обязан прочитать строку по `ctid`, чтобы вернуть данные. `SELECT *` в наших руках читает ~200 строк × широкие поля (`text` — основной объём таблицы, 5,2 ГБ из 372k строк — в среднем ~14 КБ/строка). Это не 4 секунды, но и не ноль.
- Есть настройка, которая делает разницу заметной: `paradedb.columnar_exec_column_threshold` (по умолчанию `3`) — «Number of projected index columns below which the columnar executor is used instead of normal row fetch» и `paradedb.enable_columnar_exec` (`docs/reference/configuration`). То есть при **малом** числе проецируемых колонок ParadeDB читает данные из columnar-структур индекса без обращения к heap. При `SELECT *` число полей большое → идёт обычная выборка строк.
- Практический совет: `LIMIT 200` при `SELECT *` неизбежно тянет 200 полных строк. Разница на нашем объёме — единицы процентов латентности. **Не это главная проблема.**

Вывод: `SELECT *` — не рычаг. Рычаг — число кандидатов, которые просмотрел сканер.

---

## 4. Сегменты: 27 при 372k строк

### 4.1 Норма ли это

Первоисточник: `docs.paradedb.com/operate/performance-tuning/reads`, раздел «Adjusting target segment count»:

> «By default, `CREATE INDEX`/`REINDEX` targets `max(4, max_parallel_workers_per_gather) * max(1, len(partition_by))` segments… For optimal performance, the segment count should be at least the number of parallel workers that a query can receive… After increasing it, use `REINDEX` to rebuild existing indexes with the new target.»

Для непартиционированного индекса это **4–16 сегментов** при типичном `max_parallel_workers_per_gather` 4–16. Наши 27 — это выше нормы, но не в разы. Скорее всего, это накопленный результат вставок + фоновых merge, которые не дошли до базового слоя.

### 4.2 Как слить

- `paradedb.force_merge` **удалён** — `docs/reference/sql-functions`, раздел «Deprecated Maintenance Functions»: «`paradedb.force_merge` → `VACUUM`».
- Штатный путь — `VACUUM` по таблице. Плюс `autovacuum` держит `visibility map`, без которого сканеры не могут пропускать проверки видимости: `docs/operate/performance-tuning/reads` прямо рекомендует `ALTER TABLE … SET (vacuum_index_cleanup = on)` и агрессивный autovacuum (порог по строкам, не по проценту) для «frequently updated tables with a ParadeDB index». **Для нас это важно:** лента постоянно пишется, значит heap-страницы теряют all-visible, и сканер делает `Heap Fetches`.
- Пересобрать с целевым числом: `ALTER INDEX idx_leads_paradedb SET (target_segment_count = 8)` + `REINDEX INDEX CONCURRENTLY idx_leads_paradedb`. Процедура безопасного ребилда описана в `docs/operate/index-maintenance/reindexing`: `REINDEX CONCURRENTLY` не блокирует запись, но требует живой сессии (внимание к PgBouncer idle timeout — прямо упомянуто).
- Диагностика: `pdb.index_segments(idx_leads_paradedb)`, `paradedb.index_info(...)`, `paradedb.merge_info(...)`, `pdb.index_layer_info`, `paradedb.vacuum_info(...)`.

### 4.3 Влияет ли на наши запросы

Да, но **линейно и вторично**: при `NormalScanExecState` скан идёт по всем 27 сегментам, и каждый heap-фильтр проверяется по каждому кандидату. Меньше сегментов — меньше накладных расходов на открытие/метаданные, но порядок величины не меняет. **Слияние сегментов — это гигиена, а не решение.**

---

## 5. Актуальность и стоит ли обновляться

### 5.1 Что есть

- Последняя версия — **0.27.1** (24.11.2026, GitHub Releases).
- Мы на **0.26.5**. Промежуточные: `0.26.6`, `0.26.7` (16.11), `0.26.8` (18.11), `0.27.0` (19.11), `0.27.1` (24.11).
- **0.26.8** — прямо про нашу проблему с записью: «fix: skip foreground immutable merges in logical apply workers» (#7523), «fix: prioritize background mergers over foreground backpressure» (#7525). **0.26.7** — «fix: Apply merge backpressure to the index-wide segment count» (#7304) и «fix: exclude retired segments after cancelled vacuum» (#7454). То есть **сегментная гигиена активно правится именно в 0.26.6–0.26.8**, и мы на 0.26.5 пропускаем эти фиксы. Это аргумент обновиться даже без 0.27.

### 5.2 Что даёт 0.27.x для наших задач

Из release notes 0.27.0:

- «fix: honor interrupts while advancing heap filters» (#6670) — касается нашего hot path.
- «perf: run heap filters only on the index matches in AggregateScan and JoinScan» (#6773) — **для Base Scan не заявлено**; то есть наш случай (Base Scan с heap_filter) это не покрывает. Проверять надо, но обещаний нет.
- «feat: Make mutable segments append-only» (#6788) — прямо про профиль записи ленты.
- «perf: Use statistics for simple query estimates» (#6701), «perf: Count query matches directly on fully visible segments» (#6737).
- «feat: Convert existing sql window functions to be computed in the same aggregate step as topk» (#6502) — для `countLeads` не применяется (там не window).

Из 0.27.1:
- «perf: Add support for pushing dynamic hash expression filters into Tantivy» (#7666).
- «perf: decrease memory usage of termset queries» (#7587).

**Важное предупреждение по 0.27.0:** в changelog отмечено «require a vector index rebuild on 0.27.0» (PR #7582), и был «refactor(vector)!: remove the graph router and adopt tantivy's vector setup» (#6802) с `!` в названии — **breaking change для векторных индексов**. У нас в стеке есть `pgvector`; если `pg_search`-индексы содержат векторные поля — это прямой риск реиндексации.

### 5.3 Breaking changes 0.27.x (проверить до апгрейда)

Из `docs.paradedb.com/project/changelog/0.27.1`, раздел «Breaking Changes»:

- `paradedb.*_inlist_pushdown_max_*` заменены на `paradedb.hash_join_filter_pushdown` (`auto` / `inlist` / `hash` / `off`) и `paradedb.hash_join_inlist_max_*`.
- Удалена функция `paradedb.aggregate()` — использовать `pdb.agg()` в `SELECT` с поисковым предикатом в `WHERE`. **Если у нас есть объекты БД или SQL, зависящие от неё, их надо обновить до апгрейда.**

### 5.4 Процедура и риски

`docs/operate/deploy/upgrading`:
1. `docker pull paradedb/paradedb:0.27.1`, перезапуск с тем же volume;
2. `ALTER EXTENSION pg_search UPDATE TO '0.27.1';` в **каждой** БД;
3. сверка `SELECT extversion FROM pg_extension WHERE extname='pg_search'` с `SELECT * FROM paradedb.version_info()`. Если не совпадают — перезапустить Postgres.

Риски:
- **реиндексация** при изменении схемы индекса или векторных полей (`docs/operate/index-maintenance/reindexing`);
- на 372k строк ребилд 1 ГБ индекса — это **минуты, а не часы**, но `CREATE INDEX CONCURRENTLY` держит вторую копию индекса (ещё ~1 ГБ диска) и требует свободного `maintenance_work_mem`;
- при апгрейде несовместимость типов фильтров в коде возможна — `psql`-проверка после апгрейда обязательна.

**Рекомендация:** обновиться до 0.27.1 **как отдельный шаг**, до переустройства индекса. Причина: фиксы сегментной гигиены и heap-filter interrupts нужны именно нашему write-heavy профилю; а изменения схемы индекса всё равно повлекут ребилд, и лучше ребилдить один раз, уже на новой версии.

---

## 6. Рекомендованный паттерн «текст + много скалярных фильтров + сортировка по времени»

### 6.1 Что рекомендует ParadeDB

Читая документацию целиком, официальная линия такая (`docs/reference/filtering/overview`, `docs/reference/indexing/create-index`):

> «The fastest option is to put frequently-filtered columns in the ParadeDB index when their type can be represented by ParadeDB. This is the right path for most built-in scalar column types, including numbers, booleans, dates, UUIDs, and literal text.»

и

> «Only one ParadeDB index can exist per table. **We recommend indexing all columns in a table that may be present in a search query, including columns used for sorting, grouping, filtering, and aggregations.**»

Пример из той же страницы:
```sql
CREATE INDEX search_idx ON mock_items
USING paradedb (id, description, category, rating, in_stock, created_at, metadata, weight_range);
```

То есть **официальный паттерн — “широкий” индекс**: все колонки, участвующие в фильтрах и сортировке, живут в одном ParadeDB-индексе. Наш индекс из пяти полей этому не соответствует.

Второй официальный приём — `partition_by` (Beta) для сегментного прунинга: `docs/reference/indexing/partition-by`, пример прямо про время:
```sql
CREATE INDEX events_idx ON events
USING paradedb (id, organization_id, created_at, message)
WITH (partition_by = 'organization_id, created_at', target_segment_count = 32);
```
В таблице рекомендаций: «Time-Series / Event Logs (queries filter by recency) → `created_at` → Pruning: range filters (`created_at >= ...`) skip older or non-matching segments». **Оговорка в документации:** «Partition boundaries are established during `CREATE INDEX` or `REINDEX` and are not yet rebalanced as new data is inserted… Running `REINDEX` restores optimal partition boundaries». Для постоянно пишущейся ленты это значит регулярный `REINDEX` — то есть операционная нагрузка.

### 6.2 Чего ParadeDB НЕ решает (и это надо учитывать в плане)

- Сортированный доступ к индексу для `Normal`/`FastField` сканов — открытый **#3053**, не в 0.27.
- `heap_filter` после скорера для выражений — известное ограничение (#4678 → #3053).
- `OR` из разных колонок не разлагается на pushdown сам по себе. Каждая ветвь должна быть «понятна» движку, иначе весь `OR` становится `heap_filter`.
- Сортировка по выражению (наша `score::double precision + EXTRACT(EPOCH …)`) Top K **не получит никогда** — только сырое поле. `docs/reference/full-text/top-k`, условие 4: «ordering by expressions is not supported -- only the raw fields themselves».

---

## 7. Варианты решения

### Вариант A (рекомендуется): «широкий индекс + предвычисленный флаг удалёнки» — снять heap_filter и включить Top K

**Суть.** Сделать так, чтобы **все** фильтры и обе колонки сортировки стали pushdown'абельными, а тяжёлое `OR` по городу — обычным булевым полем.

**Изменения в схеме/коде.**

1. Новая миграция:
   ```sql
   ALTER TABLE leads ADD COLUMN IF NOT EXISTS is_remote_effective boolean;
   -- заполняется триггером или при записи лида; логика — та же, что сейчас в SQL:
   -- is_remote OR workplace_type='remote' OR city ~* '^(онлайн|удал)'
   --     OR (COALESCE(type,'gig')<>'job' AND workplace_type IS NULL AND (city IS NULL OR btrim(city)=''))
   CREATE INDEX IF NOT EXISTS idx_leads_remote_effective ON leads (is_remote_effective) WHERE archived_at IS NULL;
   ```
   и `lang` привести к `varchar(8)` (или добавить отдельную колонку `lang_code`), чтобы не бороться с `CHAR(2)`-паддингом в literal-поле.

2. Новый ParadeDB-индекс (все поля, участвующие в фильтрах и сортировке):
   ```sql
   CREATE INDEX CONCURRENTLY idx_leads_paradedb_v2 ON leads
   USING paradedb (
     id,
     title,
     skills_json,
     direction,
     text,
     created_at,
     archived_at,
     (state::pdb.literal),
     (status::pdb.literal),
     (type::pdb.literal),
     (lang::pdb.literal),
     (workplace_type::pdb.literal),
     is_remote_effective
   )
   WITH (target_segment_count = 8);
   ```

3. В `src/store/postgres.ts:buildLeadFilters` (строки ~1386–1500) заменить составной `OR` по удалёнке на `is_remote_effective = true` (строки 1427–1433), а `ORDER BY created_at DESC, id DESC` (строка 1356) оставить, но добавить в индекс `id` через literal (либо ввести целочисленный `seq`).

**Ожидаемое ускорение.** Все пять-шесть скалярных предикатов уходят из `heap_filter` в индекс. По аналогии с #4678 (там убрали один `heap_filter` — ушёл «floor» 500 мс) и с документацией по pushdown, ожидаю **порядок величины**: с 4,0–4,6 с до **сотен миллисекунд**; при включившемся Top K — до **десятков миллисекунд**. Точная цифра зависит от того, станет ли `@@@` действительно возвращать широкий набор (у нас всего 112 совпадений — при малом числе кандидатов Top K даст особенно много).

**Риски.**
- **Реиндексация:** полный ребилд 1 ГБ-индекса, нужен `CREATE INDEX CONCURRENTLY` (второй экземпляр на диске) — требует ~1 ГБ свободного места и живой сессии.
- **Регрессия ранжирования:** нет. Порядок по времени не меняется; BM25 не трогаем. Семантика `is_remote` меняется только в том, что флаг считается при записи, а не в запросе — **это надо покрыть тестом на эквивалентность** (сравнить выдачу с текущим `OR` на исторических данных).
- Дублирование логики: триггер/код должны обновлять флаг при изменении `city`, `workplace_type`, `type`, `is_remote`. Иначе расхождение.

**Почему вариант A, а не что-то ещё.** Он единственный, который одновременно: (а) включает Top K, (б) убирает `heap_filter`, (в) не зависит от фич, которых в 0.27 ещё нет, (г) обратим — снизить риск можно, создав `v2` и вернувшись, если что.

---

### Вариант B: `partition_by = 'created_at'` — сегментный прунинг по времени

**Суть.** Отдельный индекс (или тот же, но с партиционированием) по `created_at`, чтобы 7-/30-дневный фильтр отбрасывал сегменты целиком.

```sql
CREATE INDEX idx_leads_paradedb_v3 ON leads
USING paradedb (id, title, skills_json, direction, text, created_at, ... )
WITH (partition_by = 'created_at', target_segment_count = 32);
```

**Что даёт.** По `docs/reference/indexing/partition-by`: «Range filters (`created_at >= ...`) skip older or non-matching segments». Наши 372k строк разбиваются по времени, и старые 300k дней просто не открываются. Это атакует **центр проблемы** — сканер не должен трогать вчерашний хвост.

**Риски.**
- Фича **Beta** — документация сама помечает: «Syntax and internal planner behaviors may change in future releases».
- **Границы не перебалансируются при вставках.** Лента пишется непрерывно, значит через месяц новые данные «прилипают» к последнему сегменту и прунинг деградирует. Документация прямо говорит: `REINDEX` восстанавливает границы. Это **периодический ребилд** — операционная нагрузка, которой в варианте A нет.
- `partition_by` несовместим с multi-valued полями (`TEXT[]`, JSON). Наш `skills_json` — JSON. В документации: «Multi-valued types (such as arrays TEXT[], INT[] and JSON/JSONB fields) cannot be used» — как **ключ** партиционирования. Само поле в индексе остаться может; но это надо проверять на месте.
- Ожидаемое ускорение: хорошо ложится на диапазонные фильтры, ничего не даёт для `OR` по городу → его всё равно надо выносить в флаг (то есть B **не заменяет A**, а дополняет).

**Оценка:** 2–4× сверх A на диапазонных фильтрах, но ценой beta-риска и регулярных `REINDEX`.

---

### Вариант C: двухступенчатый запрос (pre-filtering через скалярный индекс)

**Суть.** Сначала Postgres отбирает кандидатов по скалярным индексам (время + удалёнка + `lang`), затем BM25-поиск идёт **уже по этому набору**. `docs/reference/filtering/external-indexes` описывает, как ParadeDB комбинирует свои результаты с кандидатами из других индексов.

Реализация в коде — CTE/подзапрос:
```sql
WITH candidates AS (
  SELECT id, created_at FROM leads
  WHERE archived_at IS NULL AND state='active' AND status<>'rejected'
    AND created_at >= now() - interval '7 days'
    AND is_remote_effective
    AND lang = 'ru'
  -- при необходимости LIMIT + ORDER BY created_at DESC
)
SELECT l.* FROM leads l JOIN candidates c ON c.id = l.id
WHERE l.leads @@@ paradedb.parse($1, lenient => true)
ORDER BY c.created_at DESC, l.id DESC LIMIT 200;
```

**Плюсы.** Опирается на существующие `btree`-индексы (`idx_leads_state_created`, `idx_leads_type_created`), ничего не реиндексирует, полностью обратно.
**Минусы.** По документации Top K для single-table требует, чтобы поиск, `ORDER BY` и `LIMIT` были **на одном уровне** запроса (`docs/reference/full-text/top-k`, «Searching in Subqueries»). С `JOIN` Top K для Base Scan может не сработать — это прямой риск, что мы просто поменяем план на hash join и не ускоримся.
**Ожидаемое ускорение:** непредсказуемо (0–5×). **Риск:** средний, и главное — не устраняет ни `heap_filter` в той части, которая останется в поиске, ни нехватку `created_at` в индексе.
**Вердикт:** план B на случай, если A по каким-то причинам откладывается; сам по себе — не решение.

---

### Сводка

| | Что меняется | Ускорение | Риск |
| --- | --- | --- | --- |
| **A** | Новая колонка `is_remote_effective` + широкий индекс + literal на текстовые фильтры | **10–50×**, десятки–сотни мс | Реиндексация ~1 ГБ, нужна проверка эквивалентности флага |
| **B** | `partition_by = 'created_at'` (дополняет A) | +2–4× сверх A | Beta, регулярный `REINDEX`, не работает для JSON-ключей |
| **C** | CTE/подзапрос по скалярным индексам | 0–5× (непредсказуемо) | Medium: Top K может не включиться при JOIN |

**Моё мнение как исследователя: идти нужно вариантом A, а B держать как второй шаг, если после A латентность всё ещё не устраивает. C — не рекомендую.**

---

## 8. Что стоит проверить на живом сервере перед реализацией

Это **не** утверждения — это проверки, которые подтвердят или опровергнут расчёт выше. Я их не выполнял (доступ к БД не запрашивался).

1. `EXPLAIN (ANALYZE, VERBOSE, BUFFERS)` для текущего запроса: посмотреть в блоке `Custom Scan` поля `Heap Fetches`, `Invisible Tuples` и состав `Tantivy Query`. Сколько из условий действительно стали `heap_filter`?
2. `paradedb.index_info('idx_leads_paradedb')`, `pdb.index_segments('idx_leads_paradedb')` — подтвердить 27 сегментов и их размеры.
3. `SELECT pg_size_pretty(pg_total_relation_size('leads'))` и размер heap vs TOAST — чтобы понять, сколько стоит `SELECT *` на 200 строк.
4. Пробный индекс `_v2` **без** изменения кода (только добавить поля, не менять запрос) — и сравнить `EXPLAIN` на том же SQL: изменится ли `Exec Method` с `Normal` на `TopK` и уйдут ли часть `heap_filter`. Это самый дешёвый эксперимент: изменение схемы индекса без единой строки кода.
5. `SHOW paradedb.enable_filter_pushdown;` и `SHOW paradedb.global_target_segment_count;` — на случай, если кто-то уже поставил нестандартные значения (именно так и появляется 27 сегментов при 372k строк).

---

## 9. Чего я не нашёл (честно)

- **Нет документации**, которая прямо утверждает, что условия вида `field:>value` внутри `pdb.parse` превращаются в fast-field pushdown, а не в `heap_filter`. В issue #5911 видно, что даже `field_filters` внутри `heap_filter` могут оказаться непушимыми — но там речь про ILIKE, не про наш скаляр.
- **Нет документированного способа** заставить `NormalScanExecState` обходить индекс в порядке `created_at`. #3053 открыт, и там прямо сказано, что сортированного доступа пока нет.
- **Нет issue/PR**, который бы утверждал, что 0.27.x уменьшает `heap_filter` для **Base Scan** (`#6773` — только AggregateScan и JoinScan).
- **Не проверил вживую** конкретные цифры ускорения — они оценочные, основаны на документации и на публичных бенчмарках из #4678 (там устранение одного heap_filter убрало «пол» 500 мс у пользователя с 542k строк).

---

## Источники

- Top K: `https://www.paradedb.com/docs/reference/full-text/top-k`
- Filter pushdown: `https://www.paradedb.com/docs/reference/filtering/indexed`, `…/filtering/overview`
- Columnar storage: `https://www.paradedb.com/docs/reference/indexing/columnar`
- Partition by (beta): `https://www.paradedb.com/docs/reference/indexing/partition-by`
- Create index: `https://www.paradedb.com/docs/reference/indexing/create-index`
- Literal tokenizer: `https://www.paradedb.com/docs/reference/tokenizers/available-tokenizers/literal`
- Multiple tokenizers: `https://www.paradedb.com/docs/reference/tokenizers/multiple-per-field`
- Query parser (`pdb.parse`): `https://www.paradedb.com/docs/reference/full-text/query-parser`
- Operators & functions: `https://www.paradedb.com/docs/reference/operators-and-functions`
- SQL functions: `https://www.paradedb.com/docs/reference/sql-functions`
- Configuration / GUC: `https://www.paradedb.com/docs/reference/configuration`
- Read tuning (segments, autovacuum, visibility map): `https://www.paradedb.com/docs/operate/performance-tuning/reads`
- Reindexing: `https://www.paradedb.com/docs/operate/index-maintenance/reindexing`
- Upgrading: `https://www.paradedb.com/docs/operate/deploy/upgrading`
- Limitations: `https://www.paradedb.com/docs/concepts/limitations`
- Changelog 0.27.1: `https://www.paradedb.com/docs/project/changelog/0.27.1`
- Releases: `https://github.com/paradedb/paradedb/releases`
- Issue **#4678** «Fast Field Filtered TopK Range / Equality» — heap_filter после скорера, 500 мс «пол»
- Issue **#6739** «Heap filter evaluation accumulates temporary memory» — устройство `heap_filter`/`always_filters`, ссылки на `heap_field_filter.rs`
- Issue **#3053** «Accelerate queries via sorting and/or metadata» — отсутствие сортированного доступа (открыт)
- Issue **#6729** — Top K на партиционированных таблицах
- Issue **#5911** — heap_filter для JSONB/ILIKE в 0.24–0.25
- PR **#6773**, **#6782**, **#6325**, **#7582**
