# Резервное копирование и восстановление Radar

## Автоматическое резервное копирование

Скрипт `scripts/backup.sh` выполняет:
1. Создание бинарного дампа `pg_dump -Fc` из контейнера `radar_postgres`. Если дамп при работающем приложении срывается (тяжёлый BM25-поиск + `pg_dump` могут пробить лимит памяти postgres, и OOM-killer убивает бэкенд), скрипт останавливает приложение, повторяет дамп и в любом случае запускает приложение обратно.
2. Опциональное асимметричное шифрование с помощью `age` открытым ключом `BACKUP_AGE_RECIPIENT`.
3. Опциональную загрузку в S3-совместимое объектное хранилище (MinIO, Timeweb Cloud S3, Yandex Object Storage).
4. Ротацию: остаются `BACKUP_KEEP` свежих дампов (по умолчанию 4) и ничего старше `BACKUP_KEEP_DAYS` дней (по умолчанию 30). Pre-deploy дампы `deploy-server.sh` ротируются отдельно: 3 свежих, не старше 14 дней.

### Настройка cron

Дамп тяжёлой базы нагружает postgres, поэтому ежедневный бэкап не обязателен: для хаба с постоянно пополняемой лентой достаточно двух раз в неделю (перед каждым деплоем `deploy-server.sh` снимает отдельный pre-deploy дамп). Добавьте задание в crontab (`crontab -e`), например понедельник и четверг в 03:15. Замените `/opt/radar` на каталог, где реально живёт compose-проект (`docker inspect radar_app --format '{{index .Config.Labels "com.docker.compose.project.working_dir"}}'`):

```cron
15 3 * * 1,4 cd /opt/radar && bash scripts/backup.sh >> /var/log/radar-backup.log 2>&1
```

---

## Переход на новую major-версию PostgreSQL

Новая major-версия не открывает данные старой, поэтому данные переносятся дампом.
`scripts/pg-upgrade.sh` сравнивает версию запущенного `radar_postgres` с образом в
`docker-compose.yml` и, если в compose новее:

1. останавливает приложение и снимает `pg_dump -Fc` со старого сервера в `backups/pg<старая>-to-pg<новая>-*.dump`;
2. поднимает новый сервер на новом томе (`radar_pgdata18` для 18) и восстанавливает дамп;
3. сверяет версию и число лидов, а старый том (`radar_pgdata`) не трогает — он нужен для отката.

`deploy-server.sh` запускает скрипт на каждом деплое; когда версии совпадают, он ничего не делает.
Без `deploy-server.sh` запустите его один раз сами, **пока старый контейнер ещё работает**:

```bash
bash scripts/pg-upgrade.sh
docker compose up -d
```

Откат: верните в `docker-compose.yml` прежний образ и том `radar_pgdata:/var/lib/postgresql/data`
и пересоздайте контейнер `postgres`. Старый том можно удалить (`docker volume rm <проект>_radar_pgdata`),
когда новая версия поработала и свежий бэкап снят.

---

## Бэкап вне сервера

`scripts/backup.sh` пишет дампы на тот же диск, что и базу (`data/backups`), а
`deploy-server.sh` складывает `pre-deploy-*.dump` в `backups/` рядом с проектом.
**Потеря сервера или диска забирает и базу, и все копии.** Поэтому нужна хотя бы одна
копия, физически лежащая в другом месте — `scripts/backup-offsite.sh`.

Что делает скрипт:

1. Снимает `pg_dump -Fc` из контейнера `radar_postgres` (если он не запущен — по `DATABASE_URL`), как `backup.sh`. Приложение не останавливается. Повтор — один раз, через 15 с.
2. Проверяет читаемость архива через `pg_restore --list` до шифрования: битый дамп дешевле обнаружить сейчас, чем в момент аварии.
3. Шифрует `age` открытым ключом `AGE_RECIPIENT`. Шифрование здесь **обязательно**, а не опционально: бакет — чужое хранилище, и приватного ключа на сервере нет.
4. Кладёт в S3-совместимое хранилище через `awscli` (v2): саму копию и рядом `<объект>.sha256`. Загрузка подтверждается повторным листингом объекта.
5. Удаляет всё старше `OFFSITE_KEEP_DAYS` дней по дате объекта в бакете. Свежий объект не удаляется никогда.
6. Локальную копию **не оставляет**: открытый дамп живёт только во временном каталоге, который удаляется при любом исходе (`trap ... EXIT`).

### Переменные

