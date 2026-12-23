# Production-baseline migration

## Decision

`Universal-Standard/PROJECT-SWARM` is the canonical SWARM repository. The
runtime data plane is the PostgreSQL-backed Express application. The former
repository SQLite/GitHub-Actions data plane is retired.

## Changes in this baseline

- Provider SDK clients are initialized lazily, so health checks and frontend
  startup do not require provider credentials. Provider calls still fail closed
  with an explicit configuration error when no key is available.
- The serverless scheduler evaluates `nextRun` before executing a schedule and
  coalesces overlapping ticks within a process. Deployments with multiple
  independently-triggered application instances must use one scheduler trigger
  or add a shared lease before enabling concurrent tick producers; the current
  per-process guard is not a distributed lock.
- SQLite database-writing and SQLite-dependent GitHub workflows were removed.
- Scheduling is represented by the authenticated `/api/cron/tick` endpoint,
  and an optional GitHub Actions or other external HTTP trigger. No Vercel
  cron is configured by default; this removes deployment dependence on a
  provider's paid cron interval. Always-on Node hosts retain their scheduler.
- Retired GitHub-only frontend deployment workflows were removed and their
  Vite configuration now fails explicitly. The legacy setup surface must not
  accept a bootstrap write token; revoke any previously published token.
- Retired GitHub-only architecture documents were replaced with migration
  markers so old links do not silently describe an unsupported system.
- CI formatting is scoped to maintained application source and configuration,
  while generated and historical material is not treated as executable source.

## Deployment migration

1. Provision PostgreSQL and apply the current schema before deploying.
2. Configure `DATABASE_URL`, `SESSION_SECRET`, `ENCRYPTION_KEY`, and the AI
   provider credentials required by the deployed workflows.
3. Configure `CRON_SECRET` on the application and scheduler when schedules are
   enabled.
4. Do not restore `swarm.db`, `.swarm-data/`, or the deleted database-writing
   workflows.
5. Validate `/health`, `/ready`, and one authenticated workflow execution after
   deployment.

Historical SQLite data requires an explicit, reviewed export/import migration;
this baseline does not fabricate a migration from a database file that is not
present in the canonical repository.

## Open production release acceptance blockers

Recovery issue [#213](https://github.com/Universal-Standard/PROJECT-SWARM/issues/213)
tracks the full release gate. The default baseline suite is a transitional
integration gate; it is not a production-ready certification. Run
`npm run test:release` to execute all unit/integration suites, followed by
Playwright, security audit, type-check, lint and production build.

Independent audit of the four previously excluded suites at commit
`e3dde81ae5e95491ef7efde74aa79b2c1fbfca60` (local temporary Vitest config,
no source changes) executed 106 tests: **65 passed, 41 failed**.

| Suite | Result | Required remediation |
| --- | --- | --- |
| Webhooks | 35/35 passed | Re-enabled in default baseline gate. |
| Workflow version | 15/42 passed | 27 failures (restore/compare/tag/stats/export and fixture/schema drift). Reconcile with [PR #143](https://github.com/Universal-Standard/PROJECT-SWARM/pull/143), validate actual persistence behavior. |
| Workflow layout | 14/21 passed | 7 failures (async result treated as array and conflicting negative-grid expectations). Validate against the runtime contract and restore coverage. |
| Cost tracker | 1/8 passed | 7 failures (test/mock fields diverge from persisted prompt/completion token and cost fields). Fix contract and ensure actual cost accounting is exercised. |

These failures are **RED** release acceptance debt, not skipped-success checks.
No release may be certified as production ready until the full gate passes and
real infrastructure-dependent checks are verified. All original tests remain
in the repository and runnable via the release config.
