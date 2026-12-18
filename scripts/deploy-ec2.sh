#!/usr/bin/env bash
# Safe deploy of an already-extracted release tree onto the EC2 demo host.
#
#   scripts/deploy-ec2.sh <staging-dir> [source-label]
#
# Runs ON the host (ubuntu@devindemos.com). Both source repos' "Deploy to EC2"
# workflows and the manual playbook deploy go through this script, so a deploy
# from either repo is:
#
#   - serialized      flock on $APP_DIR/.deploy.lock
#   - reversible      .env + the live tree are saved to $APP_DIR/releases/<ts>*
#                     and restored automatically if health/smoke fails
#   - a mirror        every top-level entry present in the staging tree is
#                     rsync'd with --delete, so retired files really go away
#   - additive for    app/routes/verticals, app/public/verticals,
#     verticals       app/services/verticals and config/customers are never
#                     deleted from the host: a demo added by the other repo
#                     keeps working until the sync PR lands here
#   - host-preserving .env*, .ssh, certbot/, docker-compose.override.yml,
#                     archive/, releases/ and anything else not in the staging
#                     tree are untouched
#   - verified        /health, every vertical page, every alias and a fixed
#                     list of critical paths must return 200 before loadgen
#                     and the rest of the stack are reconciled
#   - host-converged  scripts/host-bootstrap.sh runs every deploy (swap,
#                     persistent journald, the single vertical-guard cron)
#   - memory-aware    images are built one at a time; the box has ~1.9G RAM
set -euo pipefail

