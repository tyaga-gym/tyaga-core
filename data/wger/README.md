# wger catalogue snapshots

The archived `catalog-v2-ru.json` is a Russian adaptation of all 918 records in the
immutable `catalog-v1.json`, fetched from the official public
`https://wger.de/api/v2/exerciseinfo/` endpoint on 7 October 2026. The source has
10 Russian translations; the new release has 918 Russian names and descriptions,
Russian search aliases and original English aliases. Names were editorially
translated with AI assistance; descriptions were machine translated at build
time. The original description and localisation status remain in every record.

This directory is **not licensed under Tyaga's MITNC-1.0 application licence**. Every
record retains original authors, source URLs and content licences in
`attributions`: CC BY-SA 3.0, CC BY-SA 4.0 or CC0 as stated per record. Adaptations
retain the applicable source licence. No wger AGPL application source, images,
videos or exercise media are included.

Original import changes: choose RU/EN names, turn description HTML into plain
text, cap descriptions at 6,000 characters and preserve equipment/muscle metadata.
Russian adaptation changes: translate names and descriptions, add aliases and
identify time-based recording. Neither release claims scientific certification.

Content hashes are part of exercise IDs. SQL stores immutable definitions and
separate release memberships; workout snapshots are verified by the server.
Historical IDs remain resolvable, including on a fresh JSON restore. The new
release does not rewrite old workout names, roles or load semantics.

Timed records use seconds and optional kilometres. The service entry for rest
is browseable but cannot be added to a workout.

The current `catalog-v3-reviewed.json` / `wger-ru-review-01143e07ac8859bf`
adds 26 explicit source-backed editorial reviews to the Russian release. Review
objects specify variant, functional roles, recording rules, evidence references
and limitations. The other 892 records remain unreviewed. This is AI-assisted
editorial work, not independent professional certification. Reviewed entries use
new immutable content IDs; v1 and v2 remain resolvable for historical workouts.
Reviewed instructions replace misleading cues in the presentation while the
original source description remains in the record. The actual upstream fetch
date is preserved; review dates do not pretend to be a new upstream fetch.

Unreviewed records are excluded from muscle coverage, external volume and e1RM;
reviewed entries use only their explicit recording and muscle specification.
No activation percentages or generic keyword-based scientific inference are used.

## Building with the catalogue

The tracked [`fallback-snapshots.json`](fallback-snapshots.json) contains reduced
snapshots for a clean checkout. No network download is needed for the default build.
The Worker test bundle can use all three full snapshots if they are available
locally under `data/wger/` (`catalog-v1.json`, `catalog-v2-ru.json` and
`catalog-v3-reviewed.json`); the generated files are ignored by Git.

## Inspecting or regenerating snapshots

Do not overwrite published snapshots. Back up `catalog-v1.json`,
`catalog-v2-ru.json` and `catalog-v3-reviewed.json` outside this checkout before
regenerating them. They are ignored by Git and cannot be restored from it.

To inspect upstream data without replacing the archived input, fetch into a new
staging file:

```sh
npm run catalog:fetch -- --output data/wger/catalog-staging.json
```

This only fetches data; localisation does not read the staging file.
`npm run catalog:import` replaces `catalog-v1.json` as soon as the fetch succeeds
and overwrites `catalog-v2-ru.json` and `catalog-v3-reviewed.json` as the later
steps complete. Use it only in a disposable checkout or after taking a backup.
The [localisation inputs](../localization/README.md) are keyed to the original
source snapshot. To reproduce an older release, use a matching archived
`catalog-v1.json`, then run `npm run catalog:localize` and `npm run catalog:review`.

Review licences and exercise variants before publishing a new release. Preserve
attributions and keep historical IDs resolvable. Do not seed whole datasets in
migrations: D1 imports in bounded, atomic, retry-safe batches (up to 200 records
per request).
