# Local production recovery verification

This path reproduces required core checks without buying CI minutes, AI credits,
hosted databases, coverage services, or external scanners. It is a verification
procedure, not an assertion that any check has already passed. Do not change
branch protections or post a passing GitHub status to work around a runner error.

Use a clean checkout of the exact candidate commit, Node.js 22, matching npm, and
the public npm registry. Docker, curl and Bash are needed for the full smoke
procedure; the first block needs only Node.js/npm. Docker pulls and registry
audit require network access to the respective registries. Use your existing
local images/cache when registry access is limited; do not treat stale security
information as a current audit.

## 1. Core gates

```bash
set -euo pipefail
git rev-parse HEAD
node --version
npm --version
npm ci --ignore-scripts --no-audit --no-fund --legacy-peer-deps
git diff --exit-code -- package.json package-lock.json
npm run lint
npm run format:check
npm run check
npm run test:coverage
npm audit --audit-level=high
npm run build
test -s dist/index.js
test -s dist/public/index.html
```

Preserve the actual output (including failure output), exact commit, runtime
versions, and time. Coverage is generated locally in `coverage/`; uploading it
to another service is optional. A failed required gate remains failed.

## 2. Browser and production image gates on an isolated PostgreSQL database

Use a dedicated disposable database only. Never run the forced schema
initialization against a shared or production database. The following Bash
block creates an isolated network and temporary containers with test-only
credentials and loopback-only published ports. It does not provision hosted
services. Port 5000 must be free for the Playwright development server.

```bash
set -euo pipefail
suffix="$$"
network="swarm-verify-$suffix"
db="swarm-pg-$suffix"
app="swarm-app-$suffix"
image="swarm-verify:$suffix"
cleanup() {
  docker logs "$app" 2>/dev/null || true
  docker rm -f "$app" "$db" >/dev/null 2>&1 || true
  docker network rm "$network" >/dev/null 2>&1 || true
  docker image rm "$image" >/dev/null 2>&1 || true
}
trap cleanup EXIT
docker network create "$network"
docker run --detach --name "$db" --network "$network" \
  -e POSTGRES_USER=test -e POSTGRES_PASSWORD=test -e POSTGRES_DB=test_db \
  -p 127.0.0.1::5432 postgres:16-alpine
for attempt in $(seq 1 30); do
  docker exec "$db" pg_isready -U test -d test_db && break
  sleep 2
done
docker exec "$db" pg_isready -U test -d test_db
pg_port=$(docker port "$db" 5432/tcp | head -1 | awk -F: '{print $NF}')
export DATABASE_URL="postgresql://test:test@127.0.0.1:$pg_port/test_db"
export SESSION_SECRET=local-ci-session-secret
export ENCRYPTION_KEY=local-ci-encryption-key
export ENCRYPTION_SALT=local-ci-encryption-salt
# These public/access-denial tests do not need live OAuth or AI-provider keys.
unset REPLIT_DOMAINS REPL_ID OPENAI_API_KEY ANTHROPIC_API_KEY GEMINI_API_KEY
npm run db:push -- --force
npx playwright install --with-deps
CI=true npm run test:e2e
docker build --target runner -t "$image" .
docker run --detach --name "$app" --network "$network" \
  -p 127.0.0.1::5000 \
  -e NODE_ENV=production -e PORT=5000 \
  -e "DATABASE_URL=postgresql://test:test@$db:5432/test_db" \
  -e SESSION_SECRET -e ENCRYPTION_KEY -e ENCRYPTION_SALT "$image"
app_port=$(docker port "$app" 5000/tcp | head -1 | awk -F: '{print $NF}')
url="http://127.0.0.1:$app_port"
for attempt in $(seq 1 45); do
  curl --fail --silent "$url/ready" && break
  sleep 2
done
curl --fail --silent --show-error "$url/ready"
curl --fail --silent --show-error "$url/health"
curl --fail --silent --show-error "$url/" > /tmp/swarm-verify-homepage-$suffix.html
test -s /tmp/swarm-verify-homepage-$suffix.html
status=$(curl --silent --show-error --output /dev/null --write-out '%{http_code}' "$url/api/workflows")
test "$status" = 401 || test "$status" = 503
```

On systems where Playwright OS dependencies are installed separately, use
`npx playwright install` instead of `--with-deps`. No browser project is silently
skipped; a Chromium-only run is partial evidence, not the full browser gate.

## 3. Record evidence

| Gate | Required evidence |
| --- | --- |
| Dependency sync | Clean install and unchanged manifests |
| Lint/format/types | Successful exit status of each command |
| Unit/integration | Test totals, failures, and coverage report |
| Vulnerability audit | Current registry result |
| Build | Successful build, server and browser entrypoint |
| Browser | All configured browser projects and results |
| Production image | Build, readiness, health, homepage and access denial |

Hosted deployment is a separate, explicitly configured acceptance gate. This
procedure does not prove live OAuth or AI models, authenticated CRUD or provider
operations against real services, cross-project interoperability, or deployment
on Vercel, Netlify, Cloudflare, or GitHub Pages. Those capabilities need their
own tests using approved resources and must remain marked unverified until run.
