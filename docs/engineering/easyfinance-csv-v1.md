# EasyFinance CSV Adapter v1 Contract

## Scope

This document is the complete fixed input contract for the fixed-format EasyFinance adapter. It contains protocol literals and structural rules only. It contains no filename or row copied from the owner's export, and production tests must use entirely synthetic values.

This is not a generic CSV profile and creates no compatibility promise for another EasyFinance export shape.

## Record framing

- Encoding is UTF-8; an initial UTF-8 BOM is accepted and ignored but not required.
- LF and CRLF line endings are accepted.
- The field delimiter is semicolon (`;`).
- The quote character is double quote (`"`). A doubled quote escapes a quote inside a quoted field. Delimiters and line endings inside a quoted field follow ordinary RFC 4180 field framing.
- The first logical record is one exact, case-sensitive header. Every later logical record has exactly 15 fields.
- Blank means a zero-length decoded field. Significant non-blank text is preserved exactly; the adapter does not trim or normalize account, category, tag, or comment identity.

## Exact header

The columns, in order, are:

`дата`;`счет откуда`;`счет куда`;`тип операции`;`сумма в валюте по умолчанию`;`валюта по умолчанию`;`сумма в валюте счета откуда`;`валюта счета откуда`;`курс обмена`;`сумма в валюте счета куда`;`валюта счета куда`;`комментарий`;`тэг`;`категория`;`системная категория`

The Cyrillic header and operation values below are external protocol literals, not localized contributor documentation.

## Exact operation values

| Semantic operation | Exact value in `тип операции` |
|---|---|
| Expense | `расход` |
| Income | `доход` |
| Transfer | `перевод со счёта` |

No other value is accepted by adapter v1.

## Lexical rules

- `дата` is exactly `DD-MM-YYYY` and must be a real Gregorian date. It becomes a date-only `effective_date`; no timezone conversion occurs.
- A quantity or rate lexeme is ASCII digits with an optional comma followed by one or more ASCII digits: `[0-9]+(,[0-9]+)?`.
- Signs, exponent notation, grouping separators, decimal points, whitespace, `NaN`, and infinity are rejected.
- Required transaction quantities are strictly positive. A present rate is strictly positive. Canonical decimal conversion is string-only and never uses binary floating point or implicit rounding.
- A currency field is an opaque source label, not assumed to be an ISO code. The adapter removes surrounding ASCII U+0020 spaces, then requires 1–32 Unicode scalar values and rejects control/format characters. Internal characters and case remain exact. Draft mapping binds each resulting source label to an existing or proposed canonical Valtally asset after agent/owner review.

## Shape matrix

| Column | Expense | Income | Same-asset transfer | FX transfer |
|---|---|---|---|---|
| `дата` | required | required | required | required |
| `счет откуда` | required user account | required receiving user account | required source account | required source account |
| `счет куда` | blank | blank | required destination account | required destination account |
| `тип операции` | exact expense value | exact income value | exact transfer value | exact transfer value |
| `сумма в валюте по умолчанию` | required | required | required | required |
| `валюта по умолчанию` | required | required | required | required |
| `сумма в валюте счета откуда` | required | required | required source quantity | required source quantity |
| `валюта счета откуда` | required | required | required | required |
| `курс обмена` | optional advisory value | optional advisory value | blank | required advisory value |
| `сумма в валюте счета куда` | blank | blank | blank | required destination quantity |
| `валюта счета куда` | blank | blank | blank | required destination asset |
| `комментарий` | optional | optional | optional | optional |
| `тэг` | optional single tag | optional single tag | optional single tag | optional single tag |
| `категория` | required expense category | required income category | required provenance text | required provenance text |
| `системная категория` | required | required | blank | blank |

A transfer with blank destination quantity/currency is same-asset. Its destination account must resolve to the source asset; when that account appears only as a destination, the proposal may infer the source asset but must show an owner warning. A transfer is FX only when destination quantity and currency are both present. Partial destination-side presence is invalid.

## Semantic mapping

- Expense posts the source user account against an expense-category backing account in the source asset.
- Income posts the source-named receiving user account against an income-category backing account in the source asset.
- Same-asset transfer uses equal source and destination quantities.
- FX transfer preserves both source and destination quantities and stores their exact rational execution relationship on the journal revision. It does not create a market `PriceObservation`.
- Source and destination account quantities are authoritative economic quantities.
- The default-currency quantity is authoritative transaction-local reporting metadata only. It is not a current market price.
- A supplied rate is advisory. Malformed, zero, or negative is blocking. Failure to reproduce authoritative quantities within source precision is a bounded warning and never rewrites an amount.
- Each non-blank tag field is exactly one tag. No delimiter splitting is attempted.
- For expense/income, `категория` becomes the proposed directional domain category. `системная категория` is retained only in the readable staging candidate for comparison/diagnostics and is purged with staging; it is never promoted as a category, tag, comment or source-link field.
- Transfer `категория` text is likewise readable staging provenance only. It creates no category posting and is purged on promotion/cancel/expiry cleanup rather than retained in the minimized source link.

