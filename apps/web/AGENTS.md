# UI implementation

Start with the closest existing create/edit flow and the [UI owner guide](../../docs/engineering/ui-patterns.md).
Reuse its components, validation, native/APG interactions and design tokens. Extend
a shared owner when appropriate; justify a new owner by its missing capability.
Keep unrelated legacy forms out of scope. Use InspoMCP for references when requested
and retain the established design system.

## Code review rules

Check drafts on error or section changes, duplicate submits, pending and terminal
states, focus/keyboard behavior, narrow layouts and both themes. Use localized text
and exact locale-aware money/dates. The [form review checklist](../../docs/engineering/ui-patterns.md#form-reuse-review)
covers details. Record unexecuted browser/visual coverage under the root smoke policy.