STAGING=${1:?usage: deploy-ec2.sh <staging-dir> [source-label]}
SOURCE_LABEL=${2:-manual}
APP_DIR=${APP_DIR:-/home/ubuntu}
RELEASES_DIR="$APP_DIR/releases"
KEEP_RELEASES=${KEEP_RELEASES:-5}
HEALTH_URL=${HEALTH_URL:-http://localhost:3000/health}
BASE_URL=${BASE_URL:-http://localhost:3000}
MIN_FREE_MB=${MIN_FREE_MB:-3072}
# Docker build cache to keep across deploys (BuildKit evicts least-recently
# used entries above this); one full rebuild of the stack is ~3.5G.
BUILD_CACHE_KEEP=${BUILD_CACHE_KEEP:-1GB}
PM2_LOG_DIR=${PM2_LOG_DIR:-$APP_DIR/.pm2/logs}
PM2_LOG_MAX_MB=${PM2_LOG_MAX_MB:-50}
# Best-effort extra stacks (5b-5d) build on the same small host after the main
# swap; skip a build below this much RAM + swap, and kill one that runs too long.
EXTRA_BUILD_MIN_MEM_MB=${EXTRA_BUILD_MIN_MEM_MB:-1024}
EXTRA_BUILD_TIMEOUT=${EXTRA_BUILD_TIMEOUT:-600}

# Vertical registries: never deleted on the host (see header).
PROTECTED_APP=(routes/verticals public/verticals services/verticals)
PROTECTED_CONFIG=(customers)
# Host-only top-level entries that must never be replaced even if a staging
# tree happens to contain them.
NEVER_TOUCH=(.env .env.example.local .ssh certbot docker-compose.override.yml archive releases node_modules .git data avature-src f2ec3d90-src b8d844e5-src)

CRITICAL_PATHS=(/ /health /retail /api/verticals /oncall /publix /qbe /4f645972)

TS=$(date +%s)
LOG_PREFIX="[deploy $TS $SOURCE_LABEL]"
log() { echo "$LOG_PREFIX $*"; }
log_lines() { while IFS= read -r line; do log "${1:-}$line"; done; }
die() { log "ERROR: $*" >&2; exit 1; }

STAGING=$(cd "$STAGING" && pwd)
[ -f "$STAGING/docker-compose.yml" ] || die "$STAGING does not look like a release tree (no docker-compose.yml)"
cd "$APP_DIR"

compose() { docker compose "$@" 2> >(grep -v 'obsolete\|Bake' >&2 || true); }

# Ops notifications go to the SNS email topic via scripts/ops-notify.sh
# (best-effort, instance role). Prefer the staging copy so a fix to the
# notifier itself is used by the deploy that ships it.
notify() {
  local notifier="$STAGING/scripts/ops-notify.sh"
  [ -f "$notifier" ] || notifier="$APP_DIR/scripts/ops-notify.sh"
  [ -f "$notifier" ] || return 0
  bash "$notifier" "$1" "${2:-}" || true
}

# ── 0. lock ─────────────────────────────────────────────────────────────────
exec 8>"$APP_DIR/.deploy.lock"
if ! flock -w 900 8; then die "another deploy has held $APP_DIR/.deploy.lock for >15 min"; fi
log "lock acquired"

# ── 1. disk + backups ───────────────────────────────────────────────────────
# Every deploy rebuilds images, so dangling images, build cache and pm2 logs
# accumulate on the root volume; reclaim them before the free-space check.
docker image prune -f >/dev/null || true
docker builder prune -f --keep-storage "$BUILD_CACHE_KEEP" >/dev/null || true
if [ -d "$PM2_LOG_DIR" ]; then
  find "$PM2_LOG_DIR" -maxdepth 1 -type f -name '*.log' -size +"${PM2_LOG_MAX_MB}M" \
    -exec truncate -s 0 {} + 2>/dev/null || true
fi
AVAIL_MB=$(df -Pm / | awk 'NR==2 {print $4}')
if [ "$AVAIL_MB" -lt "$MIN_FREE_MB" ]; then
  log "disk usage on /:"
  df -h / | log_lines '   '
  docker system df 2>/dev/null | log_lines '   ' || true
  du -sh "$RELEASES_DIR" "$PM2_LOG_DIR" /var/log 2>/dev/null | log_lines '   ' || true
  die "only ${AVAIL_MB}MB free on /, need ${MIN_FREE_MB}MB"
fi

mkdir -p "$RELEASES_DIR"
cp "$APP_DIR/.env" "$RELEASES_DIR/env.$TS"
cp -a "$APP_DIR/.env" "$APP_DIR/.env.bak"

# Optional .env sync from the deploy workflow (Actions secrets). Applied under
# the lock and after the backup above, so rollback restores the previous .env.
# The staged file holds one `KEY=value` line per allowlisted key; each value
# must match its key's format (Teams webhooks: single-line https URL; FCTO
# Slack app: signing secret, xoxb- bot token, channel ID; PIF PoC: 4–12 char
# access code, LLM API keys; NEXEN webhook secret: non-empty, no whitespace,
# at most 256 characters). Invalid or duplicate
# lines are logged and skipped; a file with more lines than allowlisted keys is
# ignored entirely (deploy continues with the current .env).
ENV_SYNC_KEYS=(ONCALL_TEAMS_WEBHOOK_URL AUTOMATIONS_TEAMS_WEBHOOK_URL ONCALL_TEAMS_WEBHOOK_URL_COGNITION_AI
  ONCALL_TEAMS_WEBHOOK_URL_HEALTHCARE ONCALL_TEAMS_WEBHOOK_URL_SANTANDER_PIX LOWES_TEAMS_WEBHOOK_URL
  FCTO_SLACK_SIGNING_SECRET FCTO_SLACK_BOT_TOKEN FCTO_CHANNEL_ID
  PIF_ACCESS_CODE PIF_OPENAI_API_KEY PIF_FIREWORKS_API_KEY
  BATCH_PD_ROUTING_KEY_MFT BATCH_PD_ROUTING_KEY_SQL BATCH_PD_ROUTING_KEY_MF BATCH_PD_API_TOKEN BATCH_PD_WEBHOOK_SECRET
  NEXEN_SRE_BOT_WEBHOOK_SECRET BNY_IOS_BOT_WEBHOOK_SECRET JUMP_T2T_GITHUB_PAT
  JUMP_ONCALL_WEBHOOK_URL JUMP_ONCALL_WEBHOOK_SECRET
  VANGUARD_TEAMS_WEBHOOK_URL VANGUARD_DEVIN_WEBHOOK_URL VANGUARD_DEVIN_WEBHOOK_SECRET)
env_sync_value_ok() {
  case "$1" in
    NEXEN_SRE_BOT_WEBHOOK_SECRET) [[ -n "$2" && ${#2} -le 256 && "$2" != *[[:space:]]* ]] ;;
    BATCH_PD_ROUTING_KEY_MFT|BATCH_PD_ROUTING_KEY_SQL|BATCH_PD_ROUTING_KEY_MF) [[ "$2" =~ ^[A-Za-z0-9]{32}$ ]] ;;
    BATCH_PD_API_TOKEN) [[ "$2" =~ ^[A-Za-z0-9_+-]{20,64}$ ]] ;;
    JUMP_ONCALL_WEBHOOK_URL) [[ "$2" =~ ^https://[A-Za-z0-9._~:/?#@!\$\&\'()*+,\;=%-]{8,500}$ ]] ;;
    VANGUARD_DEVIN_WEBHOOK_SECRET) [[ "$2" =~ ^[A-Za-z0-9._~+/=:-]{8,256}$ ]] ;;
    JUMP_ONCALL_WEBHOOK_SECRET) [[ -n "$2" && ${#2} -le 256 && "$2" != *[[:space:]]* ]] ;;
    JUMP_T2T_GITHUB_PAT) [[ "$2" =~ ^(github_pat_|ghp_)[A-Za-z0-9_]{20,255}$ ]] ;;
    BATCH_PD_WEBHOOK_SECRET|BNY_IOS_BOT_WEBHOOK_SECRET) [[ "$2" =~ ^[A-Za-z0-9_-]{16,128}$ ]] ;;
    FCTO_SLACK_SIGNING_SECRET) [[ "$2" =~ ^[A-Za-z0-9]{16,128}$ ]] ;;
    FCTO_SLACK_BOT_TOKEN) [[ "$2" =~ ^xoxb-[A-Za-z0-9-]{10,250}$ ]] ;;
    FCTO_CHANNEL_ID) [[ "$2" =~ ^[CG][A-Z0-9]{6,20}$ ]] ;;
    PIF_ACCESS_CODE) [[ "$2" =~ ^[A-Za-z0-9]{4,12}$ ]] ;;
    PIF_OPENAI_API_KEY|PIF_FIREWORKS_API_KEY) [[ "$2" =~ ^[A-Za-z0-9_-]{20,250}$ ]] ;;
    *) [[ "$2" =~ ^https://[^[:space:]\"\'\$]+$ ]] ;;
  esac
}
is_env_sync_key() {
  local key
  for key in "${ENV_SYNC_KEYS[@]}"; do [ "$key" = "$1" ] && return 0; done
  return 1
}
if [ -n "${ENV_SYNC_FILE:-}" ] && [ -s "$ENV_SYNC_FILE" ]; then
  if [ "$(wc -l < "$ENV_SYNC_FILE")" -gt "${#ENV_SYNC_KEYS[@]}" ]; then
    log "env sync: WARNING staged file has more lines than allowlisted keys; leaving .env unchanged"
  else
    synced_keys=" "
    while IFS= read -r sync_line || [ -n "$sync_line" ]; do
      sync_key=${sync_line%%=*}; sync_val=${sync_line#*=}
      if [[ "$sync_line" != *=* ]] || ! is_env_sync_key "$sync_key"; then
        log "env sync: WARNING non-allowlisted key; line skipped"
      elif [[ "$synced_keys" == *" $sync_key "* ]]; then
        log "env sync: WARNING duplicate $sync_key; line skipped"
      elif ! env_sync_value_ok "$sync_key" "$sync_val"; then
        log "env sync: WARNING $sync_key value has an unexpected format; line skipped"
      else
        synced_keys+="$sync_key "
        if grep -qxF "$sync_key=$sync_val" "$APP_DIR/.env"; then
          log "env sync: $sync_key unchanged"
        else
          tmp_env=$(mktemp "$APP_DIR/.env.sync.XXXXXX")
          grep -v "^$sync_key=" "$APP_DIR/.env" > "$tmp_env" || true
          printf '%s=%s\n' "$sync_key" "$sync_val" >> "$tmp_env"
          cat "$tmp_env" > "$APP_DIR/.env"
          rm -f "$tmp_env"
          log "env sync: $sync_key updated"
        fi
      fi
    done < "$ENV_SYNC_FILE"
  fi
  rm -f "$ENV_SYNC_FILE"
fi
# Release version: the deploy workflow passes RELEASE_VERSION (short git SHA)
# and it is written to .env as DD_VERSION / APP_VERSION / SENTRY_RELEASE, so
# Datadog metrics/APM and Sentry events are tagged with the release that
# produced them (the product loop's release monitor compares versions).
# Kept in .env so a deploy from the other source repo keeps the last version,
# and restored with .env on rollback. Unset or malformed: .env left as-is.
if [ -n "${RELEASE_VERSION:-}" ]; then
  if [[ "$RELEASE_VERSION" =~ ^[0-9a-f]{7,40}$ ]]; then
    tmp_env=$(mktemp "$APP_DIR/.env.release.XXXXXX")
    grep -v -e '^DD_VERSION=' -e '^APP_VERSION=' -e '^SENTRY_RELEASE=' "$APP_DIR/.env" > "$tmp_env" || true
    printf 'DD_VERSION=%s\nAPP_VERSION=%s\nSENTRY_RELEASE=acme-checkout@%s\n' \
      "$RELEASE_VERSION" "$RELEASE_VERSION" "$RELEASE_VERSION" >> "$tmp_env"
    cat "$tmp_env" > "$APP_DIR/.env"
    rm -f "$tmp_env"
    log "release version: $RELEASE_VERSION"
  else
    log "release version: WARNING RELEASE_VERSION has an unexpected format; .env left unchanged"
  fi
fi
# Staged files abandoned by interrupted runs (never applied) are pruned here,
# under the lock, so a waiting run's freshly staged file is never touched.
find "$(dirname "${ENV_SYNC_FILE:-/var/tmp/devindemos-deploy/x}")" -maxdepth 1 -name 'env-sync-*' -mmin +60 -delete 2>/dev/null || true

# Back up exactly the top-level entries this deploy will touch.
mapfile -t TOP_ENTRIES < <(cd "$STAGING" && ls -A)
TOUCHED=()
for e in "${TOP_ENTRIES[@]}"; do
  skip=0
  for n in "${NEVER_TOUCH[@]}"; do [ "$e" = "$n" ] && skip=1; done
  case "$e" in .env*) skip=1;; esac
  [ $skip = 1 ] && continue
  TOUCHED+=("$e")
done
EXISTING=()
for e in "${TOUCHED[@]}"; do [ -e "$APP_DIR/$e" ] && EXISTING+=("$e"); done
BACKUP="$RELEASES_DIR/$TS.tgz"
tar czf "$BACKUP" -C "$APP_DIR" --exclude=node_modules "${EXISTING[@]}"
log "backed up ${#EXISTING[@]} top-level entries to $BACKUP"
# retention
ls -1t "$RELEASES_DIR"/*.tgz 2>/dev/null | tail -n +$((KEEP_RELEASES + 1)) | xargs -r rm -f
ls -1t "$RELEASES_DIR"/env.* 2>/dev/null | tail -n +$((KEEP_RELEASES + 1)) | xargs -r rm -f

# Mirror one top-level entry from $1 into $APP_DIR. With $3=protect the
# vertical registries are additive (a staging tree may lack the other repo's
# demos); a backup is the complete live tree, so rollback mirrors it exactly.
mirror_entry() {
  local src=$1 e=$2 mode=${3:-exact} filters=()
  if [ -d "$src/$e" ]; then
    if [ "$mode" = protect ] && [ "$e" = app ]; then
      for p in "${PROTECTED_APP[@]}"; do filters+=(--filter="P /$p/**"); done
    elif [ "$mode" = protect ] && [ "$e" = config ]; then
      for p in "${PROTECTED_CONFIG[@]}"; do filters+=(--filter="P /$p/**"); done
    fi
    rsync -a --delete --exclude=node_modules "${filters[@]}" "$src/$e/" "$APP_DIR/$e/"
  else
    cp -a "$src/$e" "$APP_DIR/$e"
  fi
}

NGINX_TOUCHED=0
nginx_serving() {
  local code
  for _ in $(seq 1 10); do
    code=$(curl -skL -o /dev/null -w '%{http_code}' --max-time 5 "${NGINX_URL:-https://localhost/health}" || true)
    [ "$code" = 200 ] && return 0
    sleep 2
  done
  return 1
}

# 0 = prior release restored and healthy; 1 = not healthy; 2 = /health is 200
# but a restore step failed, so which release is running is indeterminate.
# The backup is mirrored back exactly (not overlaid) so files the failed
# release added are removed too; entries it created from scratch are deleted.
rollback() {
  log "ROLLING BACK to $BACKUP"
  local restored=1 tmp e
  tmp=$(mktemp -d "$RELEASES_DIR/rollback.XXXXXX")
  if tar xzf "$BACKUP" -C "$tmp"; then
    for e in "${EXISTING[@]}"; do
      mirror_entry "$tmp" "$e" || { log "rollback: restore of $e failed"; restored=0; }
    done
    for e in "${TOUCHED[@]}"; do
      [[ " ${EXISTING[*]} " == *" $e "* ]] || rm -rf "$APP_DIR/$e" || { log "rollback: could not remove $e"; restored=0; }
    done
  else
    log "rollback: archive extract failed"; restored=0
  fi
  rm -rf "$tmp"
  cp -a "$RELEASES_DIR/env.$TS" "$APP_DIR/.env" || { log "rollback: .env restore failed"; restored=0; }
  compose build -q checkout-api || { log "rollback: image rebuild failed"; restored=0; }
  compose up -d --no-deps checkout-api || { log "rollback: container replace failed"; restored=0; }
  if [ "$NGINX_TOUCHED" = 1 ]; then
    compose up -d --no-deps --force-recreate nginx || { log "rollback: nginx recreate failed"; restored=0; }
    nginx_serving || { log "rollback: nginx not serving on restored config"; restored=0; }
  fi
  for _ in $(seq 1 40); do
    if [ "$(curl -s -o /dev/null -w '%{http_code}' "$HEALTH_URL" || true)" = 200 ]; then
      [ $restored = 1 ] && { log "rollback healthy"; return 0; }
      log "rollback: /health is 200 but a restore step failed — running release is indeterminate"
      return 2
    fi
    sleep 2
  done
  log "rollback did NOT come back healthy — manual attention required"
  return 1
}
fail() {
  local rc=0 outcome
  rollback || rc=$?
  case $rc in
    0) outcome="Rolled back to release $TS; /health is 200." ;;
    2) outcome="ROLLBACK INDETERMINATE: /health is 200 but a restore step failed (see run log) — verify which release is running." ;;
    *) outcome="ROLLBACK DID NOT COME BACK HEALTHY — manual attention required on the host." ;;
  esac
  notify "[devindemos] deploy from $SOURCE_LABEL FAILED" \
    "Deploy from $SOURCE_LABEL failed: $1

$outcome
Host: $(hostname) ($APP_DIR)
Run log: see the GitHub Actions 'Deploy to EC2' run for this commit."
  die "$1"
}

# ── 2. preflight report: verticals present live but not in staging ──────────
report_live_only() {
  local dir=$1 pattern=$2
  comm -23 <(cd "$APP_DIR" && ls "$dir"/$pattern 2>/dev/null | sort) \
           <(cd "$STAGING" && ls "$dir"/$pattern 2>/dev/null | sort)
}
LIVE_ONLY=$( { report_live_only app/routes/verticals '*.js'; report_live_only app/public/verticals '*.html'; report_live_only config/customers '*.js'; } | grep -v '^app/routes/verticals/index.js$' || true)
if [ -n "$LIVE_ONLY" ]; then
  log "preserving $(echo "$LIVE_ONLY" | wc -l) vertical file(s) that exist on the host but not in this release (other repo's demos, or sync pending):"
  echo "$LIVE_ONLY" | log_lines '   '
fi

# ── 3. mirror the staging tree into place ───────────────────────────────────
NGINX_CONF_BEFORE=$(md5sum "$APP_DIR/nginx/nginx.conf" 2>/dev/null | cut -d' ' -f1)
for e in "${TOUCHED[@]}"; do mirror_entry "$STAGING" "$e" protect; done
mkdir -p "$APP_DIR/certbot/conf" "$APP_DIR/certbot/www"
log "synced ${#TOUCHED[@]} top-level entries"

# ── 3a. delete verticals this repo has retired ──────────────────────────────
# The registries above are additive, so a vertical deleted in git keeps serving
# on the host until its id is listed in config/retired-verticals.txt.
RETIRED_LIST="$STAGING/config/retired-verticals.txt"
if [ -f "$RETIRED_LIST" ]; then
  RETIRED_COUNT=0
  while read -r id; do
    id=${id%%#*}; id=$(echo "$id" | tr -d '[:space:]')
    [ -n "$id" ] || continue
    for f in "app/routes/verticals/$id.js" "app/public/verticals/$id.html" \
             "app/services/verticals/$id.js" "config/customers/$id.js"; do
      [ -e "$APP_DIR/$f" ] || continue
      rm -rf "$APP_DIR/$f" && log "retired: removed $f"
      RETIRED_COUNT=$((RETIRED_COUNT + 1))
    done
  done < "$RETIRED_LIST"
  [ "$RETIRED_COUNT" = 0 ] || log "removed $RETIRED_COUNT retired vertical file(s)"
fi

# ── 3b. converge host-level setup (swap, journald, guard cron) ──────────────
bash "$APP_DIR/scripts/host-bootstrap.sh" 2>&1 | log_lines || fail "host bootstrap failed (guard cron not converged)"

# ── 4. build + swap checkout-api ────────────────────────────────────────────
compose config -q || fail "docker compose config is invalid"
avail_mem_mb() { awk '/^(MemAvailable|SwapFree):/ {s += $2} END {print int(s / 1024)}' /proc/meminfo; }
AVAIL_MEM_MB=$(avail_mem_mb)
log "building with ${AVAIL_MEM_MB}MB available (RAM + swap)"
# The build context is the live $APP_DIR, and files written there while the
# context is sent (release uploads, pm2, guards) have produced images missing
# whole directories that were on disk (src/, vendor/). Check that the image
# holds every directory the release ships before starting it; one plain
# rebuild has always recovered.
dockerignored() {  # top-level name vs .dockerignore (nested paths/negations ignored)
  local pat
  while IFS= read -r pat; do
    pat=${pat%%#*}; pat=${pat//[[:space:]]/}; pat=${pat%/}
    [ -z "$pat" ] && continue
    case $pat in */*|!*) continue;; esac
    # shellcheck disable=SC2053  # $pat is a glob on purpose
    [[ $1 == $pat ]] && return 0
  done < "$APP_DIR/.dockerignore"
  return 1
}
expected_image_dirs() {
  local e
  for e in "${TOP_ENTRIES[@]}"; do
    [ -d "$STAGING/$e" ] && [ "$e" != node_modules ] && ! dockerignored "$e" && echo "$e"
  done
}
checkout_image() {  # same rule compose applies: service image, else <project>-<service>
  local img="" cfg
  cfg=$(compose config --format json 2>/dev/null) || cfg=""
  if [ -n "$cfg" ]; then
    if command -v jq >/dev/null 2>&1; then
      img=$(jq -r '.services["checkout-api"].image // (.name + "-checkout-api")' <<<"$cfg" 2>/dev/null) || img=""
    elif command -v python3 >/dev/null 2>&1; then
      img=$(python3 -c 'import json,sys; c=json.load(sys.stdin); print(c["services"]["checkout-api"].get("image") or c["name"]+"-checkout-api")' <<<"$cfg" 2>/dev/null) || img=""
    fi
  fi
  [ -n "$img" ] && [ "$img" != null ] || img=$(compose config --images 2>/dev/null | grep -m1 -- '-checkout-api$' || true)
  echo "$img"
}
verify_image() {
  local img have d missing=()
  img=$(checkout_image)
  [ -n "$img" ] || { log "cannot resolve the checkout-api image name from compose config"; return 1; }
  # non-empty top-level directories of /app in the image
  have=$(docker run --rm --entrypoint sh "$img" -c \
    'cd /app && for d in $(ls -A); do [ -d "$d" ] && [ "$(ls -A "$d")" ] && echo "$d"; done; true') \
    || { log "cannot list /app in image $img"; return 1; }
  for d in $(expected_image_dirs); do
    grep -qxF "$d" <<<"$have" || missing+=("$d")
  done
  [ ${#missing[@]} = 0 ] && return 0
  log "built image $img is missing or empty: ${missing[*]} (present in release and on disk)"
  return 1
}
# One image at a time: parallel builds are what OOM-hung the host.
compose build checkout-api >/dev/null || fail "checkout-api image build failed"
if ! verify_image; then
  log "rebuilding checkout-api once (incomplete build context)"
  compose build checkout-api >/dev/null || fail "checkout-api image rebuild failed"
  verify_image || fail "checkout-api image still incomplete after rebuild"
fi
compose build loadgen >/dev/null || fail "loadgen image build failed"
compose up -d --no-deps checkout-api >/dev/null || fail "checkout-api failed to start"

STATUS=000
for _ in $(seq 1 40); do
  STATUS=$(curl -s -o /dev/null -w '%{http_code}' "$HEALTH_URL" || true)
  [ "$STATUS" = 200 ] && break
  sleep 2
done
if [ "$STATUS" != 200 ]; then
  log "checkout-api never answered /health; last container output:"
  compose logs --no-color --no-log-prefix --tail=40 checkout-api 2>&1 | log_lines '   ' || true
  fail "health check returned $STATUS after 80s"
fi
log "health 200"

# ── 5. smoke every vertical page, alias and critical path ───────────────────
PAGES=$(cd "$APP_DIR/app/public/verticals" && ls *.html | sed 's/\.html$//; s#^#/#')
ALIASES=$(compose exec -T checkout-api node -e '
  const { listAliases } = require("/app/config/customers");
  console.log(Object.keys(listAliases()).map((a) => "/" + a).join("\n"));
' 2>/dev/null | grep '^/' || true)
FAILED=()
while read -r p; do
  [ -n "$p" ] || continue
  code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 15 "$BASE_URL$p" || true)
  [ "$code" = 200 ] || FAILED+=("$p=$code")
done < <(printf '%s\n' "${CRITICAL_PATHS[@]}" "$PAGES" "$ALIASES" | sort -u)
TOTAL=$(printf '%s\n' "${CRITICAL_PATHS[@]}" "$PAGES" "$ALIASES" | sort -u | grep -c .)
if [ ${#FAILED[@]} -gt 0 ]; then
  fail "smoke: ${#FAILED[@]}/$TOTAL paths not 200: ${FAILED[*]}"
fi
log "smoke ok ($TOTAL paths 200)"

# ── 5b. avature (separate private repo, profile-gated service) ──────────────
# Best effort and serialized after checkout-api for the same memory reason.
# Failures here never roll back the main stack: nginx resolves the avature
# upstream lazily, so only /avature/ breaks. The token travels in a one-shot
# git header, not in the remote URL or compose metadata.
env_value() { sed -n "s/^[[:space:]]*$1=//p" "$APP_DIR/.env" 2>/dev/null | tail -1 | tr -d "\"' "; }
AV_SRC="$APP_DIR/avature-src"
AV_REPO=${AVATURE_REPO:-https://github.com/COG-GTM/avature-talent-demo.git}
AV_REF=${AVATURE_REF:-$(env_value AVATURE_REF)}; AV_REF=${AV_REF:-main}
GITHUB_PAT=${GITHUB_PAT:-$(env_value GITHUB_PAT)}
avature_git() {
  if [ -n "${GITHUB_PAT:-}" ]; then
    git -c "http.https://github.com/.extraheader=AUTHORIZATION: basic $(printf 'x-access-token:%s' "$GITHUB_PAT" | base64 -w0)" "$@"
  else
    git "$@"
  fi
}
avature_sync() {
  if [ ! -d "$AV_SRC/.git" ]; then
    rm -rf "$AV_SRC" && mkdir -p "$AV_SRC" && git -C "$AV_SRC" init -q && git -C "$AV_SRC" remote add origin "$AV_REPO"
  fi
  # fetch + detach works for branches, tags and reachable SHAs alike
  avature_git -C "$AV_SRC" fetch -q --depth 1 origin "$AV_REF" && git -C "$AV_SRC" checkout -q --detach FETCH_HEAD
}
AV_ERR=$(mktemp); trap 'rm -f "$AV_ERR"' EXIT
extra_mem_ok() {  # <name>: enough RAM + swap left to build this extra stack?
  local avail; avail=$(avail_mem_mb)
  [ "$avail" -ge "$EXTRA_BUILD_MIN_MEM_MB" ] && return 0
  echo "skipped: ${avail}MB available (RAM + swap) < EXTRA_BUILD_MIN_MEM_MB=${EXTRA_BUILD_MIN_MEM_MB}" >>"$AV_ERR"
  log "warning: $1 build skipped, only ${avail}MB available (RAM + swap); running container left as-is"
  return 1
}
extra_build() { timeout -k 30 "$EXTRA_BUILD_TIMEOUT" docker compose "$@"; }
extra_built_marker() { echo "$1/.git/devindemos-built-sha"; }
extra_current() {  # <profile> <service> <src> <sha>: same source already built and running?
  [ -n "$4" ] && [ "$(cat "$(extra_built_marker "$3")" 2>/dev/null)" = "$4" ] \
    && [ -n "$(docker compose --profile "$1" ps -q --status running "$2" 2>/dev/null)" ]
}
if avature_sync 2>"$AV_ERR" && compose --profile avature build --pull avature >/dev/null 2>>"$AV_ERR" \
   && compose --profile avature up -d --no-deps avature >/dev/null 2>>"$AV_ERR"; then
  log "avature: built $(git -C "$AV_SRC" rev-parse --short HEAD) from $AV_REF"
  AV_STATUS=000
  for _ in $(seq 1 20); do
    AV_STATUS=$(curl -s -o /dev/null -w '%{http_code}' "${AVATURE_HEALTH_URL:-http://localhost:3300/health}" || true)
    [ "$AV_STATUS" = 200 ] && break
    sleep 2
  done
  if [ "$AV_STATUS" = 200 ]; then log "avature health 200"; else log "warning: avature health returned $AV_STATUS"; fi
else
  log "warning: avature sync/build/start failed (GITHUB_PAT missing or repo unreachable?) — /avature/ left as-is"
  [ -n "${GITHUB_PAT:-}" ] || log "   GITHUB_PAT is not set in $APP_DIR/.env"
  tail -5 "$AV_ERR" | log_lines '   '
fi

# ── 5b. f2ec3d90 demo (separate public repo, best effort) ─────────────────
# Keep failures isolated from the main stack; nginx resolves this service lazily.
F2EC3D90_SRC="$APP_DIR/f2ec3d90-src"
F2EC3D90_REF=${F2EC3D90_REF:-$(env_value F2EC3D90_REF)}; F2EC3D90_REF=${F2EC3D90_REF:-main}
f2ec3d90_sync() {
  if [ ! -d "$F2EC3D90_SRC/.git" ]; then
    mkdir -p "$F2EC3D90_SRC" && git -C "$F2EC3D90_SRC" init -q \
      && git -C "$F2EC3D90_SRC" remote add origin https://github.com/COG-GTM/civil-money-claims-demo.git || return 1
  fi
  git -C "$F2EC3D90_SRC" fetch -q --depth 1 origin "$F2EC3D90_REF" \
    && git -C "$F2EC3D90_SRC" checkout -q --detach FETCH_HEAD \
    && F2EC3D90_GIT_SHA=$(git -C "$F2EC3D90_SRC" rev-parse HEAD) && export F2EC3D90_GIT_SHA
}
if f2ec3d90_sync 2>"$AV_ERR" && extra_current f2ec3d90 f2ec3d90 "$F2EC3D90_SRC" "$F2EC3D90_GIT_SHA"; then
  log "f2ec3d90: ${F2EC3D90_GIT_SHA:0:7} already built and running, rebuild skipped"
elif [ -n "${F2EC3D90_GIT_SHA:-}" ] && extra_mem_ok f2ec3d90 \
   && extra_build --profile f2ec3d90 build --pull f2ec3d90 >/dev/null 2>>"$AV_ERR" \
   && compose --profile f2ec3d90 up -d --no-deps f2ec3d90 >/dev/null 2>>"$AV_ERR"; then
  echo "$F2EC3D90_GIT_SHA" >"$(extra_built_marker "$F2EC3D90_SRC")"
  log "f2ec3d90: built $(git -C "$F2EC3D90_SRC" rev-parse --short HEAD) from $F2EC3D90_REF"
  F2EC3D90_STATUS=000
  for _ in $(seq 1 60); do
    F2EC3D90_STATUS=$(curl -s --max-time 5 -o /dev/null -w '%{http_code}' "${F2EC3D90_HEALTH_URL:-http://localhost:3400/f2ec3d90/health}" || true)
    [ "$F2EC3D90_STATUS" = 200 ] && break
    sleep 2
  done
  if [ "$F2EC3D90_STATUS" = 200 ]; then log "f2ec3d90 health 200"; else log "warning: f2ec3d90 health returned $F2EC3D90_STATUS"; fi
else
  log "warning: f2ec3d90 sync/build/start failed or skipped — /f2ec3d90/ left as-is"
  tail -5 "$AV_ERR" | log_lines '   '
fi

# ── 5c. resort-inventory (Java service for /90ccfbb2, best effort) ─────────
# Built from ./resort-inventory in this repo. A failed build only affects the
# Disney Parks storefront, which answers 503 INVENTORY_UNAVAILABLE.
: >"$AV_ERR"
if extra_mem_ok resort-inventory && extra_build build resort-inventory >/dev/null 2>>"$AV_ERR" \
   && compose up -d --no-deps resort-inventory >/dev/null 2>>"$AV_ERR"; then
  log "resort-inventory: built and started"
else
  log "warning: resort-inventory build/start failed or skipped — /90ccfbb2 keeps its running container, if any"
  tail -5 "$AV_ERR" | log_lines '   '
fi

# ── 5c2. habitatge-tramits (Java service for the ajuts al lloguer skin, best effort) ──
# Built from ./habitatge-tramits in this repo. A failed build only affects the
# OVT submission step, which answers 503 ERROR_ENVIAMENT.
: >"$AV_ERR"
if extra_mem_ok habitatge-tramits && extra_build build habitatge-tramits >/dev/null 2>>"$AV_ERR" \
   && compose up -d --no-deps habitatge-tramits >/dev/null 2>>"$AV_ERR"; then
  log "habitatge-tramits: built and started"
else
  log "warning: habitatge-tramits build/start failed or skipped — keeps its running container, if any"
  tail -5 "$AV_ERR" | log_lines '   '
fi

# ── 5d. b8d844e5 store-pickup inventory stack (separate repo, best effort) ──
# Kafka + POS simulator + inventory-availability + storefront from private COG-GTM/inventory-availability-service
# (fetched with GITHUB_PAT via avature_git).
# A failure only affects /b8d844e5/.
B8D844E5_SRC="$APP_DIR/b8d844e5-src"
B8D844E5_REF=${B8D844E5_REF:-$(env_value B8D844E5_REF)}; B8D844E5_REF=${B8D844E5_REF:-main}
b8d844e5_sync() {
  if [ ! -d "$B8D844E5_SRC/.git" ]; then
    mkdir -p "$B8D844E5_SRC" && git -C "$B8D844E5_SRC" init -q \
      && git -C "$B8D844E5_SRC" remote add origin https://github.com/COG-GTM/inventory-availability-service.git || return 1
  fi
  avature_git -C "$B8D844E5_SRC" fetch -q --depth 1 origin "$B8D844E5_REF" \
    && git -C "$B8D844E5_SRC" checkout -q --detach FETCH_HEAD \
    && B8D844E5_GIT_SHA=$(git -C "$B8D844E5_SRC" rev-parse --short HEAD) && export B8D844E5_GIT_SHA
}
if b8d844e5_sync 2>"$AV_ERR" && extra_current b8d844e5 b8d844e5-storefront "$B8D844E5_SRC" "$B8D844E5_GIT_SHA"; then
  log "b8d844e5: $B8D844E5_GIT_SHA already built and running, rebuild skipped"
elif [ -n "${B8D844E5_GIT_SHA:-}" ] \
   && extra_mem_ok b8d844e5-pos && extra_build --profile b8d844e5 build b8d844e5-pos >/dev/null 2>>"$AV_ERR" \
   && extra_mem_ok b8d844e5-inventory && extra_build --profile b8d844e5 build b8d844e5-inventory >/dev/null 2>>"$AV_ERR" \
   && extra_mem_ok b8d844e5-storefront && extra_build --profile b8d844e5 build b8d844e5-storefront >/dev/null 2>>"$AV_ERR" \
   && extra_mem_ok b8d844e5 \
   && compose --profile b8d844e5 up -d --wait --wait-timeout 180 b8d844e5-kafka b8d844e5-pos b8d844e5-inventory b8d844e5-storefront >/dev/null 2>>"$AV_ERR"; then
  echo "$B8D844E5_GIT_SHA" >"$(extra_built_marker "$B8D844E5_SRC")"
  log "b8d844e5: built $B8D844E5_GIT_SHA from $B8D844E5_REF and started"
else
  log "warning: b8d844e5 sync/build/start failed or skipped — /b8d844e5/ left as-is"
  tail -5 "$AV_ERR" | log_lines '   '
fi

# ── 6. reconcile the rest of the stack ──────────────────────────────────────
compose up -d --no-deps loadgen >/dev/null || log "warning: loadgen restart failed"
compose up -d >/dev/null || log "warning: compose up -d (reconcile) failed"
# nginx renders its bind-mounted template only at container start, so the
# running container can be serving a stale config regardless of whether this
# deploy changed nginx.conf. Compare what the live container is serving
# (`nginx -T` in it) with what a fresh container would render from the template
# on disk; any difference means a recreate (brief blip). A template that fails
# `nginx -t` is a deploy failure: it must not stay on disk where the next
# restart would load it, so fail() -> rollback() restores it and recreates
# nginx from the restored template.
# NGINX_TOUCHED=1 from here on: any fail() below may leave nginx stopped or on
# a bad template, so rollback must recreate it and re-probe ingress.
NGINX_TOUCHED=1
NGINX_LIVE=$(compose exec -T nginx nginx -T 2>/dev/null || true)
NGINX_FRESH=$(compose run --rm --no-deps -T -e NGINX_ENTRYPOINT_QUIET_LOGS=1 nginx nginx -T 2>/dev/null) ||
  fail "nginx.conf does not render/validate in a fresh nginx container"
[ -n "$NGINX_FRESH" ] || fail "fresh nginx -T produced no config dump"
if [ "$NGINX_CONF_BEFORE" != "$(md5sum "$APP_DIR/nginx/nginx.conf" | cut -d' ' -f1)" ] ||
   [ -z "$NGINX_LIVE" ] || [ "$NGINX_LIVE" != "$NGINX_FRESH" ]; then
  compose run --rm --no-deps -T nginx nginx -t >/dev/null 2>&1 || fail "new nginx.conf fails 'nginx -t'"
  compose up -d --no-deps --force-recreate nginx >/dev/null || fail "nginx recreate failed"
  nginx_serving || fail "nginx not serving after recreate"
  log "nginx recreated (running config differed from nginx.conf)"
fi
docker image prune -f >/dev/null || true

printf 'ts=%s\nsource=%s\nbackup=%s\n' "$TS" "$SOURCE_LABEL" "$BACKUP" > "$RELEASES_DIR/CURRENT"
log "deploy complete ($SOURCE_LABEL); rollback point: $BACKUP"
df -h / | tail -1