Секретов в скриптах нет — всё приходит из окружения или из `.env` в каталоге запуска.
Переменная, уже заданная в окружении, приоритетнее значения из `.env`.

| Переменная | Обязательна | Назначение |
| --- | --- | --- |
| `S3_ENDPOINT` | да | Endpoint S3-совместимого хранилища, например `https://s3.twcstorage.ru` |
| `S3_BUCKET` | да | Бакет, куда кладутся копии |
| `S3_ACCESS_KEY` | да | Access key (уходит в `AWS_ACCESS_KEY_ID`, не в командную строку) |
| `S3_SECRET_KEY` | да | Secret key (уходит в `AWS_SECRET_ACCESS_KEY`) |
| `AGE_RECIPIENT` | да | Публичный ключ `age1…`, на который шифруются копии |
| `AGE_IDENTITY` | для `restore-check.sh` | Путь к приватному ключу `age` (`~/.age/radar.txt`) |
| `S3_REGION` | нет | Регион для подписи запросов, по умолчанию `us-east-1` |
| `OFFSITE_PREFIX` | нет | Префикс объектов в бакете, по умолчанию `radar` |
| `OFFSITE_KEEP_DAYS` | нет | Ретеншен в днях, по умолчанию `30`; значение меньше 1 — ошибка конфигурации |
| `ENV_FILE` | нет | Путь к файлу переменных, по умолчанию `.env` |
| `POSTGRES_USER`, `POSTGRES_DB`, `PG_CONTAINER` | нет | Как в `backup.sh`: `radar`, `radar`, `radar_postgres` |

Коды выхода: `0` — успех, `1` — сбой дампа/шифрования/загрузки/ротации,
`2` — не заданы переменные или нет нужного инструмента. В cron это различие важно:
`2` означает «бэкапы не настроены», и его видно без чтения лога.

### Первичная настройка

```bash
# 1. Ключ шифрования. Приватный ключ НЕ хранится на сервере: он нужен только
#    при восстановлении и лежит у того, кто сможет поднять базу.
age-keygen -o ~/.age/radar.txt          # на рабочей машине, не на сервере
# public key: age1...                   <- это AGE_RECIPIENT
# (либо готовый ключ: echo "$RADAR_AGE_RECIPIENT" | age-keygen -y)

# 2. Инструменты на сервере
apt-get install -y age awscli           # или бинарник awscli v2 из AWS
# 3. Переменные — в .env (файл уже в .gitignore) или в отдельный файл 600
cat >> .env <<'EOF'
S3_ENDPOINT=https://s3.twcstorage.ru
S3_BUCKET=radar-offsite
S3_ACCESS_KEY=...            # ключ с правами ТОЛЬКО на этот бакет
S3_SECRET_KEY=...
AGE_RECIPIENT=age1...
OFFSITE_KEEP_DAYS=30
EOF

# 4. Проверка вручную, до cron
bash scripts/backup-offsite.sh
```

### cron

Копия стоит дешевле, чем локальная (нет нагрузки на диск), поэтому её можно делать
чаще локальной: ежедневно ночью, когда лента не пополняется. Замените `/opt/radar`
на каталог compose-проекта:

```cron
# Бэкап вне сервера — каждый день в 03:40 (logrotate держит лог)
40 3 * * * cd /opt/radar && bash scripts/backup-offsite.sh >> /var/log/radar-backup-offsite.log 2>&1

# Проверка восстановления — раз в неделю, в понедельник в 05:10
10 5 * * 1 cd /opt/radar && AGE_IDENTITY=/root/.age/radar.txt RESTORE_CHECK_TABLES="leads sources schema_migrations" bash scripts/restore-check.sh >> /var/log/radar-restore-check.log 2>&1
```

Молчаливый успех — плохой сигнал: если cron-задание падает с кодом `2`, никто не
узнает. Повесьте проверку лога на существующий мониторинг (`/health` уже есть):
например, `grep -q 'completed successfully' /var/log/radar-backup-offsite.log`
за последние сутки, иначе алерт в Telegram.

### Проверка восстановления

`scripts/restore-check.sh` проверяет не «объект есть», а «из него поднимается база»:

