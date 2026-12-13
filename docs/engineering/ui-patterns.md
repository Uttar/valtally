# Reuse established UI patterns

For visual hierarchy, status, icons and copy, use the [visual design checklist](ui-design-checklist.md).

For UI work, start with the existing owner below. Use native HTML behavior and
[WAI-ARIA APG](https://www.w3.org/WAI/ARIA/apg/patterns/) for interaction decisions.
Keep shared appearance tokens and the internationalization contract. Do not add a
second implementation of a picker, money input, dialog, or preferences panel per screen.

| Element | Existing owner | Expected behavior |
| --- | --- | --- |
| Signed-in page | `routes/credential-form.tsx` (`Panel`), `styles/form.module.css` | The shell owns outer padding and the centered 80rem content limit. Sections must not add their own page padding or centering. Keep sidebar width and content geometry identical across themes. |
| Page heading | `routes/page-heading.tsx` (`PageHeading`) | One primary `h1`, with shared typography, description and actions; place it before section tabs/cards. Changing the page resets the workspace scroll before paint. Keep section and dialog headings local. |
| Simple choice | Native labelled `select` | Browser keyboard, touch and focus behavior. |
| Searchable choice | `routes/searchable-select.tsx`; `entry-picker.tsx` and `service-provider-picker.tsx` own remote data | One editable combobox presentation for accounts, currencies, filters, categories, tags and services. Arrows activate an option; Enter confirms it without submitting the form; Escape closes suggestions before the dialog. Preserve selected IDs and off-page labels, query text during pagination, API search limits and disabled state. Popups stay within the drawer body and only keyboard navigation scrolls the active option. Category creation belongs to Categories & tags. Tag creation in operation and integration review pickers uses an explicit Create choice; new names remain drafts until the operations are confirmed. |
| Date/month/time selection | `routes/date-input.tsx` (`DateInput`) | One localized calendar with direct year entry and keyboard day grid. Date-only fields show fixed `dd/mm/yyyy` text; months show `mm/yyyy` independently of browser language. Both validate complete values and bounds and emit ISO values; incomplete or invalid text stays visible and cannot be submitted as the old value. Datetime inputs retain native typing and constraints. The nonmodal native popover stays in the top layer inside existing drawers/filters, closes on Escape/outside click/focus leaving, and returns focus after selection or explicit dismissal. |
| Money | `i18n/money.tsx` (`MoneyField`) | Locale-aware exact decimal input; no floating-point conversion. |
| Dialog | `routes/operation-drawer.tsx` | Native modal dialog, labelled heading, initial focus, guarded dismissal, return focus to opener. Use `OperationDrawerSession` when loading and form/detail views share one modal; keep its native dialog mounted until the workflow closes. |
| Additional filters | Journal/report toolbar | Button with `aria-expanded` and `aria-controls`; native Enter/Space; collapse preserves values; active restrictions and reset stay visible. |
| Optional form sections | Native `details`/`summary` | Keep entered values when collapsed; required inputs stay discoverable. |
| Global preferences | `routes/settings.tsx`, `appearance/controls.tsx` | Appearance and interface language live in Settings; native details groups theme/layout. The shell has no separate menu. |
| Status/error | Existing status region and `FormAlert` | Explicit success, actionable localized errors; background loading must not shift content. |

Load optional data at its point of use. Opening capital history requests the
series. Journal and report pickers fetch options on demand while selected labels
and reset controls remain available. Account search filters the current inventory
and its batched balances locally. Editors needing all assets share the cursor
reader in `api/space-assets.ts`. Settings sections mount on the first visit and
keep their drafts when hidden.

The access panel shares the application mark, locale control, typography and
surface tokens. Managed sign-in keeps registration and recovery on the same
screen. Starting an identity redirect disables competing intents until failure
or navigation.

Primary interaction references:
[combobox](https://www.w3.org/WAI/ARIA/apg/patterns/combobox/),
[modal dialog](https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/),
[disclosure](https://www.w3.org/WAI/ARIA/apg/patterns/disclosure/).

SearchableSelect owns label, input and popup styles across forms, filters, themes
and narrow screens. Keep the persistent label and localized `Search…` prompt.
Append pages on scroll, preserving existing rows. Offer reset only for optional
filters. Journal account navigation with balances and group controls has its own owner.

`routes/navigation-guard.tsx` owns the single React Router blocker and native
`beforeunload` guard. `ManagementFrame`, `OperationDrawer` and standalone write
forms register there. A nested inactive blocker can override a pending write.
Reset protected route attempts and retain the original retry command/key.
Forced termination is outside in-memory recovery.

Account management presents the financial group and service or wallet in the main account form. Creating from a group preselects it; creating within a service or wallet preselects that location. Both account groupings open the same account editor, with the balance and journal entry point. A dirty account draft blocks the journal transition until saved or discarded. Account management keeps one contextual return in the active editor, labelled with its destination. An account can open its service directly or reach a service through its wallet. Returning from related editing preserves the account, wallet and service drafts. Create related wallets/services through their existing picker footers. Optional ownership, archive/delete, cards and addresses use native disclosures and retain their existing separate save operations. Explain unavailable account deletion from server eligibility and confirm archiving, including the effect on totals and unsaved drafts. Pending or uncertain writes continue to disable navigation and retain their retry command.

## Form reuse review

Start with the closest create/edit flow and reuse its owners, validation and domain
helpers. Extend the shared owner and check its callers before adding one. Document
the missing capability for a new owner and keep unrelated legacy forms out of scope.

Check labels/actions, required fields, create/edit behavior, drafts after errors
or section changes, duplicate submits, pending/disabled/success/error states,
keyboard and focus, localized exact money/dates, catalogs, narrow layouts and
both themes. Browser and visual checks require an explicit request.

## Text wrapping

Keep headings, labels, names and prose intact within words. Use natural whitespace
wrapping; allow tables to scroll inside their existing viewport when a word sets
their minimum width. Dialog actions must not shrink or split their labels to make
room for a title. Reserve character wrapping for `code` and the existing address
elements, never their parent containers. The bounded smoke check rejects unsafe
CSS and inline wrapping rules across the web source, including newly added files.

## Journal and appearance

Use the existing appearance tokens in `apps/web/src/appearance/definitions.ts`
and chart slots `--chart-1..8`; see [appearance](../../apps/web/APPEARANCE.md).

- **Display and storage.** `JournalDisplayControls` (`journal-filters.tsx`), `JournalDays`
  and `useJournalWorkspace` own the Columns disclosure and native page-size select
  (25/50/100/200). Persist only validated display choices and the last period per
  browser, actor and space across sign-out. Exclude drafts, searches, operation data
  and account selections. Default to the current month in the space timezone, honor
  explicit links and keep Home on all dates. Group date bounds in two columns.
  Before paging accounts, preserve group metadata and the server order by favorites,
  30-day confirmation frequency and name.
- **Journal table.** `JournalDays` owns the semantic table, horizontal viewport and 12px
  phone text. Render the visible set of operation rows once. On phones the card
  view and the full table share selection and editing actions. Keep Date visible and reorderable, with selection and actions at the edges.
  Use touch-sized native move buttons and visibility checkboxes. Store the complete
  allowlisted order independently of visibility. Hidden columns keep their place.
  Defaults reset only order and visibility. Keep edit and bulk actions in place,
  without a details sidebar. Account cells, settings and filters use `ServiceIcon`
  with the saved wallet/service provider, bundled logos and an initial fallback.
  `CategoryDecoration` owns the SVG catalog. Keep icons available in create/edit
  and respect color/manual-order preferences.
- **Column filters.** Header buttons open `JournalColumnFilter` in anchored nonmodal
  `JournalFilterPanel`, without a dialog, backdrop or focus trap. Track header scroll,
  viewport and workspace reflow as labels load. `DateInput` tracks containing-overlay
  style changes. Reuse existing pickers, period controls and `MoneyField`. Picker
  Escape closes suggestions first. Outside click, focus leaving or repeat activation
  dismisses the panel. Escape and Close return focus to the trigger. Keep hidden-column
  filters accessible from Filters. Label native controls, distinguish sort and filter
  icons, indicate immediate choices, and require Apply for text/amount drafts.
- **Restrictions and totals.** `journal-filter-state.ts` owns the count and wrapping,
  removable chips including hidden columns and report/budget drilldowns. Ellipsize long
  values with full title and accessible removal name. Clear dependent pairs together
  (currency/amount, field/option, budget/year, date bounds), retain other filters and
  sort, and switch a removed period to all dates. Focus a neighboring chip or Filters
  when empty. Clear all focuses Filters. Merchant/comment match literal substrings on
  the server. Distinguish participant from account owner. Exact absolute bounds require
  one currency. Preserve closing versus matching-flow totals. Show the selected account's
  original-currency closing from the journal response beside its filter. Label it as
  current when there is no end date. In the summary card, omit the second amount when
  it duplicates the base currency. Row status counts shown rows only.
- **Transaction items.** QuickEntry uses the same receipt list for expenses and income in create and edit. Each row shows the name, exact total and any category override. Opening a row replaces its summary with editable name, currency-labelled total and category. Reorder, remove and Done share the row’s position toolbar. Add an item to focus the new name. Done collapses the row and keeps its draft until the transaction is saved. Quantity, unit, price and discount share an optional disclosure. Preserve row identity on reorder and reveal invalid drafts on submit.
- **Duplicate operation.** Create an unsaved `QuickEntry` draft in the same drawer from
  the saved revision's allowlisted amounts, date, metadata, items and fees. Confirm
  discard of dirty edits first. Omit write/revision identity and schedule mode. Save
  previews and commits with explicit fee confirmation. Group Details/Duplicate/Delete
  separately from Save. Keep Delete lower-weight and touch-sized.
- **Phone transaction entry.** On Home and Journal, the signed-in shell places the labelled
  create action above navigation, outside the scrolling content, for writable sessions.
  On phones the existing transaction dialog follows the shell's visual viewport,
  keeping the form body scrollable and its submit action above the software keyboard.
  In short landscape viewports, actions sit beside the form and a picker uses free space
  beside its input when a list no longer fits above or below it. Touch amount fields default to a decimal keyboard. Formula switches to a full keyboard
  for arithmetic and keeps the current draft.
- **Money input.** On focus, `MoneyField` removes only valid locale grouping locally
  and retains caret/selection. Preserve expressions and invalid grouping. Emit parent
  changes only on editing, evaluate and format with the exact parser on blur and request
  autocomplete off.
- **Budgets.** Choose Add budget, select Expenses or Income, then select the month,
  category, currency and planned amount. Changing direction clears the category.
  Each plan freezes its subcategories when saved. Reuse last month opens a new
  editable plan. Edit or archive individual months, including from the year view.
  The summary compares receipts and spending in budget categories. When both sides
  are tracked, planned net subtracts saved limits from income targets and actual
  net subtracts posted spending from receipts through the cutoff. The annual view
  sums saved plans and identifies coverage. A missing plan differs from zero.
  Missing exchange rates suppress affected totals. Scheduled income is shown
  separately and counts as received only after posting. Open category details to
  inspect matching journal transactions. Planning leaves account balances unchanged.
- **Calendar.** Confirm all freezes the displayed overdue occurrence/version/key per schedule,
  keeps completed progress, retries unknown results identically and refreshes parent
  caches after success or terminal partial failure. Schedule cards open `QuickEntry`
  in Edit schedule with scheduling enabled, next unprocessed date, exact amounts/fees
  and metadata. One versioned transaction archives the source and creates its successor
  without posting a payment. Preserve processed history and, for unchanged date/frequency,
  the recurrence anchor/cursor. A next date cannot reintroduce processed occurrences.
  On stale versions retain the draft and require explicit close/reopen. Retry unknown
  writes with exact identities and retry reads only after commit.

On phones, Settings and financial management use `SectionNavigation` to disclose the current section and its sibling destinations. Keep the original links and buttons inside it so browser history, pending guards and active editors keep their behavior. Dense financial tables can present labelled rows on a phone. Preserve the row's exact values and action, and confine scrolling to the data region when the columns are compared side by side.
