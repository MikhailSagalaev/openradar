# openradar

<p align="right"><b>English</b> · <a href="README.ru.md">Русский</a> · <a href="README.zh-CN.md">简体中文</a></p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/logo-white.png">
    <source media="(prefers-color-scheme: light)" srcset="assets/logo-black.png">
    <img alt="openradar" src="assets/logo-black.png" width="360">
  </picture>
</p>

<p align="center">
  <a href="https://openradar.fun"><img src="https://img.shields.io/badge/live-openradar.fun-10b981.svg" alt="Live hub: openradar.fun"></a>
  <a href="docs/stories.json"><img src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fraw.githubusercontent.com%2FMikhailSagalaev%2Fopenradar%2Fmain%2Fdocs%2Fstories.json&query=%24.count&label=%F0%9F%8E%89%20found%20work%20through%20openradar&suffix=%20on%20the%20record&color=2ea44f" alt="Stories of work found through openradar"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPLv3-blue.svg" alt="License: AGPL v3"></a>
  <a href="docs/PROTOCOL.md"><img src="https://img.shields.io/badge/protocol-radar%2F2-purple.svg" alt="Protocol: radar/2"></a>
  <a href="https://glama.ai/mcp/servers/MikhailSagalaev/openradar"><img src="https://glama.ai/mcp/servers/MikhailSagalaev/openradar/badges/score.svg" alt="MikhailSagalaev/openradar MCP server"></a>
</p>

openradar is an open base of job vacancies and freelance orders in IT, digital and creative industries. Parsers, nodes and people add posts from boards, career sites, RSS feeds, Telegram channels and email alerts; the hub merges duplicates and keeps one clean feed.

