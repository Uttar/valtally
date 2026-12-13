# Dependency decisions

Exact versions are pinned in package manifests/lockfiles and image digests in Docker
and Compose. This reference records retained choices, not current vulnerability
qualification. Extended scans run only under the [verification policy](delivery-quality.md).
New dependencies need rationale, alternatives, footprint, license/security/cost and a
removal path. Feature-specific choices also live with their owner documentation.

## Transitive security fixes

The pinned Node 24.24.0 Bookworm image still needs the December Debian security
rebuilds of glibc, PAM, util-linux, zstd and zlib. Upgrade only the installed
packages at exact versions in the common base via the signed Debian archive.
No new services, package families, licenses or runtime permissions are added.
The extra layer costs build time and disk space. Remove it when a scanned base
digest includes all the fixes. If versions expire, qualify the replacement pins.

The December 12 extended scan identified fixed advisories in cross-spawn 7.0.6,
ws 8.21.0 and React Router 8.3.0. Pin cross-spawn 7.1.1 in the product and
independent development workspace, and ws 8.23.0 under CCXT. Remove these
overrides as their owners select patched versions. Both retain their MIT
licenses and existing roles. The read-only adapter continues to use REST.
React Router 8.5.1 retains navigation and draft blocking in the same major
release. This introduces its MIT-licensed route-pattern 0.22.1 dependency
(about 217 kB unpacked, no runtime dependencies or install hook). Replacing
the router would require reworking protected navigation. The parser is
bundled locally and adds no service, outbound access or usage charges.
Test URL matching and blocked navigation with the browser suite. The parser
can go when the router drops it or is replaced.

