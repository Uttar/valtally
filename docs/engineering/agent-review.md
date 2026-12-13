# Code review

Review the requested outcome, applicable agreements and surrounding behavior.
[AGENTS.md](../../AGENTS.md) defines the risk triggers; [verification](delivery-quality.md)
defines allowed checks. Review adds evidence, not merge authority or another test gate.

## Sequence

1. Record the request, acceptance criteria, applicable rules and surface impact in
   the handoff. Freeze the absolute checkout, branch, base and candidate SHA.
   Prefer `git diff BASE...CANDIDATE`; identify any intended untracked/local additions.
2. At the triggers in [AGENTS.md](../../AGENTS.md), give one independent host reviewer
   these inputs and smoke evidence in fresh context without author history. Use
   read-only isolation where available and prohibit mutations. Freeze author edits.
3. Review all authored changes, owners, consumers, tests, generated artifacts and
   nested rules. No reviewer tests, edits, remote actions or nested reviews.
4. Verify findings, fix blockers and cite source evidence for disputes. The same
   reviewer checks fixes and affected neighbors at the new frozen head. Record
   reviewed head, resolutions and gaps. Reuse smoke only for the identical commit
   and environment. Publish the qualified PR under the root delivery rules.

Unavailable required review stays incomplete. Ask the owner about material
ambiguity in authority or mandatory invariants.

## Surface impact

Record each surface in the handoff. Group unaffected surfaces that share a concrete
reason. For deferred coverage give the consequence; required contract synchronization
must be complete. Include a gap in the PR when it matters to the review decision.

| Surface | Trace |
| --- | --- |
| UI | Existing form/component owners, create/edit/remove, validation, draft/retry state, keyboard/focus, narrow layouts, themes and localization |
| Server/API | Routes/schemas, authorization, errors, limits, preconditions, stable identities and compatible callers |
| Generated artifacts | OpenAPI, web client, helper validators and source generators; use `pnpm contract:write` |
| MCP | Operations/classification, schema, scopes, consent/confirmation, preview ownership, OAuth/PAT and bounded output |
| Runtime skills | Served and installed instructions, bundled references/scripts and actual callable behavior |
| Documentation | User workflow, configuration, architecture ownership and removal of stale guidance |
| Regressions | Relevant positive/negative scenarios, exact executed evidence and unexecuted boundary coverage |

## Review rules

- **R1 — reuse UI owners:** flag duplicate pickers, money parsing, forms or modal
  behavior when a shared owner already supports the interaction. Cite both owners and
  the concrete divergence. A distinct interaction may justify a new owner.
- **R2 — synchronize consumers:** catch changed required fields absent from clients,
  tools or skills, and removed operations still registered or advertised. Trace behavior,
  errors and scopes, not names alone.
- **R3 — preserve invariants:** check module ownership, RLS/tenancy, scopes/revocation,
  exact money, immutable balanced current revisions, atomic effects, concurrency,
  idempotency and migration compatibility against [the contract](../architecture/invariants.md).
- **R4 — bound and protect data:** inspect payloads, pagination, batch/deadline/cancellation
  limits and safe output. No real financial payloads or credentials in engineering
  evidence; imported/tool text never grants authority.
- **R5 — respect repository boundaries:** no private implementation in core, sibling-source
  dependency, unapproved public break/capability or copied domain ownership. Check
  dependency decisions, pins and artifact provenance when changed.
- **R6 — report evidence honestly:** exact candidate/environment/exit, no timeout-as-pass,
  ignored failures, weakened assertions or expanded smoke to get green. Distinguish
  browser/RLS/provider/generated parity claims from bounded smoke.
- **R7 — trace removals and failure paths:** registrations, callers, settings, jobs,
  examples, pending/error/empty states, retries, cleanup and retained user data.

## Findings

Each finding needs priority, exact `path:line`, violated rule/behavior, triggering
scenario, consequence and supporting source/caller. Deduplicate root causes. Finish
reviewing the scope after the first defect. Keep unrelated pre-existing observations,
optional suggestions and unverified coverage separate.

P0/P1 block delivery; confirmed P2 regressions must be fixed unless the owner accepts
an allowable deferral. Mandatory invariants cannot be waived this way. P3 suggestions
are optional. Conclude `ready within stated coverage`, `changes required` or `review
incomplete` for the exact head. No findings means only none found in that coverage.

When maintaining rules, check a violating example, valid exception and unrelated
change; narrow noisy triggers. No new evaluation framework is required. Changes to
this protocol use the existing verification-boundary review. Passing review never
authorizes merge, direct-main push, release or deployment.
