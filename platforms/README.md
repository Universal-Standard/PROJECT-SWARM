# PROJECT-SWARM deployment adapters

The canonical runtime is the root Express/PostgreSQL application. These
alternative deployment sources are retained for interoperability work.
They are not production-certified until target-specific acceptance tests pass.

| Path | Status | Runtime |
| --- | --- | --- |
| Repository root | Canonical baseline | Express + PostgreSQL |
| `cloudflare/` | Alternative; verification required | Worker + D1 |
| `netlify/` | Alternative; verification required | Node function + PostgreSQL |
| `vercel/` | Alternative; verification required | Node function + PostgreSQL |
| `github/` | Retired, historical only | Former Pages/Actions/SQLite approach |

The [retired GitHub platform](github/SETUP.md) cannot be deployed: its Actions
API workflows have been removed. Do not provide a bootstrap PAT or restore
runtime state in Git. GitHub Pages alone cannot satisfy the canonical frontend's
same-origin authenticated API and is not a full application deployment.

Start with the [canonical setup guide](../docs/SETUP-GUIDE.md). Provider-specific
setup references: [Cloudflare](cloudflare/SETUP.md), [Netlify](netlify/SETUP.md),
[Vercel](vercel/SETUP.md). Evaluate their current plan limits before opting in.
Do not assume older descriptions of free tiers guarantee ongoing availability.