The 2026-11-04 full scan found fixed HIGH advisories in CCXT's pinned Undici 7.29.1
and the MCP SDK's Express dependency on body-parser 2.3.0. Narrow pnpm overrides select
Undici 7.30.1 and body-parser 2.4.0 for those exact parent versions, retaining their
existing major versions and MIT licenses. No direct dependency or capability is added;
body-parser's existing qs dependency moves to its required patched range. Updating the
whole CCXT or MCP SDK would introduce unrelated changes. Remove each override when its
upstream owner selects the patched version, then qualify the frozen lockfile and image.
See the [Undici release](https://github.com/nodejs/undici/releases/tag/v7.30.1) and
[body-parser advisory](https://github.com/expressjs/body-parser/security/advisories/GHSA-27r3-jxmh-p828).

The November review also pins Zod 4.6.6 for the MCP SDK and its schema conversion
peer, js-yaml 4.3.2 for Orval, and source-map-js 1.2.2 for PostCSS. Remove the
overrides when a frozen resolution from the parent packages retains the fixes.
See the [Zod advisory](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5).

## Deployed/build inputs

The reproducibility verifier reads the decision headings and one-line entries below.

- 2026-10-12: **Deployed image and build-tool decisions.**
  - `node:24-bookworm-slim` provides the common build/runtime base. Alternatives: Alpine changes libc; distroless removes tools needed by build/verification. Footprint: shared Debian base layers. License: Node MIT plus base-package licenses. Security and supply chain: immutable digest covering the Node runtime and Debian package versions. Runtime and upgrade cost: image layers and reviewed digest/package updates. Removal: update the Dockerfile base and qualify consumers.
  - `postgres:17-alpine` provides PostgreSQL persistence and first-run provisioning. Alternatives: larger Debian image or custom provisioning image. Footprint: one database service and retained volume. License: PostgreSQL plus Alpine package licenses. Security and supply chain: official digest-pinned image and least-privilege role initialization. Runtime and upgrade cost: database resources; major upgrades require explicit data migration. Removal: update Compose/database compatibility and preserve retained data.
  - `docker/dockerfile:1` pins BuildKit frontend semantics. Alternatives: host-dependent built-in frontend. Footprint: build time only. License: Apache-2.0. Security and supply chain: immutable frontend digest; BuildKit is required. Runtime and upgrade cost: none at runtime, reviewed digest update/rebuild. Removal: change the Dockerfile syntax directive and unsupported build features together.
  - `corepack` provisions the manifest-pinned pnpm for builds. Alternatives: a second global pnpm version declaration that can drift. Footprint: toolchain only. License: MIT for Corepack/pnpm. Security and supply chain: exact packageManager and frozen lockfiles; package managers are excluded from release runtime. Runtime and upgrade cost: no serving cost, reviewed tooling/lockfile updates. Removal: replace provisioning while retaining one authoritative version pin.
  - `aquasec/trivy` scans source and saved images during explicitly requested extended checks. Alternatives: ambient host scanner/version or an unrelated hosted service. Footprint: verification container and private scanner data. License: Apache-2.0. Security and supply chain: digest pin, isolated network/source phases, strict coverage and canary checks. Runtime and upgrade cost: none in product; scanner/database preparation for requested checks. Removal: requires an approved replacement for existing supply-chain safeguards, not deletion of the gate.

## Product packages

Exact direct/transitive versions remain in the lockfiles. These one-line notes preserve
the same mechanically checked decision coverage as the former foundation plan.

- 2026-10-12: **Product dependency decisions.**
  - `@modelcontextprotocol/sdk` — Official MCP v1 server transport and schemas. Alternatives: hand-maintained protocol transport or a breaking v2 migration. Footprint: existing SDK and its unchanged dependency graph. License: MIT. Security and supply chain: 1.32.1 replaces 1.31.0 to include upstream same-origin client redirect and task-session isolation fixes; Valtally uses the server transport without experimental task stores or client transports. New optional SDK capabilities remain disabled. Runtime and upgrade cost: existing MCP serialization and HTTP transport; exact pin and frozen install, no new service. Removal: replace the MCP transport and retain discovery, authentication and tool contract coverage.
  - `fastify` — Schema-driven HTTP routing. Alternatives: Express or custom node:http handlers. Footprint: server framework/router dependencies. License: MIT. Security: untrusted HTTP validation and admission. Runtime/bundle cost: server request processing. Removal: replace HTTP integration without changing domain owners.
  - `pg` — PostgreSQL driver. Alternatives: an unsupported Kysely driver. Footprint: server connection pools and driver dependencies. License: MIT. Security: private DB credentials and parameterized transport. Runtime/bundle cost: server sockets/query transport. Removal: replace database pool construction and consumers.
  - `kysely` — Typed parameterized query construction. Alternatives: handwritten SQL throughout services. Footprint: no transitive runtime packages. License: MIT. Security: authorization and RLS remain separate. Runtime/bundle cost: server query construction. Removal: replace query owners and preserve transaction context.
  - `pino` — Structured event projection. Alternatives: ad-hoc console or a broader transport framework. Footprint: server logger dependencies. License: MIT. Security: allowlisted safe fields before logging. Runtime/bundle cost: JSON serialization. Removal: replace logging.ts and retain privacy regressions.
  - `@node-rs/argon2` — Argon2id password hashing. Alternatives: changing the password scheme or another native wrapper. Footprint: platform native binary. License: MIT. Security: password hashing and binary provenance. Runtime/bundle cost: bounded password-hash CPU/memory. Removal: migrate password verification before replacing the hash owner.
  - `@sinclair/typebox` — Shared runtime schemas and TypeScript types. Alternatives: separate handwritten schemas and interfaces. Footprint: schema library. License: MIT. Security: untrusted input and response contracts. Runtime/bundle cost: schema generation/validation. Removal: replace schemas and every generated consumer together.
  - `@fastify/type-provider-typebox` — Bind Fastify static types to schemas. Alternatives: manual handler casts. Footprint: small type-provider package. License: MIT. Security: prevents static/runtime request drift. Runtime/bundle cost: primarily typing. Removal: replace HTTP type-provider integration.
  - `@fastify/cookie` — Cookie parsing and serialization. Alternatives: custom credential-header parsing. Footprint: Fastify plugin and parser. License: MIT. Security: session and CSRF cookie boundary. Runtime/bundle cost: per-request cookie processing. Removal: replace session HTTP cookie integration.
  - `react` — React and React DOM for the established UI. Alternatives: custom DOM/view framework. Footprint: browser UI runtime. License: MIT. Security: untrusted text remains escaped and credentials scoped. Runtime/bundle cost: browser rendering/bundle. Removal: replace web view owners and preserve accessibility/draft behavior.
  - `react-router` — URL-addressable navigation. Alternatives: custom history and transition handling. Footprint: browser router runtime. License: MIT. Security: protected drafts and route admission. Runtime/bundle cost: navigation/bundle. Removal: replace route owners and shared navigation guard.
  - `@tanstack/react-query` — Scoped server-state caching. Alternatives: custom cache and fetch lifecycle. Footprint: browser cache runtime. License: MIT. Security: clear private state on sign-out and preserve scope isolation. Runtime/bundle cost: cache memory/bundle. Removal: replace query owners and cleanup contract.
  - `react-intl` — Complete ICU user messages. Alternatives: custom translation runtime. Footprint: FormatJS locale/message dependencies. License: MIT. Security: catalog markup and parameter allowlists. Runtime/bundle cost: localized browser rendering. Removal: replace message declarations, catalogs and formatters together.
  - `vite` — Vite with React plugin for web builds. Alternatives: custom bundler pipeline. Footprint: development build dependencies. License: MIT. Security: generated asset provenance and build-time execution. Runtime/bundle cost: build time only. Removal: replace web build and server asset-serving contract.
  - `babel-plugin-formatjs` — Static message extraction/IDs. Alternatives: handwritten translation identifiers. Footprint: build-time Babel plugin. License: MIT. Security: statically reviewed message declarations. Runtime/bundle cost: build time only. Removal: replace extraction, shared IDs and catalogs together.
  - `@fastify/swagger` — Generate OpenAPI from registered schemas. Alternatives: hand-maintained API document. Footprint: server registration/generator dependencies. License: MIT. Security: API schema/output accuracy. Runtime/bundle cost: schema generation. Removal: replace contract generation without source/client divergence.
  - `orval` — Generate browser clients from OpenAPI. Alternatives: handwritten duplicate client schemas. Footprint: development generator dependencies. License: MIT. Security: generated request/response compatibility. Runtime/bundle cost: generation time only. Removal: replace client generator and its consumers.
  - `@playwright/test` — Playwright and axe for browser/accessibility regressions. Alternatives: source-only UI checks. Footprint: test runner/browser and axe packages. License: Apache-2.0 / MPL-2.0. Security: synthetic data and isolated test instances. Runtime/bundle cost: explicit extended browser execution. Removal: replace equivalent browser/accessibility coverage before removing.
  - `@babel/core` — Run FormatJS transformation with current Vite tooling. Alternatives: a custom extraction transform. Footprint: build-time compiler dependencies. License: MIT. Security: build-time source processing. Runtime/bundle cost: build time only. Removal: replace FormatJS/Vite bridge.
  - `@types/react` — React/React DOM static declarations. Alternatives: ambient handwritten types. Footprint: development declarations. License: MIT. Security: type safety is not runtime authorization. Runtime/bundle cost: compile time only. Removal: replace component typing with the UI framework.
  - `@formatjs/intl-localematcher` — Canonical BCP 47 locale matching. Alternatives: custom locale negotiation. Footprint: shared matcher implementation. License: MIT. Security: bounded supported-locale resolution. Runtime/bundle cost: locale selection. Removal: replace resolver and fallback regressions.
  - `@formatjs/cli` — Catalog extraction/compilation/pseudolocales. Alternatives: custom translation build scripts. Footprint: development CLI dependencies. License: MIT. Security: catalog syntax and placeholder consistency. Runtime/bundle cost: build time only. Removal: replace extraction/compilation and catalog outputs.
  - `eslint-plugin-formatjs` — Static localization rules. Alternatives: custom imitation lint rules. Footprint: development ESLint plugin. License: MIT. Security: detect missing descriptions and dynamic/fragmented messages. Runtime/bundle cost: lint time only. Removal: replace relevant localization coverage.

Other maintained decisions: [local navigation/GDP](developer-tools.md),
[crypto adapters](crypto-data-adapters.md)
and [market data](crypto-market-data.md). Historical measurements and rollout evidence
are outside the repository; current manifests and executed checks establish state.