1. Находит самый свежий `*.dump.age` в бакете (по имени — в нём UTC-таймстемп).
2. Скачивает объект и сверяет `sha256` с сохранённой рядом суммой (если файла нет — предупреждение).
3. Расшифровывает `age` ключом `AGE_IDENTITY` во временный каталог.
4. Поднимает временный контейнер `postgres:18` **без томов и без опубликованных портов** и разворачивает дамп (`--no-owner --no-privileges --exit-on-error`).
5. Считает `count(*)` в `leads`, `sources`, `schema_migrations` (список меняется через `RESTORE_CHECK_TABLES`) и печатает таблицу; пустая таблица или ошибка запроса — провал проверки.
6. Удаляет контейнер и временные файлы всегда — и при успехе, и при падении (`trap ... EXIT`).

Рабочая база и её том не используются вообще: восстановление идёт в отдельный
контейнер, все подключения — через `docker exec`. Образ по умолчанию `postgres:18`;
`RESTORE_CHECK_IMAGE` меняет его, если дамп снят с другой major-версии.

```bash
AGE_IDENTITY=~/.age/radar.txt bash scripts/restore-check.sh
# [Radar Restore Check] Restore check of radar/radar_20261130_034000.dump.age (postgres 18.1):
#   leads                42000
#   sources              812
#   schema_migrations    47
# [Radar Restore Check] Restore check passed
```

Ограничение: расширения `pg_search`, `pgvector`, `pg_trgm` в этом образе
отсутствуют. Проверяется, что данные и схема разворачиваются и таблицы не пусты;
BM25-индексы и векторные колонки проверяйте отдельно на копии рабочего образа
(`RESTORE_CHECK_IMAGE=paradedb/paradedb:0.26.5-pg18`).

### Восстановление при потере сервера

Нужны: новый сервер с Docker, бакет (доступ на чтение) и **приватный ключ `age`**.
Без ключа копии не расшифровать — храните его не на том же сервере и не только
в одном месте.

```bash
# 1. Код и окружение на новом сервере
git clone <repo> /opt/radar && cd /opt/radar
cp .env.example .env    # POSTGRES_PASSWORD, DATABASE_URL, ключи источников
docker compose up -d postgres

# 2. Самый свежий дамп
export AWS_ACCESS_KEY_ID=... AWS_SECRET_ACCESS_KEY=...
aws s3 ls s3://radar-offsite/radar/ --endpoint-url https://s3.twcstorage.ru | sort | tail -3
KEY=$(aws s3api list-objects-v2 --bucket radar-offsite --prefix radar/ \
  --endpoint-url https://s3.twcstorage.ru \
  --query 'reverse(sort_by(Contents[?ends_with(Key, `.age`)], &Key))[0].Key' --output text)
aws s3 cp "s3://radar-offsite/$KEY" ./restore.dump.age --endpoint-url https://s3.twcstorage.ru

# 3. Расшифровка и восстановление. Хост-порт postgres в compose — 127.0.0.1:5434.
age --decrypt -i ~/.age/radar.txt -o restore.dump restore.dump.age
docker compose stop radar
docker exec -i radar_postgres pg_restore -U radar -d radar --clean --if-exists \
  --no-owner --no-privileges < restore.dump

# 4. Расширения и индексы: дамп восстанавливает то, что было в базе, но pg_search
#    в новом контейнере того же образа выключен через shared_preload_libraries —
#    после старта проверьте, что приложение отвечает и поиск работает.
docker compose start radar
curl -fsS http://127.0.0.1:8787/health

# 5. Сверка и новое шифрование
docker exec -it radar_postgres psql -U radar -d radar -c 'select count(*) from leads'
rm -f restore.dump   # открытый дамп на сервере не оставляем
```

Дальше — сразу `bash scripts/backup-offsite.sh` в новый бакет и
`bash scripts/restore-check.sh`: пока свежая копия не загружена и не проверена,
восстановленной базе нечего противопоставить следующей аварии.

### Что копия не покрывает

- `backups/pre-deploy-*.dump` и `data/backups/*.dump` в бакет не попадают: они остаются на диске сервера.
- `.env` и ключи источников не входят в дамп базы. Держите их отдельно в менеджере секретов — без них база восстановится, но приложение не поднимется.
- Файлы вне PostgreSQL (если появятся) нужны отдельным каталогом.

---

## Восстановление из резервной копии

### 1. Расшифровка (если использовалось шифрование age)

```bash
age --decrypt -i ~/.age/key.txt radar_20261023_030000.dump.age > radar_restore.dump
```

### 2. Восстановление в PostgreSQL

```bash
# Остановите приложение во избежание конфликтов
docker compose stop radar

# Восстановите схему и данные
docker exec -i radar_postgres pg_restore -U radar -d radar --clean --if-exists < radar_restore.dump

# Запустите приложение
docker compose start radar
```
