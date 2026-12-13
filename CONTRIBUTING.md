# Contributing

Use Node.js 24 and pnpm 11.28.13. From a fresh checkout:

```sh
pnpm install --frozen-lockfile
./scripts/verify.sh smoke
```

For a running app, use the Docker quick start in [README](README.md). Keep real
financial files, provider credentials and operational configuration outside the
source tree. Development and test fixtures use synthetic data.

## Find the owner

| Change | Start here |
| --- | --- |
| HTTP, authorization, persistence | `apps/server/src/`, [architecture](docs/architecture/README.md), [invariants](docs/architecture/invariants.md) |
| UI, forms, localization | `apps/web/src/`, [UI rules](apps/web/AGENTS.md), [UI patterns](docs/engineering/ui-patterns.md) |
| MCP and helper | `apps/server/src/mcp/`, `apps/agent/`, [runtime guide](docs/operations/runtime-skill.md) |
| Deployment configuration | `docker/`, `compose*.yaml`, [configuration](docs/operations/configuration.md) |
| Other product contracts | [Documentation index](docs/README.md) |

Use existing components and domain services. Engineering text is English; product
messages follow the [i18n contract](docs/engineering/internationalization.md). [Developer tools](docs/engineering/developer-tools.md)
provide optional local code navigation and an architecture viewer.

## Make a change

Start from fetched `origin/main` in an isolated branch/worktree. Describe the
outcome and constraints. Update behavioral regressions and synchronize contracts
with `pnpm contract:write` and catalogs with `pnpm i18n:write` when affected.

Qualify the committed candidate with the 120-second local smoke above. GitHub CI
runs its own 30-second profile. [Verification](docs/engineering/delivery-quality.md)
lists coverage limits and opt-in checks. Follow [AGENTS.md](AGENTS.md) for boundary
review and branch/PR delivery. Use the [PR template](.github/PULL_REQUEST_TEMPLATE.md)
and leave the PR open for the owner.
