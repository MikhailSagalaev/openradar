#!/usr/bin/env bash
# ==============================================================================
# Radar Off-Site PostgreSQL Backup
# ==============================================================================
# Снимает pg_dump -Fc, шифрует age-ключом получателя и кладёт в S3-совместимое
# хранилище, которого нет на этом сервере. Локальная копия не сохраняется:
# временный каталог удаляется при любом исходе, поэтому дамп не остаётся на том
# же диске, что и база (pre-deploy-*.dump там уже лежат, но они не переживут
# потерю сервера).
#
# Отличия от scripts/backup.sh (локальные/полу-локальные копии):
#   - AEAD-шифрование обязательно, а не опционально: бакет чужой;
#   - ретеншен считается по датам объектов в бакете, а не по mtime файлов;
#   - приложение не останавливается: скрипт — read-only операция, и на сервере
#     живёт чужой проект.
#
# Коды выхода:
#   0 — дамп загружен и проверен;
#   1 — сбой выполнения (дамп, шифрование, загрузка, ротация);
#   2 — не заданы обязательные переменные или нет нужного инструмента.
#
# Секретов в скрипте нет: ключи приходят только из окружения или из .env.
# ==============================================================================
set -euo pipefail
umask 077

ENV_FILE="${ENV_FILE:-.env}"
LOG_TAG="[Radar Offsite]"

log() { echo "${LOG_TAG} $*"; }
fail() {
  echo "${LOG_TAG} Error: $*" >&2
  exit 1
}
config_error() {
  echo "${LOG_TAG} Error: $*" >&2
  exit 2
}

# 1. Переменные окружения. Ключи читаются по одному, без `source .env`: в файле
#    есть JSON-значения с пробелами (OPENAI_EXTRA_BODY, RADAR_EXTRACT_PROVIDERS),
#    для bash это команда, и при `set -e` скрипт умирал до дампа.
#    В отличие от scripts/backup.sh переменная, уже заданная в окружении, не
#    перетирается значением из .env — так `S3_BUCKET=... bash scripts/...`
#    работает предсказуемо.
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

# 2. Проверка конфигурации до любой работы с базой.
missing=()
for name in S3_ENDPOINT S3_BUCKET S3_ACCESS_KEY S3_SECRET_KEY AGE_RECIPIENT; do
  if [ -z "${!name:-}" ]; then missing+=("$name"); fi
done
if [ "${#missing[@]}" -gt 0 ]; then
  config_error "не заданы переменные: ${missing[*]}
Задайте их в окружении или в ${ENV_FILE}. Полный список — в docs/BACKUP_AND_RESTORE.md, раздел «Бэкап вне сервера»."
fi

POSTGRES_USER="${POSTGRES_USER:-radar}"
POSTGRES_DB="${POSTGRES_DB:-radar}"
CONTAINER_NAME="${PG_CONTAINER:-radar_postgres}"
OFFSITE_PREFIX="${OFFSITE_PREFIX:-radar}"
OFFSITE_KEEP_DAYS="${OFFSITE_KEEP_DAYS:-30}"

case $OFFSITE_KEEP_DAYS in
  '' | *[!0-9]*) config_error "OFFSITE_KEEP_DAYS должен быть числом дней, получено: ${OFFSITE_KEEP_DAYS}" ;;
esac
# 0 отключил бы ротацию молча и бакет рос бы бесконечно — это не то, что нужно.
if [ "$OFFSITE_KEEP_DAYS" -lt 1 ]; then
  config_error "OFFSITE_KEEP_DAYS должен быть >= 1 (получено ${OFFSITE_KEEP_DAYS})."
fi

if ! command -v age >/dev/null 2>&1; then
  config_error "не найден age. Установите: apt-get install age (или https://github.com/FiloSottile/age/releases)."
fi
if ! command -v aws >/dev/null 2>&1; then
  config_error "не найден awscli. Установите: apt-get install awscli (нужна версия 2) или pip install awscli."
fi
if ! command -v sha256sum >/dev/null 2>&1; then
  config_error "не найден sha256sum (пакет coreutils)."