**Scale, last 30 days (2 Nov – 2 Dec 2026):** 298,151 posts ingested, 109,819 vacancies, 11,137 freelance orders, 38,255 companies. IT and digital are 36.7% of the last 7 days. Numbers come from the live feed itself: [openradar.fun/research](https://openradar.fun/research).

Job seekers should not have to pay for subscriptions to parsers or for responding to a vacancy. openradar has no paid tier: the contacts are in the post, and you write to the client directly. Anyone can run their own copy.

**Live hub:** [openradar.fun](https://openradar.fun) · **Want to help?** Start with [CONTRIBUTING.md](CONTRIBUTING.md): one board, one adapter, one pull request.

<p align="center">
  <a href="https://openradar.fun"><img alt="The openradar.fun feed" src="docs/screenshots/hub-en.png" width="800"></a>
</p>

## What it does

- **One feed for IT, digital & creative work.** FL.ru, Kwork, Freelancehunt, Habr Career, hh.ru, Работа России, We Work Remotely, Jobicy, RemoteOK and Telegram channels (public ones as they are, private ones and chats through your own account): software, data/AI, product, design, video, content, digital marketing and gamedev. A post seen on two boards is one lead.
- **Search, filters and a rating.** Budget from, skill, remote only, language. The feed opens with the best recent leads first (rating, fading with age); newest or highest budget are one click away. Each lead gets a 0-100 rating from its pay, skills, detail and a direct contact. A vacancy whose pay is far below the usual for its role shows «check the salary» instead of the number.
- **Browser extension.** Sign in with GitHub once, then add a vacancy or an order from any site in one click; it also shows what similar work usually pays and whether the pay on the page is below, within or above it. Includes 1-click **X-Ray Direct Outreach** to locate engineering leads and hiring managers across LinkedIn, Telegram, Habr and GitHub.
- **Votes and submissions.** Signed-in users mark leads as useful, junk, scam or closed, and add posts by link.
- **Market research.** [openradar.fun/research](https://openradar.fun/research): pay in vacancies and order budgets by role, grade, language, city and skill, with medians, quartiles and sample sizes. Monthly reports are frozen so they can be cited; the data is open under CC BY 4.0 (CSV and JSON). How it is counted: [methodology](https://openradar.fun/research/methodology).
- **Connect an agent in one line:** `claude mcp add --transport http openradar https://openradar.fun/mcp` (or `gemini extensions install https://github.com/MikhailSagalaev/openradar`). Cursor: [one-click install](cursor://anysphere.cursor-deeplink/mcp/install?name=openradar&config=eyJ1cmwiOiJodHRwczovL29wZW5yYWRhci5mdW4vbWNwIn0=). OpenCode, VS Code, Codex, Qwen Code and Kimi CLI: [docs/MCP.md](docs/MCP.md).
- **RSS for any query**, an HTTP API and an MCP server over the same feed (including `xray_generate_dorks` for AI agent sourcing).
- **Your own node.** Run it at home or on a server, connect your sources, filters and notifications (Telegram, webhook). Nothing leaves the node unless you share a source.

## The network

Nodes and parsers can send their posts to the shared hub. Every post is signed with the participant's key. The hub merges the same post seen in different places, credits whoever saw it first, and lowers the weight of junk and scam by the votes and the rating of the participants who reported it.

People who send leads see the feed earlier:

| Tier | How | Delay | Contacts |
| --- | --- | --- | --- |
| Guest | not signed in | 12 h | hidden |
| Member | GitHub sign-in, or rating 1+ | 3 h | shown |
| Active | rating 10+ over 30 days | 30 min | shown |
| Core | rating 50+, or moderator | none | shown |

Rating comes from confirmed leads you saw first (×1.5 for private channels and for a 6-hour exclusive), confirmations and signals that matched the outcome; leads hidden as junk or scam cost points. Details: [docs/PROTOCOL.md](docs/PROTOCOL.md).

## Quick start

Node.js 22.19+ (the image and CI use 24 LTS) and pnpm 12+:

```bash
git clone https://github.com/MikhailSagalaev/openradar.git
cd openradar
pnpm install
pnpm dev serve
```

`serve` prints a one-off admin token. Open `http://127.0.0.1:8787`, sign in with it, go to **Источники** → **Каталог площадок** and connect boards one by one or all at once (**Подключить все**): they are polled right away and the first leads appear within seconds.

Without `DATABASE_URL` the node keeps everything in memory. For a persistent node, use PostgreSQL 18 through Docker:

```bash
pnpm init:env           # writes .env with fresh random secrets
docker compose run --rm radar migrate
docker compose up -d
```

`pnpm init:env` never overwrites an existing `.env`. If you copy `.env.example` by hand instead, replace its secrets: `docker compose` refuses to start with the example ones.

## Connecting a parser

Any script (a Telethon reader for private channels, a Playwright scraper, a cron job) can send posts to a node:

```bash
pnpm dev source add --kind webhook --title "My parser"   # prints the source id and token
python my_parser.py | pnpm dev push --source <id>        # NDJSON, one post per line
# or over HTTP: POST /api/v2/ingest/<id> with the header x-radar-token
```

Or straight to the hub with the Python SDK (standard library only, Telethon and Pyrogram helpers included):

```bash
pip install "git+https://github.com/MikhailSagalaev/openradar#subdirectory=sdk/python"
```

```python
import os
from openradar import HubClient, Key

hub = HubClient("https://openradar.fun", Key.from_string(os.environ["RADAR_KEY"]))
hub.observe([{"source": {"platform": "telegram", "channel": "-1001234567890", "visibility": "private", "message_id": "48213"},
              "text": "Ищем React-разработчика..."}])
```

`RADAR_KEY` is your participant key (`pnpm dev key`); your rating is bound to it. The TypeScript package exports the same `HubClient` and `NodeClient`.

## Documentation

Full index of all 29 guides: **[docs/README.md](docs/README.md)**.

| Document | Contents |
| --- | --- |
| [GETTING_STARTED_EN.md](docs/GETTING_STARTED_EN.md) | 9 step-by-step scenarios: reading the hub, running a node, a server, a parser, sharing with the hub |
| [MCP.md](docs/MCP.md) | Connecting AI agents (Claude, Cursor, Gemini CLI, VS Code, Codex) to `/mcp` |
| [SIGNALS.md](docs/SIGNALS.md) | Saved searches with Telegram & HMAC webhook delivery |
| [PROTOCOL.md](docs/PROTOCOL.md) | `radar/2`: observations, BIP-340 signatures, deduplication, tiers, rating, moderation |
| [ARCHITECTURE.md](docs/ARCHITECTURE.md) | The node pipeline, lead scoring (0–100), data model, HTTP routes |
| [PARADEDB.md](docs/PARADEDB.md) | High-performance BM25 search with ParadeDB (`pg_search` / Tantivy) |
| [QUALITY.md](docs/QUALITY.md) | Feed quality rules, spam filtering, and role vs. tech skill extraction |
| [DECISIONS.md](docs/DECISIONS.md) | Cascade classifier (direction, workplace arrangement, seniority grade) and human review |
| [RESEARCH_METHODOLOGY.md](docs/RESEARCH_METHODOLOGY.md) | How the `/research` market pay percentiles and role reports are computed (CC BY 4.0) |
| [PLUGINS.md](docs/PLUGINS.md) | Writing a source or sink adapter (`pnpm new:connector`) |
| [EXTENSION.md](docs/EXTENSION.md) | The browser extension, 1-click capture, market pay check, and X-Ray search |
| [JOBSPY_EXPORT.md](docs/JOBSPY_EXPORT.md) | JobSpy-compatible CSV export (`--source`, `--type`, `--since`) for pandas pipelines |
| [LOCAL_LLM.md](docs/LOCAL_LLM.md) | Running the classifier and fact extractor on Ollama, LM Studio, or Groq |
| [BACKUP_AND_RESTORE.md](docs/BACKUP_AND_RESTORE.md) | Database backups and restore |
| [ROADMAP.md](docs/ROADMAP.md) | Directions, epics, and v1.0 criteria |
| [BRAND.md](docs/BRAND.md) | Logo and naming guidelines |
| [integrations/](integrations/README.md) | Ready-to-import n8n workflows (Google Sheets, Slack) |
| [sdk/python](sdk/python/README.md) | Zero-dependency Python SDK (`HubClient`, `NodeClient`, Telethon/Pyrogram helpers) |
| [AGENTS.md](AGENTS.md) | Engineering guide & invariants for AI coding agents and contributors |

## Contributing

New boards are the most useful contribution: one adapter, one fixture, one test; `pnpm new:connector` writes the skeleton. See [CONTRIBUTING.md](CONTRIBUTING.md) and the [code of conduct](CODE_OF_CONDUCT.md). Good first issues: the [`good first issue` label](https://github.com/MikhailSagalaev/openradar/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22). Report vulnerabilities privately: [SECURITY.md](SECURITY.md).

⭐ If openradar helped you find work or data, a star helps the next person find it.

## License

AGPL-3.0. See [LICENSE](LICENSE).
