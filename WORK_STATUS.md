# Work status

## December 21, 2026 - local album review

Use [offline local album review](README.md#review-local-files-by-album) for saved
placements. The normal one-playlist draft and finished outcome archive already
work for exact Spotify IDs. Neither supports local removal. All 87 tests passed,
including a synthetic private playlist rehearsal. Chromium exercised both review
modes. Live previews and writes remain paused. A private live pilot still needs
API and retention review and separate approval.

The [audit change guide](https://github.com/mrdc1790/personal-music-library/blob/main/docs/AUDIT_CHANGE_GUIDE.md)
connects the recent commits to older membership, availability, and repair findings.


## December 12, 2026 — offline artist review

[Jon Connor walkthrough](README.md#review-jon-connor-offline) uses fictional
data. Review one audit or compare against an existing tracklist. No OAuth,
live calls, automatic mapping, or changes to account-write rules. The
December 11 policy pause remains in place.

All 85 tests passed. A simulated 240-like run across three playlists kept
315 replacement placements plus three existing copies. Dropping one
addition blocked all removals. Chromium verified the mobile demo, file
import, filter and download, then resumed an interrupted synthetic preview
with zero writes. Real account coverage and release identity remain unknown.

## December 4, 2026 — open a saved placement as a one-playlist draft

The historical handoff can populate a track pair and playlist scope after the
user selects a matching playlist. This clears any prior approval and keeps
current preview and execution as separate steps. A Liked Songs observation
does not offer a one-playlist fill action.

## December 3, 2026 — review selected historical playlists

The catalog can export specific playlists for a repair using its repeatable
`--playlist` option. The same browser import handles these smaller files,
shows selected coverage, and leaves Liked Songs out of their historical scope.
Build a fresh one-playlist preview before confirming a repair.
See the [catalog handoff example](https://github.com/mrdc1790/personal-music-library/blob/main/docs/EXAMPLES.md#review-a-saved-track-pair-in-the-browser-migrator).

## December 3, 2026 — repair evidence survives a reload

The browser saves account-scoped repair evidence before sending writes, then
updates it as responses and fresh playlist verification arrive. **Saved repair
attempts** reopens finished outcomes and unfinished progress. A pending action
remains uncertain. Reopening evidence grants no execution approval.
All 76 automated tests passed. Chrome reloaded during a synthetic pending
write, downloaded the unfinished record, and kept confirmation disabled.

## December 3, 2026 — final verification and repair outcomes

Album previews skip unchanged IDs and reject ambiguous source/destination
overlap. Playlist preflight detects newly present mapped tracks. Final
playlist verification now checks that every expected replacement copy remains
after source removal. [Download the private outcome](README.md#save-a-confirmed-repair-outcome)
and archive it in the catalog after the attempt. All 75 tests passed. Chrome
downloaded a synthetic incomplete result, and the catalog imported it once
across two attempts.

## December 3, 2026 — review saved catalog placements

Open a v1 catalog handoff to review a captured track pair and its placement
positions. Version, account, counts, source coverage, and positions are checked
locally. Historical review performs zero Spotify calls, and execution still
requires a separately built preview. See [catalog handoff](README.md#related-catalog-project).
All 73 automated tests passed. In Chrome, the catalog's generated fixture
showed two source positions and made zero additional requests.

## December 3, 2026 — downloadable preview diagnostics

Download aggregate evidence from the last preview attempt, including when a
scan stops before it can render results. Counts cover relay-reported Spotify
attempts, discovered and unresolved playlists, resumed work, Liked Songs
coverage, and cooldown status. The report contains no track, playlist, or
account identifiers. See [rate-limit recovery](README.md#rate-limit-recovery).
All 72 automated tests passed. Chrome downloaded and parsed the report after
a synthetic one-playlist preview with zero write attempts.

## November 27, 2026 — reproducible repair walkthrough

The [synthetic browser walkthrough](README.md#walk-through-a-selected-playlist-preview)
covers playlist scope, duplicate counts, preview invalidation, and recovery.
The capacity and live pilot statuses are recorded in the [plan](UPDATED_PLAN.md#next-delivery-sequence).
All 71 automated tests passed. Chrome verified selected-playlist preview and
confirmation invalidation after editing the scope.

## November 26, 2026 — confirmed repair capacity preflight

Every affected playlist must have a freshly verified total and enough room for
all temporary replacements before Spotify writes begin. Confirmed playlist
reads verify pagination between snapshot checks. The synthetic tests include
exact fit, one over, missing totals, and a multi-playlist preflight failure
that prevents Liked Songs preparation. All 71 tests passed. A live
near-capacity repair has yet to be verified.

## November 26, 2026 — repairs scoped to one playlist

**Limit to one playlist** restricts discovery, resume, and confirmed execution
to one playlist and excludes Liked Songs. Editing the selected playlist
invalidates the preview. The prior authorized disposable-playlist pilot
verified one replacement. The offline suite covers selected scope, duplicate
source occurrences, a pre-existing destination, and invalid links. All 69
tests passed. A synthetic Chrome preview verified the selected playlist name,
absence of whole-library reads, and confirmation invalidation after editing.

## November 19, 2026 — local server checks

The local server now reports the bound port, rejects invalid port settings,
and restricts static files to GET and HEAD. The documented minimum is
Node.js 18. All 67 tests passed, including a loopback HTTP fixture.
[Server change](https://github.com/mrdc1790/spotify-shadow-release-migrator/commit/17a0a6fcc18c69c3227e5c523addaa2cfaf471be).

## November 6, 2026 — fewer album preview requests

Album previews reuse complete track lists from Spotify's Get Album response.
Missing or incomplete lists use the paginated album-tracks endpoint. The
synthetic controller test checks reuse and fallback in one read-only preview.
All 66 migrator tests passed. The reconciliation guide records the available
evidence for native Spotify duplicate controls. [Preview request behavior](README.md#rate-limit-recovery) · [Native playlist controls](CROSS_CLIENT_RECONCILIATION.md#native-playlist-controls)

## November 5, 2026 — catalog first, migrator for repairs

Native folder playback makes playlist volumes practical for continuing manual
curation. The [catalog roadmap](https://github.com/mrdc1790/personal-music-library/blob/main/docs/ROADMAP.md#next-work)
owns the first deliverable, a read-only capacity baseline. The browser migrator
retains its repair role. The catalog bridge and browser mutation journal are
deferred. A capacity preflight is planned for safe repair of nearly full
playlists. This pass updates documentation.

## Continue here

For a concrete repair, start with an authorized read-only preview and retain
sanitized request counts, coverage, recovery behavior, and any final error.
Follow the [repair sequence](UPDATED_PLAN.md#next-delivery-sequence) before
using a near-capacity target or reusing historical evidence in a current preview.

## October 27, 2026 — DJ goal alignment and publication

README, UPDATED_PLAN, and context now link to the catalog's
[DJ library workflow](https://github.com/mrdc1790/personal-music-library/blob/main/docs/DJ_LIBRARY_WORKFLOW.md):
the shared goal is a deeply organized, tagged library for DJing, probably through
rekordbox. The catalog owns the planned tagging, musical recipes, exact audio
versions, and preparation-preservation pilot. Spotify migrations do not transfer
audio or DJ preparation. A local-audio pilot can proceed independently of the
catalog/browser bridge.

Obsidian remains optional for Markdown editing and private research; local
`.obsidian/` settings are ignored. This follow-up changes documentation and
ignore rules only, with no runtime, OAuth, account, or rekordbox changes. The
earlier preservation record below remains historical context.

Publication checks: 65 migrator tests and 11 sibling catalog tests passed;
added local/cross-repository links and anchors and Git whitespace checks passed.

## Preserved work

The local changes were uncommitted while main was two commits behind origin/main.
Both upstream planning commits were incorporated. The earlier October 2/19 plan
and research remain in the historical section of [UPDATED_PLAN.md](UPDATED_PLAN.md).
No evidence established why the local work had been left uncommitted.

- IndexedDB preview checkpoints with awaited commits and visible session/memory fallback.
- Verified account scoping, legacy checkpoint promotion, saved drafts, resume/stop,
  progress counters, and invalidation when selected mappings change.
- Fresh playlist versions, bounded retries for changing sources, and unresolved
  coverage that blocks confirmation while other playlists continue.
- Current-user pagination alias handling, sanitized relay diagnostics, localhost
  port guidance, exact release labels, offline tests, and synthetic browser harness.
- Dated reconciliation observations and catalog integration ownership/acceptance.

Confirmed execution retains its separate fresh-read and add/verify-before-remove
path. Preview recovery is not a durable mutation journal or catalog backup.

## Validation and linked impact

`npm test`: 65/65 passed on October 27. Fixtures include duplicate occurrences,
storage failure, stop/resume, account scoping, and an interrupted 581-playlist
scan with a changed formerly negative source. The catalog's
`python -m unittest test_library.py`: 11 tests passed.

The October 22 browser close/reopen test was synthetic; it was not rerun in this
preservation pass. `npm run test:browser` starts the manual synthetic harness;
it does not itself run an automated browser assertion suite. Authenticated
acceptance for the supplied track pair remains pending. No Spotify account scan,
mutation, OAuth configuration change, or deployment was performed in this pass.

Both repositories were reviewed. Catalog changes are documentation only; neither
application imports the other's runtime, storage, or credentials. Personal data
and tokens are excluded from the commits.