fi

# Учётные данные только в дочерние процессы aws, в командную строку не попадают.
export AWS_ACCESS_KEY_ID="$S3_ACCESS_KEY"
export AWS_SECRET_ACCESS_KEY="$S3_SECRET_KEY"
export AWS_DEFAULT_REGION="${S3_REGION:-us-east-1}"
export AWS_EC2_METADATA_DISABLED=true
export AWS_PAGER=""
export AWS_CLI_AUTO_PROMPT=off

# 3. Временный каталог: единственное место, где дамп существует открытым текстом.
WORKDIR=$(mktemp -d "${TMPDIR:-/tmp}/radar-offsite.XXXXXX")
cleanup() {
  local status=$?
  if [ -n "${WORKDIR:-}" ] && [ -d "$WORKDIR" ]; then rm -rf "$WORKDIR"; fi
  return "$status"
}
trap cleanup EXIT

TIMESTAMP=$(date +"%Y%m%d_%H%M%S")
DUMP_FILE="${WORKDIR}/radar_${TIMESTAMP}.dump"
ENCRYPTED_FILE="${DUMP_FILE}.age"
CHECKSUM_FILE="${ENCRYPTED_FILE}.sha256"
OBJECT_KEY="${OFFSITE_PREFIX}/$(basename "$ENCRYPTED_FILE")"

log "Starting off-site backup of database ${POSTGRES_DB}..."

# 4. Дамп. Источник — контейнер, если он запущен, иначе pg_dump по DATABASE_URL
#    (как в scripts/backup.sh). Без -t: TTY переписывает LF в CRLF и портит
#    бинарный custom-format дамп.
dump_ok() {
  if docker ps --format '{{.Names}}' 2>/dev/null | grep -qx "$CONTAINER_NAME"; then
    # PGOPTIONS: ролевой statement_timeout (120s) не должен убить долгий COPY.
    docker exec -e PGOPTIONS='-c statement_timeout=0' "$CONTAINER_NAME" \
      pg_dump -U "$POSTGRES_USER" -Fc "$POSTGRES_DB" > "$DUMP_FILE"
  elif command -v pg_dump >/dev/null 2>&1 && [ -n "${DATABASE_URL:-}" ]; then
    PGOPTIONS='-c statement_timeout=0' pg_dump -Fc "$DATABASE_URL" > "$DUMP_FILE"
  else
    return 1
  fi
}

if ! docker ps --format '{{.Names}}' 2>/dev/null | grep -qx "$CONTAINER_NAME" \
  && ! { command -v pg_dump >/dev/null 2>&1 && [ -n "${DATABASE_URL:-}" ]; }; then
  config_error "нет источника дампа: контейнер ${CONTAINER_NAME} не запущен, pg_dump и DATABASE_URL недоступны."
fi

if ! dump_ok || [ ! -s "$DUMP_FILE" ]; then
  log "Dump failed, retrying once in 15s (postgres под нагрузкой?)..."
  rm -f "$DUMP_FILE"
  sleep 15
  if ! dump_ok || [ ! -s "$DUMP_FILE" ]; then
    rm -f "$DUMP_FILE"
    fail "pg_dump не удался дважды. Проверьте память postgres и нагрузку; на время тяжёлого дампа можно остановить приложение вручную."
  fi
fi
log "Dump: $(du -h "$DUMP_FILE" | cut -f1)"

# 5. Проверка читаемости архива до шифрования и загрузки: битый дамп в бакете
#    обнаруживается только в момент аварии, поэтому проверяем сразу.
if docker ps --format '{{.Names}}' 2>/dev/null | grep -qx "$CONTAINER_NAME"; then
  docker exec -i "$CONTAINER_NAME" pg_restore --list < "$DUMP_FILE" > /dev/null \
    || fail "pg_restore --list не читает дамп: архив битый."
elif command -v pg_restore >/dev/null 2>&1; then
  pg_restore --list "$DUMP_FILE" > /dev/null \
    || fail "pg_restore --list не читает дамп: архив битый."