## Identity and bounds

- The helper computes SHA-256 over exact file bytes and a one-based data-record ordinal. Filename is excluded.
- The server derives keyed file, occurrence, and source-set identities with a purpose-separated HMAC key; unkeyed file digests exist only in staging. A durable keyed file-identity multiset permits only strict addition of new files while proving all previously promoted files remain byte-identical.
- Different ordinals remain different occurrences even when every decoded field is identical.
- Parsing rejects files, records, fields, pages, or aggregate source sets beyond the repository's versioned limits before domain promotion.
- Diagnostics may identify a file handle, one-based record ordinal, column ordinal, and stable code. Parser exception text is never copied into an API error or log.

## Synthetic fixture rule

Fixtures use invented accounts, categories, tags, comments, currencies, dates, and quantities. A fixture may use the exact protocol header and operation values because they define the adapter. It must not copy any owner source row or filename.

## Local analysis profile `easyfinance-local.v1`

The copied Node 24 helper owns the concrete profile in
`apps/agent/src/valtally/scripts/easyfinance-limits.ts`. This is local analysis,
not an import upload or promotion contract. The adapter uses 15 columns, the v0.1
100,000-row ceiling (also across the source set), 64 KiB decoded UTF-8 fields,
200-item pages and a 1 MiB JSON output envelope. It tightens the 250 MiB upload ceiling
to **16 MiB per file and per complete source set**, with at most 16 selected files,
to bound the standalone process's in-memory snapshot. Encoded records are bounded
by `15 * (2 * 64 KiB + 3)` bytes (including quoting/delimiters). Retained serialized
candidates plus analysis are bounded to 64 MiB. These are blocking limits, not
truncation policies. A single candidate that cannot fit with 1 KiB envelope reserve
fails with `source_record_output_limit`; pages otherwise stop before the byte bound
and return the next contiguous offset. Large analysis items fail the same way.

Selection is a startup-only JSON array, at most 16 KiB, of absolute Linux paths
(up to 4096 UTF-8 bytes and 64 segments each). Empty/dot/parent segments and symlinks
at any segment are rejected. Directory descriptors pin traversal through
`/proc/self/fd`; leaf `O_PATH` descriptors are checked as regular files before reopening the pinned
inode read-only/nonblocking, bounded before reading, and checked for size/mtime/ctime changes. All selected
bytes are snapshotted before publishing the socket; handles `f1` through `f16` follow
selection order. No socket command accepts paths, adds files, reparses files, or
changes the snapshot. Restart with a new explicit owner selection to change it.
The inherited PAT is still held/wiped by the existing session owner. This local
selection does not grant additional public API scopes.

Analysis orders file summaries, accounts, currency labels, directional categories,
and single tags by first observation in selected-file/record order. Accounts expose
all observed asset labels; conflicting observations remain conflicts. Same-asset
destination-only inferences carry `source_destination_only_currency_requires_owner`.
Nothing is an approved mapping, and provenance-only system/transfer categories do
not enter the proposed domain category list. Source precision is retained separately
from canonical decimal amounts. Advisory comparison uses source quantity times rate
against the FX destination quantity, or the reporting quantity for expense/income;
an absolute difference above half a unit of the target's original lexical precision
warns. This convention only diagnoses reproducibility; quantities remain unchanged.

Errors expose only stable codes, a file handle (`selection` for set-level failures),
data-record ordinal (0 for the header), and column ordinal where applicable. A file
fails at its first blocking error; no partial file is served. The helper's public
HTTP response bound stays 65,536 bytes; local analysis/transport output is 1 MiB.

## Editable staging profile `easyfinance-staging.v1`

Ingestion owns normalized-candidate validation independently of the local filesystem
parser. It validates exact canonical quantities, Gregorian dates, operation shape,
source labels, provenance and manifest/ordinal continuity, and recomputes advisory
rate warnings. The parser stays outside the server release artifact. Server input
is not trusted because it arrived through the helper. Unpaired surrogates and NUL
text, which cannot be retained as PostgreSQL JSON strings, fail validation without
raw database diagnostics.

A space retains at most 20 unexpired draft/tombstone records. A draft has 1–16
manifest files, at most 16 MiB original source bytes and 100,000 candidates in
selection-file/data-record order. A manifest contains only opaque file handle,
exact byte SHA-256, byte count and data-record count; never a filesystem path.
Each manifest file digest is unique: selecting the same byte-identical file twice
is rejected before any candidate append.
Appends are contiguous, at most 200 candidates under the existing HTTP body bound.
The helper further limits each request page to 65,536 bytes. One candidate or
proposal is limited to 49,152 serialized bytes. Full retained manifest, candidates,
proposals and decisions are limited to 64 MiB, with at most 20,000 proposals and
50,000 mutation versions (one additional terminal cancellation remains possible).
Limits reject content; they never silently skip, truncate or round it.

