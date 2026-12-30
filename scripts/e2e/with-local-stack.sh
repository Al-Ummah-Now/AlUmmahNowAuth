#!/usr/bin/env bash
# Runs a command against a local Auth + Profile stack, then stops it:
#   scripts/e2e/with-local-stack.sh pnpm exec playwright test e2e/tests/auth/passkeys.spec.ts
#
# Local only: the dev configs (wrangler.dev.json) with their local D1 and KV, on localhost, with
# secrets made up for this run. Needs no login and no repository secret, and sends no email (the
# tests read codes from the local sink; the mail key is not a real one).
set -euo pipefail
cd "$(dirname "$0")/../.."
[ $# -gt 0 ] || { echo "usage: $0 <command> [args...]" >&2; exit 64; }

for port in 3301 3302; do
  if curl -s -o /dev/null --max-time 2 "http://localhost:$port/"; then
    echo "Port $port is in use: stop the running dev server first" >&2
    exit 1
  fi
done

logs="$(mktemp -d)"
pids=()
made=()
cleanup() {
  status=$?
  for pid in ${pids[@]+"${pids[@]}"}; do kill "$pid" 2>/dev/null || true; done
  wait 2>/dev/null || true
  for f in ${made[@]+"${made[@]}"}; do rm -f "$f"; done
  if [ "$status" != 0 ]; then
    for app in auth profile; do
      echo "--- $app: errors"
      grep -aE 'ERROR' "$logs/$app.log" 2>/dev/null | cut -c1-400 | tail -20 || true
    done
  fi
  rm -rf "$logs"
}
trap cleanup EXIT
trap 'exit 130' INT TERM

export E2E_CODE_SINK_SECRET SKIP_WEB_SERVER=1 WRANGLER_SEND_METRICS=false
# Every account is made in the run, so its passwords are too (e2e/utils/test-credentials.ts wants them set in CI)
export E2E_TEST_PASSWORD="${E2E_TEST_PASSWORD:-Aa1!$(openssl rand -hex 12)}"
export E2E_NEW_TEST_PASSWORD="${E2E_NEW_TEST_PASSWORD:-Aa1!$(openssl rand -hex 12)}"
# A developer's own .dev.vars is used as it is; otherwise one is made for this run and removed after it
if [ -f apps/auth/.dev.vars ]; then
  E2E_CODE_SINK_SECRET="$(sed -n 's/^E2E_CODE_SINK_SECRET=//p' apps/auth/.dev.vars | tr -d '"')"
else
  E2E_CODE_SINK_SECRET="$(openssl rand -hex 16)"
  made+=(apps/auth/.dev.vars)
  cat > apps/auth/.dev.vars <<VARS
PROFILE_APP_URL=http://localhost:3302
E2E_CODE_SINK_SECRET=$E2E_CODE_SINK_SECRET
RESEND_API_KEY=local-not-a-key
SESSION_SECRET=$(openssl rand -hex 32)
CLIENT_SECRET_SALT=$(openssl rand -hex 32)
KEY_ENCRYPTION_MASTER_KEY=$(openssl rand -hex 32)
PROFILE_DATA_KEY=$(openssl rand -base64 32)
VARS
fi

# The output holds the client secrets it makes: shown only when it fails, without them
if ! (cd apps/auth && pnpm run --silent migrations:local) > "$logs/migrations.log" 2>&1; then
  sed -E 's/(Client Secret:).*/\1 [REDACTED]/' "$logs/migrations.log" | tail -40 >&2
  exit 1
fi

# Single sign-out visits every app in FRONTCHANNEL_LOGOUT_URLS: only the profile app runs here
(cd apps/auth && exec pnpm exec wrangler dev -c wrangler.dev.json --port 3301 --inspector-port 3311 \
  --var FRONTCHANNEL_LOGOUT_URLS:http://localhost:3302/logout) > "$logs/auth.log" 2>&1 &
pids+=($!)
# The profile app reads auth's D1 and KV, so both run on one local store
(cd apps/profile && exec pnpm exec wrangler dev -c wrangler.dev.json --port 3302 --inspector-port 3312 \
  --persist-to ../auth/.wrangler/state) > "$logs/profile.log" 2>&1 &
pids+=($!)

up() { [ "$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 "$1")" = "$2" ]; }
for _ in $(seq 1 60); do
  if up http://localhost:3301/.well-known/oauth-authorization-server 200 && up http://localhost:3302/ 302; then ready=1; break; fi
  sleep 1
done
[ "${ready:-}" = 1 ] || { echo "The local stack did not start" >&2; tail -20 "$logs/auth.log" "$logs/profile.log" >&2; exit 1; }

"$@"
