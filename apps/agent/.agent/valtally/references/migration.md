# Local migration profiles

The owner may start the helper with `--source-profile /absolute/profile.json` in
addition to `--sources`. Both selections are fixed at startup. Profile files are
read-only regular files; symbolic links are refused. The helper reads source bytes
locally and sends only normalized candidates through the existing import commands.
The agent still needs explicit owner confirmation before promotion.

Without this flag the existing EasyFinance parser and identities are unchanged.
With this flag, source analysis reports `migration.<source>.v1`. The source name
is a stable dataset namespace: reuse it for replays, not as a way to bypass a
conflict. Distinct vendors/datasets use distinct names. Reimporting overlapping
history through different namespaces is not deduplicated automatically.

## Supported paths

- CSV and TSV with explicit column mapping, UTF-8 or UTF-16LE, quoted multiline
  fields, exact decimal/group separators and date convention.
- Zenmoney semicolon/dot-decimal export with machine-readable headers has a preset:
  `{"version":1,"source":"zenmoney"}`. Both transfer quantities remain authoritative;
  an absent quoted FX rate remains absent. No market rate is invented.
- Other source names identify explicitly mapped datasets; they do not select
  unverified vendor schemas automatically. XLS/XLSX, QIF/QFX/OFX, native backups,
  aggregate reports, investment events and parent/child split reconstruction are
  not supported by this version. Export transaction CSV/TSV when offered. Binary
  spreadsheets need a deliberate external conversion to text; renaming is insufficient.

## Profile example

Save this synthetic profile in a private owner-controlled file. Adapt column names
and settings to the actual export; never assume an ambiguous date or amount sign.
Engineering agents use synthetic source data only.

```json
{
  "version": 1,
  "source": "my-finance-export",
  "delimiter": ",",
  "encoding": "utf-8",
  "date_format": "ymd",
  "decimal_separator": ".",
  "amount_sign": "negative-expense",
  "columns": {
    "date": "Date",
    "account": "Account",
    "currency": "Currency",
    "amount": "Amount",
    "category": "Category",
    "payee": "Payee",
    "comment": "Notes",
    "status": "Status"
  },
  "posted_values": ["Posted"],
  "ignored_columns": []
}
```

Allowed date conventions are `ymd`, `dmy`, `mdy`; years need four digits. Dates are
calendar dates with `-`, `/` or `.` separators. Timestamps must be converted under
an explicit source date policy before import. Decimal separator is `.` or `,`;
optional `group_separator` is `.`, `,` or a space and grouping must be valid. Currency
symbols, exponential notation, implicit rounding and zero transactions are refused.

For separate debit/credit fields use `outflow` and `inflow` instead of `amount`.
Both are nonnegative; a nonzero pair represents a transfer and needs a destination.
For an explicit type column map `direction` and supply `directions`, for example
`{"Expense":"expense","Income":"income","Transfer":"transfer"}`. Unknown types
block even when separate debit/credit columns exist. Do not map investments or
budget allocations to ordinary income/expense to make a file pass.

A transfer needs `destination_account` and its positive `destination_amount` (or
`inflow`). `destination_currency` defaults to the explicitly supplied source
currency. Same-currency sides must match. `rate` is optional FX advisory provenance;
it never overrides either amount. Opposite rows representing the same transfer
are not paired heuristically: use a source adapter that understands their identity
or resolve the source representation before import. Do not import both as separate
transfers or disguise transfers as expenses.

Use `defaults.account` / `defaults.currency` for an export that genuinely omits
those columns. If a transaction lacks a category, explicit
`defaults.expense_category` and `defaults.income_category` supply the selected
fallback names. These are visible mapping assumptions, not source facts. `tag`
preserves one exact label, including punctuation; multiple tags must not be
silently flattened into a claim of multiple Valtally tags. Map a seller/payee column with `merchant` to retain it separately from `comment`.
Merchant is limited to 2,000 characters and is stored on the immutable journal
revision. The existing `payee` mapping continues to retain payee and comment as
separate lines of the journal comment so unchanged profiles preserve import replay.
Missing merchant stays empty; descriptions are not guessed to be sellers.

Every extra column must appear in `ignored_columns`. This is an explicit decision
to omit that column, not permission to ignore financial semantics: never acknowledge
split IDs, currencies, amounts, pending status or transfer links merely to bypass
a refusal. There is no row-skipping option. A blocking row stops local analysis
before any staging or financial write.

## Replay and corrections

The exact source-byte digest and normalized profile digest participate in file
identity. Source order does not establish transaction continuity. Duplicate rows
remain distinct occurrences. Exact source/profile/approved-plan replay has no new
financial effects. A new incremental set must retain all previously imported files
for the same source namespace, with the same bytes and interpretation, while adding
new files. Modified, overlapping or reorganized exports need a separately designed
reconciliation workflow; no fuzzy deduplication is claimed.

Check opening balances explicitly, resolve every account/currency/category mapping,
preview all consequences and confirm before commit. Read balances afterward. An
exported current balance is not automatically the opening balance for its history.

## Extending the importer

Add a versioned profile for another proven tabular layout; add a small typed parser
for genuinely different semantics. Reuse framing, exact parsing, Candidate,
SourceAnalysis and server promotion. Synthetic fixtures must cover positive and
negative cases, source identity and server validation. Changes to an existing
interpretation require a deliberate version strategy, not silently editing its
rules. Runtime module additions must also be included in the deterministic package
allowlist and installed-copy tests.

## Hosted progressive batches

The whole-file continuity rule above applies to this local helper. The hosted MCP workflow
additionally supports explicit original-record ranges, capped at 500 selected records per draft.
Use the server's `/agent/SKILL.md` and [MCP reference](mcp.md) for that API and its pilot approval,
verification and recovery policy. Do not simulate it by hashing CSV slices or renumbering records.
