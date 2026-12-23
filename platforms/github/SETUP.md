# Retired: GitHub-only runtime

The GitHub Pages + Actions + repository SQLite variant is retired. Its required
API and OAuth exchange workflows were removed as part of the PostgreSQL
production-baseline migration. This directory is historical reference only;
do not build, deploy, or restore its runtime workflows.

The previous setup bundled an Actions-write bootstrap PAT into the static
frontend. Never expose a write-capable token through Vite build variables.
If that deployment was ever built with a real SWARM_BOOTSTRAP_TOKEN, revoke
that PAT, remove the repository secret, and audit the affected Actions runs.
This notice does not imply that such a token was definitely configured.

Use the [canonical setup guide](../../docs/SETUP-GUIDE.md) and the
[production-baseline migration record](../../docs/migrations/2026-10-production-baseline.md).
GitHub remains supported for source control and optional CI; the application
uses Express and PostgreSQL for its runtime.