else
  log "Warning: pg_restore не найден, читаемость архива не проверена"
fi

# 6. Шифрование. age -r: приватный ключ на сервере не нужен и не хранится.
log "Encrypting with age..."
age -r "$AGE_RECIPIENT" -o "$ENCRYPTED_FILE" "$DUMP_FILE" \
  || fail "age не смог зашифровать дамп (проверьте AGE_RECIPIENT)."
rm -f "$DUMP_FILE"
[ -s "$ENCRYPTED_FILE" ] || fail "зашифрованный файл пуст."

# Контрольная сумма рядом с объектом: restore-check.sh сверяет её после скачивания.
(cd "$WORKDIR" && sha256sum "$(basename "$ENCRYPTED_FILE")" > "$(basename "$CHECKSUM_FILE")")
CHECKSUM=$(awk '{print $1}' "$CHECKSUM_FILE")

# 7. Загрузка. --only-show-errors: в cron лог не должен пухнуть от прогресс-бара.
log "Uploading to ${S3_ENDPOINT} / ${S3_BUCKET}/${OBJECT_KEY}..."
aws s3 cp "$ENCRYPTED_FILE" "s3://${S3_BUCKET}/${OBJECT_KEY}" \
  --endpoint-url "$S3_ENDPOINT" --only-show-errors \
  || fail "загрузка дампа в ${S3_BUCKET} не удалась."
aws s3 cp "$CHECKSUM_FILE" "s3://${S3_BUCKET}/${OBJECT_KEY}.sha256" \
  --endpoint-url "$S3_ENDPOINT" --only-show-errors \
  || fail "загрузка контрольной суммы не удалась."

# Загрузка не считается успешной, пока объект не виден в листинге бакета.
if [ -z "$(aws s3 ls "s3://${S3_BUCKET}/${OBJECT_KEY}" --endpoint-url "$S3_ENDPOINT" 2>/dev/null || true)" ]; then
  fail "объект ${OBJECT_KEY} не найден в бакете после загрузки."
fi
log "Uploaded: s3://${S3_BUCKET}/${OBJECT_KEY} (sha256 ${CHECKSUM})"

# 8. Ротация по датам объектов в бакете: всё старше OFFSITE_KEEP_DAYS удаляется,
#    свежезагруженный объект не трогаем никогда. Формат --output text для
#    list-objects-v2: "ключ<TAB>ISO8601".
log "Rotation: удаляю объекты старше ${OFFSITE_KEEP_DAYS} дней..."
CUTOFF=$(date -d "-${OFFSITE_KEEP_DAYS} days" +%s)
REMOVED=0
while IFS=$'\t' read -r okey odate; do
  [ -n "${okey:-}" ] || continue
  case $okey in
    "${OFFSITE_PREFIX}"/radar_*.dump.age | "${OFFSITE_PREFIX}"/radar_*.dump) ;;
    *) continue ;;
  esac
  [ "$okey" = "$OBJECT_KEY" ] && continue
  oepoch=$(date -d "$odate" +%s 2>/dev/null || echo "")
  [ -n "$oepoch" ] || continue
  if [ "$oepoch" -lt "$CUTOFF" ]; then
    aws s3 rm "s3://${S3_BUCKET}/${okey}" --endpoint-url "$S3_ENDPOINT" --only-show-errors \
      || fail "не удалось удалить устаревший объект ${okey}."
    aws s3 rm "s3://${S3_BUCKET}/${okey}.sha256" --endpoint-url "$S3_ENDPOINT" --only-show-errors >/dev/null 2>&1 || true
    log "Removed: ${okey}"
    REMOVED=$((REMOVED + 1))
  fi
done < <(aws s3api list-objects-v2 \
  --bucket "$S3_BUCKET" --prefix "${OFFSITE_PREFIX}/" \
  --endpoint-url "$S3_ENDPOINT" \
  --query 'Contents[].[Key,LastModified]' --output text 2>/dev/null || true)
log "Rotation done: удалено ${REMOVED}"

log "Off-site backup completed successfully"
