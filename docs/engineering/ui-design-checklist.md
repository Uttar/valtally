# Visual design checklist

Use this with the [UI component guide](ui-patterns.md) and
[appearance tokens](../../apps/web/APPEARANCE.md). It adapts the eight patterns in
[birep’s LLM UI Smells & How to Avoid Them](https://gist.github.com/birep/bb865b2799d3f86d55fde62d7911afbb/04209d873644a6026f8483af1fb2ee0c49fab04e)
to Valtally. The author released the guide into the public domain.

For each screen, name the decision the reader needs to make. Keep visual emphasis
where it identifies the current view, explains a change or helps make that decision.
Apply the same test to a landing page, an empty state and a populated workspace.
Template conventions, extra decoration and implementation notes can all obscure
the actual task.

1. **Headings.** Use the page or section name once. Drop ornamental numbers,
   uppercase overlines and faux technical labels. A date range can qualify a total.
   Reserve code typography for literal values such as an address or identifier.
2. **User language.** Describe the action and what happens to the records. Replace
   internal states and implementation details with their consequence or a recovery
   step. Name a protocol when the reader must configure it.
3. **Status.** Show progress only while work is happening. Skip permanent lights,
   approval seals and badges for ordinary states. Keep overdue payments, missing
   rates, read-only access and uncertain writes explicit, with text as well as color.
4. **Color and movement.** Start with neutral surfaces and the selected theme’s
   action color. Reserve other colors for financial meaning, feedback and chart
   series. Remove decorative gradients, glows, blur and idle motion. Respect
   reduced motion. Keep focus and selection visible in every theme.
5. **Grouping.** Give the main task space. Align related values on one surface
   using type, spacing and rules. Avoid nested boxes, projecting tabs and repetitive
   tile grids. Use a boundary when it distinguishes a control, popup or separate
   interactive area such as an embedded demo.
6. **Icons.** Use the existing SVG set for recognizable actions or destinations.
   Omit emoji and decorative symbols in headings, controls and lists. Label
   icon-only actions, hide redundant art from assistive technology and keep
   account logos and category marks that identify records.
7. **Copy.** Use concrete nouns, verbs and examples. Cut slogans, repeated prompts
   and hints that restate the button. Keep action labels stable when disabled.
   Preserve currency, time bounds, prices, limits, consent and irreversible effects.
8. **Fit.** Choose typography and density for reading financial records. Avoid
   replacing one stock look with another, including editorial serif headings on
   cream backgrounds with decorative code labels. Keep digits aligned, names
   legible and the selected theme consistent across screens.

## Review a screen

Read just the headings and actions, then check what the supporting text adds.
Trace each status back to real data, each icon to a task, and each visual effect
or container to the relationship it explains. Remove anything left without a
purpose. Check the result with long translations, small screens and both color
modes. Follow the [form review](ui-patterns.md#form-reuse-review) for interaction
and accessibility.
