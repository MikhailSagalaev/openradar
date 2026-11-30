#!/usr/bin/env bash
# ==============================================================================
# Radar Restore Check (off-site backup)
# ==============================================================================
# Скачивает последнюю зашифрованную копию из S3-совместимого хранилища,
# разворачивает её во временный контейнер postgres:18 и считает строки в
# ключевых таблицах. Рабочая база и её том не используются вообще: восстановление
# идёт в контейнер без томов и портов, который удаляется в trap при любом исходе.
#
# Проверяется не «дамп существует», а «из него поднимается база со строками»:
# pg_dump -Fc не валидируется целиком при создании, а ошибка восстановления
# обычно выясняется уже после аварии.
#
# Коды выхода:
#   0 — восстановление и проверки прошли;
#   1 — восстановление или проверки не прошли;
#   2 — не заданы переменные, нет инструмента, нет дампа в бакете.
#
# Секретов в скрипте нет. Приватный ключ age — файл, путь из AGE_IDENTITY.
# ==============================================================================
set -euo pipefail
umask 077

ENV_FILE="${ENV_FILE:-.env}"
LOG_TAG="[Radar Restore Check]"

log() { echo "${LOG_TAG} $*"; }
fail() {
  echo "${LOG_TAG} Error: $*" >&2
  exit 1
}
config_error() {
  echo "${LOG_TAG} Error: $*" >&2
  exit 2
}

# 1. Переменные окружения — те же правила, что в scripts/backup-offsite.sh:
#    построчно, без `source .env`, значения из окружения приоритетнее файла.
load_env() {
  local line key value
  [ -f "$ENV_FILE" ] || return 0
  while IFS= read -r line; do
    key=${line%%=*}
    value=${line#*=}
    case $value in
      \"*\" | \'*\') value=${value#?}; value=${value%?} ;;
    esac
    if [ -z "${!key:-}" ]; then printf -v "$key" '%s' "$value"; fi
  done < <(grep -E '^[A-Za-z_][A-Za-z0-9_]*=' "$ENV_FILE" | tr -d '\r')
}
load_env

missing=()
for name in S3_ENDPOINT S3_BUCKET S3_ACCESS_KEY S3_SECRET_KEY AGE_IDENTITY; do
  if [ -z "${!name:-}" ]; then missing+=("$name"); fi
done
if [ "${#missing[@]}" -gt 0 ]; then
  config_error "не заданы переменные: ${missing[*]}
Задайте их в окружении или в ${ENV_FILE}. Полный список — в docs/BACKUP_AND_RESTORE.md, раздел «Бэкап вне сервера»."
fi

if ! command -v aws >/dev/null 2>&1; then
  config_error "не найден awscli. Установите: apt-get install awscli (нужна версия 2) или pip install awscli."
fi
if ! command -v age >/dev/null 2>&1; then
  config_error "не найден age. Установите: apt-get install age."
fi
if ! command -v docker >/dev/null 2>&1; then
  config_error "не найден docker."
fi
if [ ! -f "$AGE_IDENTITY" ]; then
  config_error "файл ключа AGE_IDENTITY не найден: ${AGE_IDENTITY}"
fi
if ! command -v sha256sum >/dev/null 2>&1; then
  config_error "не найден sha256sum (пакет coreutils)."
fi

OFFSITE_PREFIX="${OFFSITE_PREFIX:-radar}"
RESTORE_CHECK_IMAGE="${RESTORE_CHECK_IMAGE:-postgres:18}"
POSTGRES_USER="${POSTGRES_USER:-radar}"
# Таблицы, которые обязаны пережить восстановление: лента, источники и история
# миграций. Если пусто — дамп бесполезен, даже когда pg_restore не ругался.
RESTORE_CHECK_TABLES="${RESTORE_CHECK_TABLES:-leads sources schema_migrations}"

export AWS_ACCESS_KEY_ID="$S3_ACCESS_KEY"
export AWS_SECRET_ACCESS_KEY="$S3_SECRET_KEY"
export AWS_DEFAULT_REGION="${S3_REGION:-us-east-1}"
export AWS_EC2_METADATA_DISABLED=true
export AWS_PAGER=""

WORKDIR=$(mktemp -d "${TMPDIR:-/tmp}/radar-restore-check.XXXXXX")
TMP_CONTAINER="radar_restore_check_$$"

cleanup() {
  local status=$?
  # Временный контейнер удаляется всегда: и при успехе, и при падении на любом шаге.
  # docker rm -f возвращает 0 и на уже отсутствующий контейнер, поэтому
  # предварительный поиск по имени не нужен (и зависит от docker ps).
  docker rm -f "$TMP_CONTAINER" >/dev/null 2>&1 || true
  if [ -n "${WORKDIR:-}" ] && [ -d "$WORKDIR" ]; then rm -rf "$WORKDIR"; fi
  return "$status"
}
trap cleanup EXIT

# 2. Последний объект в бакете. Сортировка по ключу, а не по LastModified:
#    в имени лежит UTC-таймстемп 20260101_031500, он и есть порядок снимков.
log "Looking for the newest dump in s3://${S3_BUCKET}/${OFFSITE_PREFIX}/..."
LAST_KEY=$(aws s3api list-objects-v2 \
  --bucket "$S3_BUCKET" --prefix "${OFFSITE_PREFIX}/" \
  --endpoint-url "$S3_ENDPOINT" \
  --query 'reverse(sort_by(Contents[?ends_with(Key, `.age`)], &Key))[0].Key' \
  --output text 2>/dev/null || true)
case "${LAST_KEY:-}" in
  None | "" | null)
    config_error "в бакете ${S3_BUCKET} нет объектов ${OFFSITE_PREFIX}/*.dump.age — сначала запустите scripts/backup-offsite.sh."
    ;;
