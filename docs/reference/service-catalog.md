# Financial service catalog

`financial-services-seed.md` is the original 1,000-row source list, consumed by
`scripts/vendor-service-catalog.py` and catalog regression tests. It is reference
data, not an endorsement, ranking or guarantee of provider availability.

## Runtime identity

`apps/server/src/ledger/catalog/providers.json` and `providers-supplemental.json`
contain the bundled catalog. Preserve existing codes and bindings, including
`kucoin`, `revolut` and source-derived `eb-...` IDs. Display names/aliases are data,
not translations. A personal service references one provider and keeps its own name.
Custom `custom.<UUID>` definitions belong to Ledger with composite space ownership;
legacy unbound codes remain valid on unchanged bindings. The shared catalog has no
writable runtime endpoint or tenant rows.

## Sources and icons

The supplemental snapshot includes manually selected services and production AISP
institutions from Enable Banking's public index (2026-10-03). Names/countries/legal
names retain source identity; imported bank website/domain fields are empty where
upstream homepage correctness was not established. Manual selection does not prove
connectability: connection forms use the provider's current eligible institution list.

Icons are vetted local content-addressed PNGs. `service-icons.json` and
`service-icons-supplemental.json` retain source URL, status and SHA-256 by provider.
Source metadata/brand rights remain with their owners; bundling an icon is not an
endorsement or a license to reuse all provider assets. The app makes no external
favicon requests; missing/invalid icons use initials.

## Refresh

`python3 scripts/vendor-service-catalog.py` explicitly downloads/validates source icons
and regenerates catalog assets. It is maintenance, not startup/build/CI. Compare source
IDs/names/countries and preserve stable codes; review generated changes and provenance.
The original seed and manifests remain reproducible inputs, not disposable development
documents. Provider rights/availability require their own review before redistribution.
