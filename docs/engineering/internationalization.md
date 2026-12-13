# Internationalization

Engineering sources, identifiers and documentation are English. Product discussion
may use any language; accepted decisions are recorded once. The UI ships English, Russian
and French through FormatJS (`react-intl`, `@formatjs/intl`) and canonical BCP 47
matching. Do not introduce a separate translation framework.

## Locale and messages

User UI locale, text direction, space default locale/timezone, reporting asset and
currency are independent. Resolution is explicit user preference, pre-auth local
preference, browser languages, instance default, then `en`. The locale registry owns
native names, direction, readiness and lazy loading. Adding a locale changes the
registry/catalog/tests, server schemas and adapter language contracts, not financial algorithms.
French is registered as `fr` (Français); regional French preferences resolve to it.

Declare complete messages next to use with literal English `defaultMessage`, a useful
translator description and static placeholders. IDs come from the shared build config;
no dynamic IDs, concatenated fragments or appended punctuation. ICU plural/select
alternatives include `other`; rich text uses allowlisted component tags. Catalogs contain
no raw HTML, executable markup, URLs or handlers. Product catalogs live in `locales/web/`;
each adapter supplies its own email catalogs. Compiled ASTs are generated.

## Exact display and input

Use shared Intl/CLDR-based formatters for dates/numbers/lists and the exact money formatter
for quantities. Never convert money through JavaScript `Number` or `parseFloat`.
`MoneyField` parses locale-aware input to canonical decimal strings and rejects ambiguity.
Date-only `effective_date` never shifts through timezones; instants use explicit zones.
Do not persist localized display values. Built-in templates use stable translated codes;
user names, tags, notes and payees remain as entered.

Domain errors carry stable codes, bounded allowlisted parameters and field pointers.
The UI maps them exhaustively; it never displays exception/parser/provider prose or
passes raw source text as translation parameters. Logs, database values, audit and
machine exports are not localized. Server human output uses its stored locale and
`Content-Language`.

## Accessibility and maintenance

Set document `lang` and `dir`; use logical CSS properties and bidi isolation for mixed
user text. Mirror directional icons only when meaningful. Development expansion/bidi
pseudolocales are not production options. Locale switching must preserve form drafts.
Use `pnpm i18n:write` for generated messages; preserve catalog/placeholder/tag parity,
lazy locale loading and existing exact-money/date/focus/overflow regressions.

Task qualification stays [smoke-only](delivery-quality.md). Catalog/browser/pseudolocale
checks remain in separately requested extended gates; ordinary CI success is not proof
of complete localization/accessibility coverage. References:
[FormatJS](https://formatjs.github.io/docs/getting-started/message-declaration/),
[ICU messages](https://unicode-org.github.io/icu/userguide/format_parse/messages/),
[ECMA-402](https://tc39.es/ecma402/), [CLDR](https://www.unicode.org/reports/tr35/).

## Hosted boundaries

Identity flows and invitation mail accept `en`, `ru` and `fr`. Integration names and
field labels can carry optional `fr` text through adapter API 1; older third-party
adapters retain the English fallback. Valtally-owned descriptors provide French.
The edition may resolve legal destinations through optional `legalLinksForLocale`;
fixed `legalLinks` remain compatible.

Subscription checkout and portal requests accept an optional UI locale. Checkout
records it with the first intent and reuses it on every uncertain retry, even if
the interface language changes. Existing intents keep null and retain provider
automatic language selection. Language never changes the price or payment state.

Journal entries use Transaction / Операция / Opération; provider or blockchain
transactions retain their own source terminology. Financial accounts and user
accounts stay distinct. User-entered names and existing category names are never
rewritten when the interface language changes.
