# MCP-каталоги: где openradar уже есть и что осталось

Дата: 2026-12-03. Проверено запросами к API каталогов.

## Уже опубликовано

**Официальный реестр MCP** (`registry.modelcontextprotocol.io`) — есть.
- Имя: `io.github.MikhailSagalaev/openradar`
- Актуальная версия: **0.90.6**, опубликована 2026-12-03T18:34:39Z (вместе с релизом)
- 30 исторических версий начиная с 0.25.1 (2026-10-29)
- Remote: `https://openradar.fun/mcp` (streamable-http), auth не требуется
- Значит, публикация настроена: `server.json` + CI/ручной publish. Ничего делать не надо.

## Что ещё не сделано

### 1. Smithery (`smithery.ai`)
Каталог MCP-серверов с наибольшим охватом клиентов (Claude Desktop, Cursor,
Windsurf через один маркетплейс). Публикация — через `smithery` CLI или
веб-форму с привязкой GitHub-репозитория.

Текст заявки:

> **Название:** openradar
> **Описание:** Open base of job vacancies and freelance orders from Russian and
> international boards and Telegram. 11 tools: search_leads,
> get_lead_details, estimate_compensation, get_market_analytics,
> get_research_report, xray_generate_dorks, save_search, submit_lead, vote_lead.
> **Transport:** streamable-http
> **URL:** https://openradar.fun/mcp
> **Лицензия:** AGPL-3.0
> **Репозиторий:** https://github.com/MikhailSagalaev/openradar
> **Особенность:** компенсационная аналитика по 400 тыс. реальных объявлений
> плюс открытый научный датасет (CC BY 4.0) — редкое сочетание для MCP-сервера.

### 2. Glama (`glama.ai/mcp/servers`)
Индексирует GitHub-репозитории с MCP-серверами. Добавление — PR или форма.
Приоритет: средний, но бесплатный.

### 3. mcp.so
Агрегатор, принимает заявки через форму с GitHub-URL.

### 4. Awesome MCP Servers (`punkpeye/awesome-mcp-servers`)
README-список, PR. Категория «Job Search» или «Data». Одна строка:

```
- [openradar](https://github.com/MikhailSagalaev/openradar) — Job vacancies and
  freelance orders from 640+ boards and Telegram channels, with salary analytics
  and an open research dataset (CC BY 4.0).
```

### 5. Cursor Directory / MCP Directory
Принимают streamable-http серверы без установки. Форма на сайте.

## Проверено и не требует действий

- `/llms.txt` — есть, 8.9 КБ, ссылается на MCP и skill.md.
- `/skill.md` — отдаёт 200, готовые скиллы и команда подключения к MCP.
- `/mcp/server-card` — полный манифест с 11 инструментами и их описаниями.
- `/openapi.json` — OpenAPI 3.1.
- `/robots.txt` — AI-ботов не блокирует.

## Следующий шаг

Smithery и mcp.so — формы с регистрацией вручную. Их делает владелец
репозитория: без браузерной сессии через его GitHub-аккаунт подать нельзя.
Готовые тексты выше — вставить целиком.
