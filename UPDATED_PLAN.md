# Migrator recovery and personal-library integration plan

The delivery table below reflects the **December 3, 2026** baseline.
[Work status](WORK_STATUS.md#december-21-2026---local-album-review) records the
later offline local album review and synthetic rehearsal. Local-file removal
remains unsupported. Live previews and writes remain paused pending policy
review and separate approval. The account-backed steps below describe future
work if that pause is lifted.
See the [audit change guide](https://github.com/mrdc1790/personal-music-library/blob/main/docs/AUDIT_CHANGE_GUIDE.md)
for the published changes and their effect on saved evidence.

## Priority update — November 5, 2026

Native Spotify folder shuffle worked in an initial owner-reported mobile and
desktop check. Manual curation can continue across playlist volumes. The
[catalog delivery order](https://github.com/mrdc1790/personal-music-library/blob/main/docs/ROADMAP.md#next-work)
puts saved coverage, capacity reporting, and measured browsing first.
The catalog's checkpoint export and capacity report are published. The
browser checks capacity against fresh Spotify state during confirmation.
[Catalog delivery status](https://github.com/mrdc1790/personal-music-library/blob/main/docs/CATALOG_MIGRATOR_ROADMAP.md#catalog-delivery-status).

Keep this application focused on specific repairs. Measure the historical
handoff in a concrete repair before considering fresh-preview reuse.

## Goal and supplied track pair

Produce a complete, inspectable read-only preview for a reviewed source/destination
mapping across editable playlists and selected Liked Songs membership, then
execute only after explicit confirmation with fresh safety checks. Preserve every
source occurrence plus pre-existing destination occurrences. Failed or incomplete
coverage remains unknown and blocks confirmation.

The supplied track IDs are `5DdmY05GZLzvkvbAHrUVYv` and
`3xm40MKtw5Xu7FeBmruQWZ`. Fixtures use the first as source and the second as
destination. That test direction is not an approved live mapping or proof of
recording equivalence. Review the exact IDs and available release metadata before
any account write. The earlier roughly 20-minute failure still lacks its final
error/version/progress evidence; do not assign its cause from fixture results.

## Delivered versus pending

| Area | Status | Evidence or limit |
|---|---|---|
| Durable preview recovery | Published on `main` in `preview-store.js`, `spotify.js`, and `app.js` | IndexedDB transaction completion is awaited; session/memory fallback is visible; tab-close recovery depends on retained site data |
| Resume and progress | Published on `main` | Saved draft, fresh version validation, Stop scan, checked/remaining/reused/resumed/changed/page/unresolved counts |
| Account and mapping safety | Published on `main` | Account checked before cache access, immutable identity preferred, legacy checkpoints promoted, edited mappings invalidate approval |
| Confirmed execution | Separate fresh-read path | Final preflight and readback use current Spotify state |
| Browser repair outcomes | Download and catalog archive implemented | Records attempted writes, available version evidence, and final checks after a confirmed attempt |
| Browser progress journal | Implemented for local evidence | Recovers observations after reload with account-scoped browser storage; automated reconciliation, replay and rollback remain pending |
| One-playlist repair | Selected scope implemented and piloted | Excludes Liked Songs and whole-library discovery. Confirmation performs fresh checks for the selected target |
| Personal Music Library runtime | Existing Python/SQLite capture, import, history, and query foundations | October 22 recovery work and this docs refresh add no catalog schema/query feature and populate no personal database |
| Catalog discovery export/import | Implemented for historical track pairs | Version 1 export and account-checked browser review. Fresh previews use the normal discovery path |
| Recording resolver and rich metadata | Planned catalog work | Exact selected-ID discovery need not wait for canonical recording matching, enrichment, DJ features, or recommendations |
| Account-backed acceptance | One authorized disposable-playlist repair verified | Wider account coverage and local-file replacement still require separate acceptance |

The catalog is not a prerequisite for this browser recovery feature. Its database
remains the intended long-lived evidence/query engine; IndexedDB is a recoverable
preview cache. Keep their capture/enrichment jobs and credentials independent.

## Shared sequence and next delivery details

The user clarified on October 27, 2026 that an ultimate goal across these tools
is DJing with a deeply organized, tagged library, probably through rekordbox.
The catalog's [DJ library workflow](https://github.com/mrdc1790/personal-music-library/blob/main/docs/DJ_LIBRARY_WORKFLOW.md)
owns tagging, exact audio-version identity, preparation preservation, musical
recipes, and a small local-audio/rekordbox pilot. That pilot need not wait for
this bridge or complete Spotify coverage. Keep Spotify migration separate: a
reviewed replacement does not approve changing a local file or copying cues
between edits. Obsidian is an optional view/editor for Markdown and private
research notes, with no required runtime, sync, or credentials integration.

The [shared integration roadmap](https://github.com/mrdc1790/personal-music-library/blob/main/docs/CATALOG_MIGRATOR_ROADMAP.md)
owns the repair phases. The versioned historical handoff is available. Outcome
history is available. Reusing imported evidence in a fresh preview remains
follow-up work.

## Next delivery sequence

1. **Retain evidence for each concrete repair.** Download the preview
   diagnostics JSON after a complete, unresolved, stopped, or failed attempt.
   Use an authorized sign-in and exact reviewed links for an account-backed
   pilot. Require a separate explicit confirmation for execution.
2. **Verify near-capacity repairs when needed.** Confirmation checks every
   target's fresh total items against complete pagination and a stable snapshot.
   It requires room for one temporary addition per source occurrence, including
   when the destination already appears. Unknown or insufficient room blocks
   all writes, including Liked Songs preparation. The synthetic suite covers
   exact fit, one over, inconsistent totals, and a blocked target in a batch.
   Subsequent external edits can still change capacity. Retain the verification
   evidence for any separately authorized near-capacity pilot.
   [Spotify save-limit FAQ](https://community.spotify.com/forum/en/kb/articles/792-is-there-a-save-limit-on-spotify).
3. **Export versioned historical discovery.** The
   [catalog CLI](https://github.com/mrdc1790/personal-music-library/blob/main/docs/EXAMPLES.md#review-a-saved-track-pair-in-the-browser-migrator)
   exports capture and account evidence, coverage, source versions, and ordered
   occurrences for review against an exact track pair.
4. **Open the export for read-only review.** The browser checks version, account,
   counts, positions, and coverage. It shows historical observations. Fresh
   Spotify discovery and confirmation remain separate user actions.
5. **Rehearse recovery with fictional inputs.** Keep live receipt export
   and long-term catalog import on hold pending retention review.
   Use **Saved repair attempts** to recover
   local evidence of an unfinished run. Review current state before considering
   a new repair. Automated reconciliation remains a separate follow-up.
   The offline test "unfinished duplicate repair" restores a pending POST
   with two source copies and one existing destination. A fresh scoped scan
   shows zero sources after success, two after a failed add, two after an
   add without removal, and one after an external edit. The last three
   previews allow confirmation. Inspect destination counts and order first:
   retrying after an unacknowledged successful add can add two extra copies.
   The journal stays unresolved in all four cases. It lacks the ordered
   baseline needed to attribute edits. No retry runs during recovery or scan.
6. **Validate later reuse of imported evidence.** Freshly enumerate all
   playlists, check versions across positive and negative historical results, read
   changed/new/unresolved sources, and freshly check selected Liked Songs and
   releases. Only unchanged complete evidence may be reused. Keep complete-coverage
   confirmation gates and fresh execution preflight/readback.

The catalog remains the primary development track. A selected-ID repair preview
can run independently when needed.

## Offline experiment: version checks against a cold scan

Run `npm test` and look for the offline version rehearsal. The fixture in
`spotify.test.js` uses five one-page playlists and a two-track membership
lookup. The baseline reads the current playlists with `inspectFreshPlaylist`.
The rehearsal calls the normal handoff validator and compares an invented
current manifest with the capture. Both runs have the same ordered URIs,
including two source placements around an existing destination.

| Discovery strategy | Version reads | Item pages | Liked Songs checks | Total |
| --- | ---: | ---: | ---: | ---: |
| All fresh | 10 | 5 | 1 | 16 |
| Compare then refresh | 9 | 3 | 1 | 13 |

The selective pass checks three eligible versions. A positive and a negative
still match. The changed negative, unfinished capture and new playlist each
need an independent read with versions before and after. A changed version
thus costs an additional lookup. Manifest retrieval and execution checks
are excluded from both totals. The page savings depend on the share of
unchanged playlists and their lengths.

The experiment requires the same account, exact pair and known market and
API mode for reuse. Unknown totals, relinks, missing items and inconsistent
identity evidence require fresh pages. Unverified discovery or unreadable
versions stop the comparison. Saved Liked Songs membership is never reused.
A subsequent change to a positive playlist fails execution preflight before
any playlist or library write in the synthetic test.

`discovery-rehearsal.js` is a test helper outside the served app. Imported
history remains read-only and cannot arm migration. A real or near-capacity
run still requires the source-use and recovery gates.

## Integration acceptance

- Reject unsupported/corrupt formats, wrong accounts, invalid positions/counts,
  and incomplete evidence masquerading as complete. Retain missing/local rows
  and identity uncertainty.
- Preserve ordering and duplicate multiplicity. Two source occurrences plus one
  existing destination must contribute three destination occurrences after a
  confirmed replacement; migration is not deduplication.
- Test unchanged positives and negatives, changed formerly negative playlists,
  newly created playlists, partial pages, repeated pages, changing snapshots,
  unknown Liked Songs freshness, interrupted storage commits, and failed reads.
- Test historical import with a request adapter that rejects every network call;
  imported evidence alone must never enable execution.
- Keep fresh execution checks and add/verify-before-remove tests, including
  failures that leave successful additions present while sources remain.
- Measure requests, storage, time, and memory. No unmeasured speed estimate,
  guaranteed instant preview, aggressive default concurrency, or quota bypass.

## Validation record and startup

The [selected-playlist walkthrough](README.md#walk-through-a-selected-playlist-preview)
uses the local browser fixture to check scope, repeats, and invalidation.
Automated tests cover capacity preflight. Live near-capacity and local-file
pilots and catalog file exchange remain open.

On October 27, `npm test` passed **65/65** migrator tests and
`python -m unittest test_library.py` passed **11** catalog tests. These are offline
fixtures, including the supplied IDs and an interrupted 581-playlist scan with a
changed formerly negative source. The October 22 native browser smoke test
demonstrated interrupted preview, tab close/reopen, and resume with one completed
playlist reused and one partial playlist resumed. It used synthetic metadata and
no Spotify credentials; it was not rerun for this docs-only refresh.

Default startup remains `npm start` on `http://127.0.0.1:5173/`. On October 22,
Windows reserved 5141–5240 and refused port 5173; an alternative startup on 18080
worked. That is dated workstation evidence, not a current port probe or proof the
server is still running. See [setup and port recovery](README.md#2-start-the-tool).
Register the exact actual redirect URI before sign-in. Changing host/port/profile
uses different browser storage and does not transfer a saved cooldown or cache;
never switch origins to evade a known wait. No developer-dashboard or Windows
reservation change was made by the recovery work.

Use [README](README.md) for operation, [incident history](RATE_LIMIT_INCIDENT.md)
for earlier failures and superseded policies, and
[reconciliation](CROSS_CLIENT_RECONCILIATION.md) for identity/device limits. The
catalog [roadmap](https://github.com/mrdc1790/personal-music-library/blob/main/docs/ROADMAP.md)
owns its database delivery priorities. Dated external research in those documents
has not been revalidated by this local documentation review.

## Historical plan and research — October 2 and 19, 2026

Retained from the previously published plan. Status statements in this section
are dated history; the implementation checkpoint above and shared roadmap own
current status and sequencing.

This supersedes the September conversation's performance estimates and proposed
integration. It is a design update, not an implemented bridge or live benchmark.
Personal Music Library was reviewed at commit
`ba6d7df625b7cdd23735184241424a5bb5590149`; companion browser documentation
was read from main on October 2.

### Current coordination — October 19, 2026

The [shared integration roadmap](https://github.com/mrdc1790/personal-music-library/blob/main/docs/CATALOG_MIGRATOR_ROADMAP.md) now owns the authoritative
implementation order and acceptance criteria. Its sequence supersedes the
October 2 sequence below: align docs, validate a manual workflow,
specify a proposal contract, add read-only export/import, return outcomes, then
consider incremental preview and executor consolidation. The historical handoff and finished outcome archive have since shipped.
Reusing imported placements for current reads remains deferred.

The catalog owns discovery/history/evidence; the browser is the preferred future
reviewed execution interface. Existing Python execution retains its restrictions
and remains available pending a capability/recovery comparison. The corrections,
performance caveats, and technical research below remain reference material.

### Current state

The catalog already provides durable resumable SQLite capture, imported snapshot
history, ordered occurrences, an exact-identity index, and a membership view.
Operational scan databases and historical catalog databases are different
formats. Data defaults to `%USERPROFILE%\MusicLibraryData`. Read-only local
inventory is available for explicit roots, with filename candidates and optional
WAV duration evidence. Recording equivalence, device reconciliation, and
full-library scale validation remain planned.

The separate browser migrator already supports selected Liked Songs membership,
verified replacement reads, a restricted localhost GET relay, serialized reads,
persisted cooldowns, and session preview page checkpoints. Resume revalidates
playlist snapshots. Discovery and selected saved membership are read again;
confirmed migration uses fresh reads. These checkpoints are recovery state,
not historical catalog backups or a durable mutation journal.

Neither project reads the other's data/code/credentials. The browser app is not
a frontend to the Python migration engine. That engine's execution restrictions
and durable journal remain separate.

### Corrections

- Withdraw the 10–30+ minute versus 2–8 minute estimates and guaranteed
  millisecond previews: no full-account measurements supported them.
- Withdraw the default recommendation for 5–10 concurrent playlist reads.
  A captured response reported `QUOTA_EXCEEDED` and a multi-hour `Retry-After`.
  The original quota consumer remains unknown; concurrency cannot increase quota.
- Development Mode apps owned by one developer share quota across Client IDs.
  Running both projects together is not an independent quota workaround.
- Do not stop scanning a playlist at its first match: migration must preserve
  all source occurrences and pre-existing destination occurrences.
- Refreshing only old positive matches cannot establish every current location.
  Formerly negative and newly created playlists may now contain the source.
- Complete API traversal establishes endpoint-scoped evidence, not universal
  desktop/phone Local Files or Liked Songs coverage.

### October 2 implementation sequence (superseded)

1. Resume the existing durable capture respecting its cooldown, validate useful
   coverage, and import a supported snapshot into the historical catalog. Keep
   partial evidence browseable with unknown coverage visible.
2. Measure request counts, pages, retries, cooldown time, imported rows, lookup
   latency, and memory. Current generic search loads snapshot rows; add a narrow
   SQL exact-instance query using the existing index before promising scale.
3. Define a versioned catalog discovery export: account, snapshot/time, schema,
   coverage, source IDs/versions, all occurrences/positions, returned/original
   identity evidence, reviewed mappings, and existing destination occurrences.
   Exclude credentials. Test duplicates, partial coverage, unknown identities,
   pre-existing targets, and account/version mismatches.
4. Add explicit read-only browser import. Label locations as observations from
   the selected capture, including age and coverage. Keep both apps independently
   runnable; export/import is the first bridge, with a local API considered later.
5. Add current-location refresh: fetch the editable playlist manifest, compare
   fresh versions across previously covered playlists, and read changed/new/unread
   sources. Reuse complete unchanged negative as well as positive results.
   Recheck selected Liked Songs membership separately. Preserve fresh target
   preflight and replacement verification; unknown coverage cannot bypass the
   executor's completeness/confirmation gates.
6. Build the catalog's planned recording resolver after coverage and exact-ID
   queries work. Single/album/deluxe candidates need evidence and review. Grouping,
   preferred release choice, migration, and deduplication are separate decisions.
   Local file/device evidence remains a separate source.

### Performance expectations to validate

| Workflow | Spotify reads | Remaining work |
|---|---|---|
| Historical catalog discovery | Zero | Local query and coverage display |
| Existing browser resume | Reuses validated completed pages | Discovery, version checks, changed/remaining pages |
| Future incremental current preview | Avoids unchanged content reads | Manifest/versions plus changed/new/unread sources |
| Migration confirmation | Fresh reads remain | Target preflight and write verification |
| Initial useful capture | No guaranteed duration | Durable progress and quota/cooldowns |

Illustration only: reducing a 3,000-read traversal to a 650-read incremental
preview saves about 78% of requests. This is not an account measurement or a
4.6× elapsed-time guarantee. Quota cooldowns can dominate duration. The largest
predictable saving is avoiding network scans for historical discovery and review.

### Updated references

- [Evidence/model, replacing DATA_MODEL.md](https://github.com/mrdc1790/personal-music-library/blob/ba6d7df625b7cdd23735184241424a5bb5590149/docs/EVIDENCE_AND_MODEL.md)
- [Roadmap and resolver/executor boundary](https://github.com/mrdc1790/personal-music-library/blob/ba6d7df625b7cdd23735184241424a5bb5590149/docs/ROADMAP.md)
- [SQLite decision](https://github.com/mrdc1790/personal-music-library/blob/ba6d7df625b7cdd23735184241424a5bb5590149/docs/STORAGE_DECISION.md)
- [Reference-tool review](https://github.com/mrdc1790/personal-music-library/blob/ba6d7df625b7cdd23735184241424a5bb5590149/docs/REFERENCE_PROJECTS.md)
- [Browser migrator current behavior](https://github.com/mrdc1790/spotify-shadow-release-migrator/blob/main/README.md)
- [Rate-limit incident; old sections are superseded](https://github.com/mrdc1790/spotify-shadow-release-migrator/blob/main/RATE_LIMIT_INCIDENT.md)
- [Spotify shared developer-account quotas](https://developer.spotify.com/documentation/web-api/references/changes/july-2026)
- [Spotify rate limits and snapshot reuse](https://developer.spotify.com/documentation/web-api/concepts/rate-limits)

Spotify Dedup is a heuristic duplicate-review reference, including distinct
single/album IDs; it does not prove audio equivalence or comparable quota.
The identified older tool is
[AfterForever667/spotify_songs_relink](https://github.com/AfterForever667/spotify_songs_relink).
Its one-playlist/Liked Songs scope and occurrence-collapsing behavior make it
unsuitable as a full-library migration performance benchmark. The current
catalog reference review records these differences; no account-backed runtime
comparison was performed.

The October 2 review checked the catalog documentation and lookup/scanner source.
The October 19 documentation update checked both projects' current guidance and
plans and links them to the shared roadmap; neither project's runtime behavior
changed.
