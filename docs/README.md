# Documentation

Start with [README](../README.md) to run Valtally or [Contributing](../CONTRIBUTING.md)
to change it. Read individual references when the task needs them.

## Operate an instance

| Topic | Reference |
| --- | --- |
| Install, configure secrets, create the owner | [Configuration](operations/configuration.md) |
| Connect ChatGPT or another MCP client | [Self-hosted MCP](operations/self-hosted-mcp.md) |
| Local helper, selected-file imports and skill installation | [Runtime skill](operations/runtime-skill.md) |
| Logs and aggregate tool usage | [Logging](operations/logging.md), [MCP usage](operations/mcp-usage.md) |
| Shared market prices | [System rates](operations/system-rates.md) |
| Optional PostgreSQL read routing | [Read replicas](operations/read-replicas.md) |

## Change the product

| Topic | Reference |
| --- | --- |
| Module and repository ownership | [Architecture](architecture/README.md) |
| Money, tenancy, transactions and authorization | [Invariants](architecture/invariants.md) |
| Exact public API | [OpenAPI](../openapi/valtally-v1.json) |
| Verification and independent review | [Checks](engineering/delivery-quality.md), [review](engineering/agent-review.md) |
| Local navigation and host continuity | [Developer tools](engineering/developer-tools.md), [agent hosts](engineering/agent-development.md) |
| UI owners and localized input | [UI patterns](engineering/ui-patterns.md), [visual design](engineering/ui-design-checklist.md), [internationalization](engineering/internationalization.md), [appearance](../apps/web/APPEARANCE.md) |
| Optional deployment policy | [Space policy and billing mechanism](engineering/space-plan-policy.md) |
| Plugins | [SDK and lifecycle](engineering/plugins.md) |
| Imports | [EasyFinance CSV](engineering/easyfinance-csv-v1.md), [bank connections](engineering/bank-connections.md) |
| Crypto | [Provider contract](engineering/crypto-providers.md), [adapters](engineering/crypto-data-adapters.md), [market data](engineering/crypto-market-data.md) |
| Receipts | [Unconnected OCR adapter](engineering/receipt-ocr.md) |
| Dependency rationale and synthetic examples | [Dependencies](engineering/dependencies.md), [demo tools](../tools/demo/README.md) |

## Maintained data and provenance

[Tenancy conformance](engineering/tenancy-conformance.md) contains generated registry
tables consumed by the verifier. [Service catalog](reference/service-catalog.md)
explains the source seed and icon manifests. These are maintained inputs, not old
reports. Keep them aligned with their source/consumers.

Historical plans, audits and screenshots are not current contracts and do not belong
in this tree. Runtime agent skills and third-party license/provenance records remain
next to their executable packages.
