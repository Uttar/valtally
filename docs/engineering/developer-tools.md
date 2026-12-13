# Local developer tools

These optional tools navigate source; they do not replace product verification.
Use the product's Node 24 and pnpm 11.28.13. Each worktree needs its own dependencies
and index; the root product install does not prepare this independent workspace.

```sh
DO_NOT_TRACK=1 pnpm --dir tools/development install --frozen-lockfile --ignore-scripts
pnpm --dir tools/development codegraph status
pnpm --dir tools/development codegraph init --yes
```

Initialize only when needed. Keep `allowBuilds.esbuild: false`; do not approve lifecycle
scripts to bypass a setup refusal. Nothing is installed globally or shipped in the
product image. The independent manifest/lockfile pins CodeGraph and LikeC4.

## Code navigation

```sh
pnpm --dir tools/development codegraph sync
pnpm --dir tools/development codegraph query createTransactionsService --limit 3 --json
pnpm --dir tools/development codegraph explore "createTransactionsService::commitInContext" --max-files 3
```

Use the local wrapper: it disables telemetry, update checks and automatic downloads
and refuses global install/upgrade/uninstall. Sync after edits and branch changes.
Keep `.codegraph/` local; never index operator data or copy another branch's index.
Ignore patterns are not a secret detector, and indexed source enters model context.

Start with exact symbols and bounded results. Cross-file/Fastify edges are best effort;
confirm financial/security conclusions in source/tests. Read uncovered SQL/config/docs
directly. If unavailable, use scoped `rg` instead of turning the task into tooling work.
The optional `codegraph ui --read-only --no-open` viewer stays on loopback.

## Static architecture viewer

Authoring commands, separate from task qualification:

```sh
pnpm --dir tools/development architecture:build
python3 -m http.server 4178 --bind 127.0.0.1 --directory dist/architecture
```

Open <http://127.0.0.1:4178/>. Choose another free port instead of stopping an unrelated
service. Do not use LikeC4's development server: its unrestricted `/@fs/` endpoint
exposes source. The static build contains escaped, allowlisted committed source evidence
and an exact commit; dirty evidence source is refused. Maintain `model.c4`/`views.c4`
when architecture changes. Generated source pages are local artifacts, not financial data.

Owned output directories are recreated. Unmarked paths/symlinks are refused rather
than adopted; inspect and preserve them before retrying. `.generated/` and `dist/`
are ignored. No cloud upload or broader source serving is authorized.

## GDP authorization tools

The independent workspace pins `@gdp-ts/core`, ESLint and its TypeScript parser for
optional `gdp:lint`, `gdp:lint:strict` and `gdp:lint:pilot` diagnostics. They use
`gdp-eslint.config.js` and the product's `gdp-pilot-files.js`. Exit 1 means findings;
exit 2 means a tool/configuration failure. These are not additional task gates.
Raw ESLint JSON can contain full source; keep it private and report aggregate findings.

The Accounts creation path also uses GDP in the product runtime. Its membership prover
binds a fresh frozen proof to checked actor/space/transaction wrappers and immutable
values; Ledger validates that binding before effects. Types/brands do not replace
runtime scopes, RLS or locks. The vendored [manual](../../tools/development/gdp-ts/SKILL.md)
and [provenance](../../tools/development/gdp-ts/PROVENANCE.md) stay with their license.

## Dependency/removal decisions

CodeGraph/LikeC4 are MIT local tools, selected over a second coding client/custom or
hosted graph UI. Cost is independent dependencies, disk/indexing and model upkeep;
no API key, subscription or runtime product capability is added. The platform bundle
has an embedded runtime beyond the outer lockfile. GDP uses upstream rules instead
of custom imitation; proof boundaries still need source review.

Remove optional tools by stopping only their processes and deleting owned ignored
indexes/output/tool dependencies plus corresponding manifests/config/docs in a reviewed
change. Do not globally uninstall or alter product data. Removing the runtime GDP path
also requires replacing Accounts/Ledger proof consumers, lint presets/type fixtures,
package entries and the version-specific `.pnpmfile.mjs` peer omission/Docker copy,
then regenerating lockfiles. There is no database migration for tool removal.
