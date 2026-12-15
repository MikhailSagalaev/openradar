# openradar с локальной LLM

Классификатор и извлечение данных для research принимают **любой OpenAI-совместимый
HTTP API** — включая полностью локальные. Сеть для этого не нужна; без ключа и без LLM
всё работает по правилам, LLM только добавляет точность.

## Включение

```bash
RADAR_LLM_ENABLED=true
OPENAI_BASE_URL=http://127.0.0.1:11434/v1   # ollama
OPENAI_MODEL=qwen2.5:7b
OPENAI_API_KEY=ollama                        # любое непустое значение
```

- **[ollama](https://ollama.com)**: `OPENAI_BASE_URL=http://127.0.0.1:11434/v1` после `ollama serve`.
- **[LM Studio](https://lmstudio.ai)**: `http://127.0.0.1:1234/v1`.
- **llama.cpp server**: `http://127.0.0.1:8080/v1`.

Требования к модели: JSON-режим (`response_format: json_object`) и понимание русской речи —
проверены `qwen2.5` от 7B и `llama3.1` от 8B. Классификатор зовётся только для принятых
правилами лидов; таймаут 25 секунд, при ошибке пайплайн продолжает по правилам.

## Внешний провайдер (на примере Groq)

Подойдёт любой OpenAI-совместимый провайдер и любая его модель с JSON-режимом и хорошим
русским — выбор за оператором. Например, [Groq](https://console.groq.com):

```bash
RADAR_EXTRACT_ENABLED=true
RADAR_EXTRACT_PROVIDER=openai
OPENAI_BASE_URL=https://api.groq.com/openai/v1
OPENAI_API_KEY=gsk_...
RADAR_EXTRACT_MODEL=your-model
RADAR_EXTRACT_PER_HOUR=40
```

- Бесплатный тариф Groq — 1 000 запросов в сутки и 8 000 токенов в минуту, это около
  40 постов в час. На HTTP 429 пачка останавливается и ждёт `Retry-After`. Платный
  тариф снимает оба предела, тогда `RADAR_EXTRACT_PER_HOUR` можно поднять до 150–200.
- Groq отвечает 403 российским адресам и выходам Tor. С такого сервера запросы идут через
  ретранслятор на Vercel из `deploy/model-relay` (README там же): `OPENAI_BASE_URL`
  указывает на него, ключ провайдера проходит насквозь и в ретрансляторе не хранится.
- Классификатор (`RADAR_LLM_ENABLED`) спрашивает модель о каждом принятом лиде — это
  тысячи запросов в сутки; сверяйтесь с лимитами своего провайдера.

## FreeAI (бесплатный OpenAI-совместимый шлюз)

Основан на том же OpenAI-совместимом пути (`RADAR_EXTRACT_PROVIDER=openai`). Ключ держите
в локальном `.env` (он в `.gitignore`) или в переменных окружения, не в репозитории.

```bash
RADAR_EXTRACT_ENABLED=true
RADAR_EXTRACT_PROVIDER=openai
OPENAI_BASE_URL=https://www.freeai.com/api/v1
OPENAI_API_KEY=fai_...
RADAR_EXTRACT_MODEL=auto/coding:free
RADAR_EXTRACT_FALLBACK_MODEL=cheaperinference/subq-savant-1.4
RADAR_EXTRACT_PER_HOUR=60
RADAR_EXTRACT_APPLY=false
```

Классификатор — только на локальном узле, не на общем хабе:

```bash
RADAR_LLM_ENABLED=true
OPENAI_MODEL=auto/coding:free
RADAR_LLM_TIMEOUT_MS=20000   # FreeAI отвечает за 5–8 с; 8 с по умолчанию впритык
```

Проверенные модели: `auto/coding:free` (сейчас роутится в `cheaperinference/muse-ember-1.1`)
и `cheaperinference/muse-ember-1.1` проходят и `json_object`, и `json_schema` strict за 5–8 с;
`cheaperinference/subq-savant-1.4` годится как fallback. Другие доступные id:
`cheaperinference/nemotron-3.5-lightning-free`, `cheaperinference/flint-v1.1`,
`cheaperinference/beam-contributor`, `cheaperinference/glyph-cluster`, `auto/chat:free`,
`auto/reasoning:free`, `cheaperinference/toolcall` (часть из них на полных промптах выходит
за 30 с).

Ограничения и риски:

- **100 запросов в минуту на аккаунт**, суточного лимита нет. При 429 пачка, как и раньше,
  встаёт на паузу по `Retry-After`.
- **Бесплатность временная**: промо Muse Ember 1.1 действует до 15.12.2026; после этого
  доступность и цены могут измениться.
- **Тихая подмена модели**: роутер может ответить другой моделью, чем запрошено (например,
  `subq-savant-1.4` на классификаторе иногда отвечает `muse-ember-1.1`). Фактическое имя
  берётся из поля `model` ответа, сохраняется в `metadata.model.model` как провенанс и
  логируется warn при расхождении с запрошенным.
- **`zero_data_retention=false`**: тексты постов уходят третьей стороне; не отправляйте туда
  приватные источники без согласия владельца.
- **Классификатор на хабе не включать** без ограничения RPM: он спрашивает модель о каждом
  принятом лиде, делит тот же лимит 100 RPM на аккаунт и может выжечь квоту соседним
  задачам извлечения.
- При временных сбоях (таймаут, сеть, HTTP 5xx) пробуется следующий id каскада; если
  недоступны все, пост остаётся в очереди, а после двух сбоев подряд очередь ждёт 5 минут.
  Постоянный отказ (HTTP 200 с непригодным JSON) снимает пост с очереди как раньше.

## Ротация провайдеров извлечения

Эндпоинты можно перечислить пулом `RADAR_EXTRACT_PROVIDERS` (JSON-массив): они пробуются
по порядку, и эндпоинт с ответом 401/402/403 паркуется — следующий извлекает тот же пост.
Припаркованные пробуются снова через `RADAR_EXTRACT_PROVIDER_COOLDOWN_MIN` (по умолчанию 60).
Удобно ставить бесплатные тиры первыми, платные пакеты последними:

```bash
RADAR_EXTRACT_PROVIDERS=[{"baseUrl":"https://free-provider.example/v1","apiKey":"...","model":"free-model","pauseMs":9000,"concurrency":1},{"baseUrl":"https://api.openai.com/v1","apiKey":"sk-...","model":"your-model"}]
```

`pauseMs`/`concurrency` задают темп пачки под лимиты конкретного провайдера (например,
7 запросов в минуту → `pauseMs: 9000, concurrency: 1`). Одиночный провайдер через
`OPENAI_*` работает как раньше и добавляется в конец пула, если его там ещё нет.
GigaChat в пул не входит — у него свой поток токенов и обработка занятости.
В сохранённых фактах записывается модель, реально ответившая на пост.

## Что LLM делает

- `isLead` + `confidence ≥ 0.6` — может отклонить, не может «оживить» спам;
- категория, город, навыки, оценка бюджета — заполняют пустые поля;
- research-извлечение (`RADAR_EXTRACT_ENABLED=true`): зарплата, роль, грейд из постов
  для открытого отчёта — ответ проверяется по полям, разметка страницы и правила приоритетнее модели.

## Безопасность

Текст лида передаётся модели как данные (JSON в `user`-сообщении), без инструментов и
без исполнения. Скрытые Unicode-инструкции в постах вырезаются на приёме. Ответ модели —
строгий JSON; всё остальное отбрасывается.
