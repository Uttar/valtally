# Optional space plan policy

Self-hosted Valtally has unlimited operation storage by default. It does not create
trial records or activate space billing. A deployment can opt into the generic
mechanism by configuring `VALTALLY_SPACE_PLAN_POLICY_PATH` to an absolute `.mjs`
or `.js` module exporting a `SpacePlanPolicy` descriptor from the product artifact.
The descriptor provides `apiVersion: 1`, an exact positive decimal `operationLimit`,
and integer `trialCalendarMonths` and `existingSpaceGraceCalendarMonths`. Deployments supply
their own commercial terms, plan names, offers and payment adapters.
The policy loads independently of payment credentials. Removing payment configuration
cannot disable an already configured operation policy.

Access records activation and the zero-inclusive legacy subscription/grant counts
once. New spaces persist their original trial dates at creation. Existing spaces
receive the later of their original trial end and activation grace; lazy reads do
not restart trials. Calendar arithmetic uses UTC, preserves the time of day and
clamps the day at month end. Restoring or deleting journal entries never changes
trial dates. Removing the adapter disables enforcement without erasing that history.

Ledger counts only current posted expense, income and transfer entries. Each
principal and separately posted fee counts independently. Opening balances, deleted
revisions, drafts, previews, provider history and configuration do not count.
Ledger's exclusive space lock serializes writers with entitlement mutations. The
outer tenant transaction measures its entire net change, including internal chunks;
positive growth past the configured limit rejects the entire command with
`operation_limit_reached`. Net-zero and negative changes remain possible above the
limit. Exact counts and limits are decimal strings in HTTP and MCP diagnostics.
A blocked automatic schedule retains its occurrence and cursor and is reconsidered
when capacity or entitlement changes. Existing idempotency and catch-up limits apply.

Webhook dispatch selects one provider revision for both space and legacy handling.
An absent optional capability falls back to the legacy v1 handler; an invalid
configured capability fails without falling back.

The additive `spaceSubscriptions` provider capability manages immutable
space/payer bindings and explicitly selected offers. A persisted checkout intent,
complete offer and mode precede provider effects. An uncertain attempt is retried
only with the same identifier within its safe horizon. A verified persisted
checkout session is required to establish a subscription binding. Signed events
refresh authoritative finite paid periods; refunds and disputes can revoke payment
entitlement without revoking independent complimentary grants. `checkoutAvailable`
may disable new checkout while reads, portal and cancellation remain available.

Members see plan/usage and permitted actions, never payer identity or provider IDs.
Member and payer responses expose `entitlement_state`: `confirmed`, `suspended`,
`revoked` or `none`. The retained `paid_until` alone does not promise access; paid
access requires a confirmed state and a future deadline. Archived payer history
reports `none`, while retaining its historical payment period. Complimentary access
remains independent of this payment state.
An owner can cancel future renewal; only the payer opens its portal, and interval
changes require both owner and payer authority. `/account/billing` works without a
space membership. Payment history remains payer-scoped after space erasure. Account
erasure refuses unresolved payment intents or renewable subscriptions and completes
provider cleanup through the existing durable deletion worker.

Legacy actor subscriptions and grants remain actor-only admission exceptions until
explicit acknowledged owner mapping. Mapping is recorded permanently even if the
target space is later erased. Complimentary grants never create a subscription.
Hosted policy prevents new actor grants; the operator space grant API uses current
operator authority, ETags, the Ledger lock and an immutable event. Grants may be
permanent or use `duration_months` (1–120); omitted/null retains permanent behavior.
The server persists a fixed UTC calendar deadline and returns `expires_at`.
Expiration never renews on read, resets a trial or revokes independent paid access.
Legacy mapping preserves a grant's original finite deadline. The generic actor grant
API retains the same duration option outside hosted policy cutover. Generic self-hosted
plugin entitlement contracts remain available when no policy adapter is installed.

HTTP schemas and generated clients include optional billing routes for deployments.
Handlers return 404 without policy. The general MCP profile exposes browser-only
handoffs for billing, not payment authority. The financial MCP profile excludes
these management tools. UI composition may provide `BillingSettings`,
`AccountBillingSettings` and `SessionNavigation`; the default product has no billing
panel. Runtime and installed skills preserve source progress on typed quota errors.
