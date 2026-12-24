# Multi-platform deployment

The production baseline is the provider-neutral Node.js/Express service,
React/Vite frontend and standard PostgreSQL database. Run the application
and API on the same origin; deploy behind HTTPS with secrets supplied at
runtime. The GitHub-only application data plane is retired.

## Baseline without a paid deployment provider

Follow the [canonical setup guide](../SETUP-GUIDE.md) with Node 22 and a local
or already-provisioned PostgreSQL instance. Apply the schema and run the
full build and test suite. Use the [self-hosted deployment guide](./SELF_HOSTED_DEPLOYMENT.md)
to configure a persistent server. The Node host includes an in-process
scheduler and a WebSocket server.

## Provider-specific alternatives

| Platform | Deployment status |
| --- | --- |
| Self-hosted Node | Canonical target, verify on the actual host |
| Vercel | Opt-in serverless target; no default paid cron; verify timeouts and missing persistent WebSockets |
| Netlify | Opt-in alternative variant; verify function routing and persistence |
| Cloudflare | Alternative adapter; verify API/schema conformance before release |
| GitHub Pages | Static documentation only; application deployment retired |

A serverless deployment must choose a single optional external scheduler if
scheduled execution is required. Never enable it alongside another scheduler
for the same database. See [scheduling](../SETUP-GUIDE.md#scheduling).
Long-running workflows and live WebSocket transport require a persistent
runtime or a separately validated adapter.

Optional provider deployments must not gate core CI. GitHub Actions
Netlify/Vercel deployment workflows are manual opt-in only, requiring explicit
repository settings and existing credentials. No paid service is provisioned
by default.

## Acceptance

For each deployed target, verify database connectivity, health/readiness,
authentication/authorization, protected API access, browser smoke tests,
workflow execution/cancellation, schedule behavior and documented resource
limits. Never mark a static frontend upload or a successful build as evidence
of operational deployment.

See [GitHub Pages status](./GITHUB_PAGES_DEPLOYMENT.md) and the
[production-baseline migration record](../migrations/2026-10-production-baseline.md).
