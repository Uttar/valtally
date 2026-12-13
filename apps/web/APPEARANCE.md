# Appearance

See the [visual design checklist](../../docs/engineering/ui-design-checklist.md) for how to apply the tokens to a screen.

`src/appearance/definitions.ts` owns typed semantic colors, radius, spacing, shadow
and supported layout regions. `src/styles/base.css` mirrors first-paint values.
Register complete declarations and localize their controls; validation rejects unknown
fields, unsafe values, inadequate text/focus contrast and invalid/duplicate regions.

Packs cannot name components, selectors, URLs, HTML, formatters or callbacks. Trusted
rendering and security/financial behavior stay application-owned. Built-in Leaf/Indigo
and layout choices use this same seam; arbitrary runtime pack loading is not supported.

## State and rendering

Only allowlisted device mode/theme/layout IDs live under `valtally.appearance.*`.
Invalid or unavailable storage falls back to system/Leaf/default. Same-origin blocking
bootstrap applies saved mode before paint; CSS supplies the OS fallback without an
inline-script CSP exception. React follows later OS changes.

Sign-out clears private query/storage state while preserving validated device appearance
and other explicitly allowlisted display preferences; arbitrary keys and financial
content do not survive. `src/auth/client-state.ts` owns that cleanup. Appearance/viewport
changes never change editor/controller identity or discard financial drafts.

## Tokens and accessibility

Leaf dark uses the slate/mint palette; light and Indigo retain their own declarations.
Use semantic action/income/expense/error/focus roles and `--chart-1..8` instead of
copying color values into screens. Maintain contrast, focus visibility, reduced-motion
behavior, narrow layouts and exact localized money/date display. Reuse
[UI owners](../../docs/engineering/ui-patterns.md).

Existing declaration/storage and browser regressions cover fallback, first paint,
system changes and draft preservation. Report only executed coverage; task smoke does
not establish browser or full accessibility acceptance.

## Numerals

The sans stack uses a local Inter subset for digits 0–9. Use proportional figures
for dates and entry fields. Apply `tabular-nums` to aligned values so the decimal
separator stays in place. The tabular 1 has a foot that keeps it visually connected
to adjacent digits. Leave grouping and decimal separators to the locale formatters.

To refresh `src/styles/fonts/inter-digits.woff2`, extract
`files/inter-latin-wght-normal.woff2` and `LICENSE` from
`@fontsource-variable/inter@5.3.2`. Keep the notice in `inter-OFL.txt` and the
font as a same-origin file for the application CSP. Subset with fonttools 4.69.1:

```sh
pyftsubset inter-latin-wght-normal.woff2 --unicodes=U+0030-0039 --layout-features=tnum,pnum \
  '--name-IDs=*' --flavor=woff2 --output-file=inter-digits.woff2
```
