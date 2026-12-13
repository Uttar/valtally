# Synthetic local demo

This deterministic fixture contains 25,000 current non-opening operations dated
2021-09-14 through 2026-09-13, six nonzero opening entries and revision history.
All people, account activity and execution amounts are fictional. EUR, USD and BTC
remain exact separate units; fixed dates never silently shift with deployment time.

`generate.js` computes candidates and expected balances using integer atoms.
`seed.js` initializes an empty instance through public APIs, promotes five files in
bounded incremental groups and exercises idempotent replay. It refuses an initialized
instance; it never writes SQL, resets a database or resumes a partial seed.

## Create a separate instance

Use Linux, Node.js 22+ and Docker Compose with a locally built release image from the
selected product commit. The deployer uses configured Compose and the image's Node 24;
it does not build/pull an image or publish beyond loopback.

```sh
node tools/demo/deploy.js /absolute/private/path/valtally-synthetic-demo valtally:<checked-commit>
```

The fresh state directory must be outside the checkout. It contains private credentials,
`login.json`, resource identity in `deployment.json` and aggregate `result.json`.
Each attempt has its own project/volume. Never target retained/shared user data.
Treat subsequent human edits as retained unless the owner explicitly requests a reset.

Failure leaves resources for diagnosis. Inspect exact ownership before cleaning an
unused disposable attempt; do not reseed a partial database. Retry with a fresh state
directory. External exposure requires a separately configured HTTPS proxy/runbook;
never forward the database or treat an application port as a TLS deployment.

## Coverage and maintenance

The fixture demonstrates journal filters, exact balances, income/expenses, transfers,
services/wallets, references, archive/revision history, reports, import and locale/theme
switching. It does not qualify budgets, schedules, live banking/rates or subscription
billing. Generator and database regressions are in the existing verification gates;
they run under the [normal verification policy](../../docs/engineering/delivery-quality.md).

To update a retained synthetic fixture's service structure after updating its application:

```sh
node tools/demo/update-services.js /absolute/private/path/valtally-synthetic-demo
```

The updater validates loopback, fixture identity/accounts and catalog entries. It reuses
IDs, preserves extra user resources and compares current transactions/transfers/balances
before and after. Do not edit concurrently. Commands are individually version-checked;
the whole update is not one transaction, so failure may leave partial configuration
progress. Inspect before retrying. Existing financial history is not reset.