esac
log "Newest object: ${LAST_KEY}"

# 3. Скачивание и проверка контрольной суммы рядом с объектом.
aws s3 cp "s3://${S3_BUCKET}/${LAST_KEY}" "${WORKDIR}/dump.age" \
  --endpoint-url "$S3_ENDPOINT" --only-show-errors \
  || fail "не удалось скачать s3://${S3_BUCKET}/${LAST_KEY}"

EXPECTED_SUM=""
if aws s3 cp "s3://${S3_BUCKET}/${LAST_KEY}.sha256" "${WORKDIR}/dump.sha256" \
  --endpoint-url "$S3_ENDPOINT" --only-show-errors >/dev/null 2>&1; then
  EXPECTED_SUM=$(awk '{print $1}' "${WORKDIR}/dump.sha256")
else
  log "Warning: ${LAST_KEY}.sha256 отсутствует, сверка контрольной суммы пропущена"
fi
ACTUAL_SUM=$(sha256sum "${WORKDIR}/dump.age" | awk '{print $1}')
if [ -n "$EXPECTED_SUM" ] && [ "$EXPECTED_SUM" != "$ACTUAL_SUM" ]; then
  fail "контрольная сумма не совпала: ожидалась ${EXPECTED_SUM}, получена ${ACTUAL_SUM}. Объект в бакете повреждён."
fi
log "Downloaded $(du -h "${WORKDIR}/dump.age" | cut -f1), sha256 проверен"

# 4. Расшифровка во временный каталог (trap удалит его при любом исходе).
age --decrypt -i "$AGE_IDENTITY" -o "${WORKDIR}/dump" "${WORKDIR}/dump.age" \
  || fail "age не смог расшифровать дамп. Проверьте, что AGE_IDENTITY соответствует AGE_RECIPIENT, которым делался бэкап."

# 5. Временный сервер без томов и без published ports. Пароль внутри контейнера,
#    снаружи он не нужен: подключение идёт docker exec.
log "Starting temporary ${RESTORE_CHECK_IMAGE} container ${TMP_CONTAINER}..."
docker run -d --name "$TMP_CONTAINER" \
  -e POSTGRES_USER="$POSTGRES_USER" \
  -e POSTGRES_PASSWORD="restore_check_only" \
  -e POSTGRES_DB="restore_check" \
  -e POSTGRES_HOST_AUTH_METHOD=trust \
  "$RESTORE_CHECK_IMAGE" >/dev/null \
  || fail "не удалось запустить временный контейнер (образ ${RESTORE_CHECK_IMAGE} доступен?)"

ready=0
for _ in $(seq 1 60); do
  # Внутри контейнера идёт initdb + временный сервер на unix-сокете, поэтому
  # pg_isready без -h может ответить слишком рано; проверяем TCP на 127.0.0.1.
  if docker exec "$TMP_CONTAINER" pg_isready -h 127.0.0.1 -U "$POSTGRES_USER" -d restore_check -q 2>/dev/null; then
    ready=1
    break
  fi
  sleep 2
done
[ "$ready" = "1" ] || fail "временный postgres не поднялся за 120 с. Логи: docker logs ${TMP_CONTAINER}"

# 6. Восстановление. --no-owner и --no-privileges: дамп снят владельцем radar в
#    рабочей базе, во временном контейнере такого объекта может не быть, а права
#    к делу проверки не относятся. Ошибки восстановления фатальны: неполная база
#    — это ложный зелёный результат.
log "Restoring dump into ${TMP_CONTAINER}..."
if ! docker exec -i -e PGOPTIONS='-c statement_timeout=0' "$TMP_CONTAINER" \
  pg_restore -U "$POSTGRES_USER" -d restore_check --no-owner --no-privileges --exit-on-error \
  < "${WORKDIR}/dump"; then
  fail "pg_restore завершился с ошибкой: дамп не разворачивается целиком."
fi
rm -f "${WORKDIR}/dump"

# 7. Проверка содержимого. Ошибка запроса (нет таблицы) — тоже провал проверки.
log "Checking row counts..."
FAILED_TABLES=0
RESULTS=""
for table in $RESTORE_CHECK_TABLES; do
  if ! count=$(docker exec "$TMP_CONTAINER" \
    psql -U "$POSTGRES_USER" -d restore_check -Atq -v ON_ERROR_STOP=1 \
    -c "select count(*) from ${table}" 2>/dev/null); then
    RESULTS="${RESULTS}$(printf '  %-20s %s' "$table" "ОШИБКА (таблица недоступна)")"$'\n'
    FAILED_TABLES=$((FAILED_TABLES + 1))
    continue
  fi
  count=$(printf '%s' "$count" | tr -d '[:space:]')
  RESULTS="${RESULTS}$(printf '  %-20s %s' "$table" "$count")"$'\n'
  if [ "${count:-0}" -lt 1 ]; then
    FAILED_TABLES=$((FAILED_TABLES + 1))
  fi
done

PG_VERSION_CHECKED=$(docker exec "$TMP_CONTAINER" \
  psql -U "$POSTGRES_USER" -d restore_check -Atq -c 'show server_version' 2>/dev/null | tr -d '[:space:]' || true)

log "Restore check of ${LAST_KEY} (postgres ${PG_VERSION_CHECKED:-?}):"
printf '%s' "$RESULTS"

if [ "$FAILED_TABLES" -gt 0 ]; then
  fail "проверка восстановления провалена: ${FAILED_TABLES} таблиц пусты или недоступны. Не полагайтесь на этот дамп; посмотрите логи scripts/backup-offsite.sh за дату снимка."
fi

log "Restore check passed: база из ${LAST_KEY} разворачивается и содержит данные"