Only source and destination account legs are checked against the mapped asset scale
and atom capacity. The reporting quantity keeps its exact source precision for comparison.
Append validates declared scales. On excess fractional digits, append, finalization and
decision changes return 422 `validation_failed`. With both `imports:read` and
`configuration:read`, HTTP and MCP expose the first `import_precision` issue containing the
opaque `file_handle`, original one-based `record`, `field`, `allowed_precision` and
`actual_precision`. No value or label is returned. The draft stays at its current version.

Keep the original category label in both the binding and candidates. Check the target
by its full path and direction, then copy its exact ID from the catalog. Never reconstruct
a UUID. Include the category direction. Legacy bindings with a missing or null direction
cannot resolve a directional proposal and require an explicit decision. With `configuration:read`, new sessions check category IDs before upload. A 422
`import_category` gives `category_not_found` or `category_direction_mismatch`. Follow
`errors[].pointer` such as `/bindings/2/id` (third binding) or `/decisions/0/decision/id`.
Refresh the catalog and verify the approved target before correcting it. For multiple
source files, runner row diagnostics add `session_file_handle` for the whole plan.
The draft-local `file_handle` remains `f1` for each single-file range. Exact retries
of an accepted plan keep the same session.

When a session points to an unavailable category or one of the opposite direction,
finalization leaves only that decision unresolved among otherwise valid mappings.
The proposal carries `session_binding_issue` with `invalid_category_id` and the first
affected file handle and record. One explicit revision applies to every row using that
directional proposal in the current draft. The session is immutable. No replacement is
selected automatically. Invalid explicit revisions still fail atomically with HTTP 422.

Finalization proves complete receipt of every manifest ordinal and creates distinct
currency labels, accounts per exact source name/currency, directional categories
and single tags. Source facts never become confirmed owner choices automatically.
A same-asset destination-only inference and conflicting account currencies require
explicit acknowledgement. Account decisions explicitly choose generic asset or
liability role and either no opening or an exact signed zero/nonzero opening/date.
Assets checks proposed definitions read-only against existing codes and every other
chosen definition in the draft, using the same kind/scale/display/network/contract
identity rules as creation. Exact existing reuse is allowed; conflicts reject the
revision without changing its ETag or decisions. These reads share the existing
staging lock and tenant transaction; later preview rechecks newly created codes.
Asset decisions bind identity and scale; category direction cannot silently change;
a tag remains one exact value. FX mappings cannot collapse both currencies to one
asset, nor both sides to one existing account. Only a fully chosen valid mapping
set becomes `ready`; any revision increments the strong draft version.

The public OpenAPI `ImportDecision` and helper command reference define exact request
fields. API mutations require `imports:stage`, a stable idempotency key and (after
creation) one exact strong `If-Match: "import-<id>-<version>"`. Metadata-only responses
contain ID/ETag/status/counts/expiry. Full manifest, candidate and proposal reads
require `imports:read`; compound client comparisons additionally use existing
account/configuration read scopes. No source-derived response is returned merely
because a caller can stage. Pages contain at most 200 records and 65,536 serialized
bytes, with contiguous `offset`/`next_offset` and the version ETag. Clients discard
old page assumptions when that tag changes.

Draft-local idempotency uses purpose-separated space/actor HMAC identities and a
content/ETag digest in Ingestion. Exact replay returns the original minimal result;
changed content under the same key conflicts. A stale tag fails. This is not a
posted-journal command: create/append/finalize/revise/fail/cancel create no financial
mutation results, audit, sequence, Ledger or outbox effects. All introduced tables
carry composite space ownership, runtime least grants and FORCE RLS at introduction.

Expiry is seven days from creation, never extended by reads or edits. Logical expiry
immediately denies access. Reads hide expired drafts and sessions without deleting stored data. Authenticated
same-space staging mutations and promotion first purge
expired drafts and their candidate/proposal/idempotency children; cleanup failure
blocks that mutation, even if the requested import scope is missing. Foreign-space requests
do not purge another tenant. Cancel atomically deletes candidates/proposals and
clears the manifest; its tombstone and retry records retain only IDs, HMACs and
aggregate metadata. Failed drafts retain source data until cancellation/expiry.
Successful promotion physically purges its draft in the same transaction as the
financial result. No worker or idle-purge SLA exists.

## Promotion deadline and retry

Promotion has a 30-second total deadline: at most 25 seconds for the transaction
and five seconds reserved for transport/response. Existing tighter transaction limits
remain binding. One absolute deadline propagates through helper/socket, HTTP/body and
server; repeated application subtracts elapsed time rather than granting a new budget.
PostgreSQL 17 transaction timeout is reset/re-armed in one server statement against that
absolute deadline. Ordinary helper timeouts remain unchanged.

Timeout is an indeterminate outcome, never proof of rollback. Recover through authorized
exact replay using the original command/key, then refetch the result and balances.
See `apps/server/src/ingestion/promotion-budget.ts`, `promotion.ts`,
`http/import-promotion.ts` and the helper's `scripts/http.ts` for the implementation.
