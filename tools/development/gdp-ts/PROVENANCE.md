# gdp-ts reference snapshot

The unmodified skill, its five references and MIT license were fetched from
[rauchg/gdp-ts commit 0b6ebee](https://github.com/rauchg/gdp-ts/tree/0b6ebeeec827b05210f3acfa4149a70dda9a0de5/skills/gdp-ts)
on 2026-10-11. They are a local reference manual, not a globally installed skill
or a change to Valtally's hosted/installed financial helper skill.

The executable audit uses the separately published npm package `@gdp-ts/core`
0.1.0, pinned by `../package.json` and the independent developer-tools lockfile.
Its npm integrity is
`sha512-eH3PdZALOGZNv4m1L3Zz+cbMK6/g4AaRJbL7VXWFhZ9g8ukykjXRgMPPYoXvv/2cVcxBcl36d+7c3Z81BLqyLQ==`.
This release exports five lint rules. GitHub main already contains an additional
`no-null-assertion` rule absent from this npm release; it was not run or credited.

Use the recipe for future incremental adoption and the limits reference when
interpreting audit results. Installing the developer tool alone does not put
proofs into application signatures.
