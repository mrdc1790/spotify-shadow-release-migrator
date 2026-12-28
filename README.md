# Spotify Playlist Migrator

> **Spotify integration status:** Live previews and migrations are paused while Spotify's current developer terms and the use of temporary recovery data are reviewed. The synthetic tests and browser demo use fictional data and do not require a Spotify account. [Spotify Developer Terms](https://developer.spotify.com/personal/documentation/terms)

When a re-release gives the same album new Spotify track IDs, repairing every playlist by hand can leave old versions scattered across the library. This JavaScript app previews a track or album swap across editable playlists and Liked Songs, then applies the reviewed plan after confirmation.

- **Recoverable preview** — IndexedDB stores account-scoped progress so a scan can resume after a rate limit or browser restart.
- **Safer writes** — Recheck targets, add and verify each replacement occurrence, then remove the old tracks. The app reports partial failures because Spotify has no transaction across playlists.
- **Try it locally** — Run `npm test`, or try the [synthetic browser smoke test](#test) to see preview recovery without a Spotify account.

[Write ordering and API helpers](spotify.js) · [Preview storage](preview-store.js) · [Failure and recovery notes](RATE_LIMIT_INCIDENT.md)

The [Personal Music Library roadmap](https://github.com/mrdc1790/personal-music-library/blob/main/docs/ROADMAP.md#next-work)
puts catalog coverage and capacity reporting first. Use native Spotify folders
to shuffle across playlist volumes for ongoing curation. Use this tool for a
specific track or release repair that needs a reviewed replacement.
[Spotify folder playback guide](https://community.spotify.com/forum/en/discussion/7411628/playlist-folders-are-now-available-on-mobile-here-s-how-to-organize-your-playlists).

For a saved catalog handoff, choose **Use this playlist** beside a
historical source placement. This fills the exact track pair and playlist
scope in Track mode. **Build preview** checks current Spotify state, and
**Confirm migration** remains the account-write step.

## Review local files by album

Open the offline artist page at /artist.html. Choose an existing audit snapshot
and enter an exact album name under **Local-file review by album**. This replaces
the artist filter. Choose **Review files**. Supply a saved Spotify track array
to compare against that album instead of the tracks in the audit.

Each local playlist occurrence has its own position. The review compares titles
before parentheses, brackets or featured credits and displays differences in
full titles, artists, explicit labels, duration and playability. Even a unique
match needs review. Incomplete sources leave gaps. The download is private
historical evidence and cannot be submitted as a migration.

The offline rehearsal checks one private, noncollaborative playlist. It models
appending one copy per selected position, verifying the entire ordered list
and checking the final result after removal. It cannot write to Spotify.
[Spotify's playlist guide](https://developer.spotify.com/personal/documentation/web-api/concepts/playlists#local-files)
says local files require positions, which resolve against the latest state even
with a snapshot ID. The [removal reference](https://developer.spotify.com/personal/documentation/web-api/reference/remove-items-playlist)
shows URI objects. The positional request format and concurrent edits remain
unverified. The API cannot add a local file back.

## Review Jon Connor offline

Run `npm run test:browser` and open **Review an artist offline** at the
printed localhost address, or append `artist.html` to that address.
The page loads independently of sign-in and blocks network connections
from its scripts. **Try the Jon Connor demo** uses fictional recordings.
Expand **Demo One** to see a like and two playlist positions under one ID.
The other ID already occurs once in that playlist. A repair that preserves
multiplicity would leave three copies of the replacement there.

1. Choose an existing Personal Music Library `snapshot.json`. The reviewer
   reads the entire file into browser memory. Use a computer with enough
   free memory for the uncompressed audit. SQLite files and single-pair
   catalog handoffs have different formats.
2. Enter the exact credit **Jon Connor**. Matching ignores case and extra
   spaces and includes featured appearances. Run a separate review for
   **John Connor** if needed. Similar spellings can identify different people.
3. Leave the second file empty to find related IDs in this audit. A pair
   may appear in both directions. To check a proposed re-release missing
   from the library, choose a saved JSON array of Spotify track objects
   instead. Each needs `id`, `name` and `artists` with names. Include artist
   IDs, `external_ids.isrc`, `duration_ms`, `explicit`, `is_playable` and
   `album` when available. An album's simplified tracklist can omit evidence.
4. Select **Review files** and filter the findings. Compare versions and
   release IDs. **Download private JSON report** saves the filtered artist's
   full findings, including playlist IDs and zero-based positions. The page
   displays one-based positions. Keep the file private and outside Git.

The reviewer groups by original ID when Spotify supplied one, otherwise
by returned ID. In a relink, the title and other metadata describe the
returned recording. A relink alone cannot establish which version is saved
today. The artist page showing no saves also cannot establish that a track
was removed.

An identical normalized title, shared ISRC or relinked returned ID can
surface a comparison. **Recording candidate** requires one comparison with
matching title, credits, artist IDs, ISRC and explicit flag, durations within
three seconds, and a playable comparison track in the supplied evidence.
Check conflicting, missing and ambiguous evidence separately. No candidate
means the available inputs did not identify a match. Unreadable playlists,
partial audits and unidentified rows leave gaps. The page never chooses
a canonical version or authorizes a migration. Live work remains paused.

## Import albums into a playlist

Use the importer to turn a list of releases into one private Spotify playlist.
It shares the [Migrator's Spotify sign-in](#2-start-the-tool). Start the app
with `npm start` and open the printed address in the same browser profile.
For a different port, register the exact redirect URI shown on the setup
screen before reconnecting.

1. Under **Import albums into a playlist**, paste one `Artist — Album` per
   line or select a UTF-8 text file. Ordinary headings, Markdown headings,
   malformed Unicode replacement characters, and common follow annotations
   are ignored. For example:

   ```text
   # Releases to explore
   Miles Davis — Kind of Blue
   Daft Punk — Discovery · You follow Daft Punk
   ```

2. Leave the destination blank to create **2026 — Unexplored Albums**.
   To append, enter the link, URI, or ID of a playlist you can edit and
   inspect through Spotify.
3. Select **Preview album import**. Review the matched, unmatched, and
   ambiguous releases, the totals, and **Tracks to add in order**. The
   preview makes read requests only. Matching checks the album title and
   Spotify artist credits. Spotify can classify an EP as a single. If
   several editions match, the report links to each and skips the entry.
   For an unmatched title or artist credit, check Spotify's spelling and
   build a new preview.
4. Select **Create “2026 — Unexplored Albums”** or **Confirm append**. The
   app follows the input's release order and each release's disc and track
   order, writes up to 100 items per request, and reads the playlist back to
   verify the appended tracks. Use **Open playlist in Spotify** to open the
   result. If the playlist is absent from **Your Library**, open it from
   that link and add the playlist to Your Library from Spotify.

The preview counts unavailable tracks separately and skips them. Identical
Spotify track IDs and Spotify-provided relinking identities are deduplicated.
Separate IDs for the same recording can still appear. Existing tracks stay in
their current positions, and new tracks append after them. The importer
only creates a private playlist or appends to the chosen destination.
It leaves Liked Songs, album saves, and artist follows alone.

If Spotify interrupts an import, completed batches can remain in the
playlist. Keep the destination link or ID and build a fresh preview with
the same list to skip tracks already present. For a destination that changes
after preview, build a fresh preview before confirming again. If playlist
creation fails without returning an ID, check Spotify for the playlist
before starting another new import.


## Implementation and plan status

The app supports persistent preview recovery, one-playlist repair, fresh
capacity checks, downloadable preview diagnostics, saved repair attempts, and
offline review of a catalog handoff. The [delivery plan](UPDATED_PLAN.md) and
[work status](WORK_STATUS.md) track the remaining account-backed pilots and
integration work.

## What it does

- **Track mode:** replace one specific track with another.
- **Album mode:** pair track positions by disc and track number, skip unchanged track IDs, and replace the remaining mapped tracks found in your playlists. Ambiguous or overlapping replacements stop before playlist discovery.
- Shows the exact track mapping, Liked Songs state, and affected playlists before changing anything.
- Track labels include the requested IDs and available album/date metadata, so
  two identically titled releases can still be distinguished during review.
- Adds every needed destination track first. If **any add fails, no source track is removed anywhere**.
- Preserves duplicate source occurrences: an existing destination occurrence does
  not cancel the replacement occurrence that the source contributes.
- Removes all occurrences of each source track after the add phase succeeds.

Final playlist reads verify both source removal and the expected destination
count, including copies that were present before the repair. Spotify has no
multi-playlist transaction. A partial result may leave both releases in a
playlist or leave the final state uncertain.

### Save a confirmed repair outcome

When an attempt finishes, click **Download private repair outcome**. The file
records the exact mappings, affected playlist IDs, observed playlist versions,
write attempts and response status, and the completed readback checks. A null
HTTP status means the browser received no response for that attempt. Keep this
file private. The catalog can
[archive it as history](https://github.com/mrdc1790/personal-music-library/blob/main/docs/EXAMPLES.md#archive-a-browser-repair-outcome).
After reopening, expand **Saved repair attempts** once your Spotify account is
verified. This browser profile keeps account- and app-scoped evidence before
each write and as responses and fresh playlist checks arrive. An unfinished
attempt can be downloaded as a private progress file. Inspect the current
playlist and build a fresh preview before considering another repair. Saved
attempts never restore confirmation or replay a write.

Keep recovery rehearsals synthetic during the live pause. Avoid copying
Spotify repair history into a long-term catalog. Browser evidence can survive
a restart and has no guaranteed automatic expiry. **Disconnect** clears local repair
history for the configured Spotify app.

## Cross-client disagreement and current scope

The preview screen is read-only: it never adds, removes, likes, or unlikes
anything. Therefore a destination will not appear in the listed playlists merely
because preview found them. The **Confirm migration** button is the account-write
boundary.

If phone and desktop disagree about Saved In or Liked Songs, preserve that as
conflicting evidence rather than treating it as a removal. See
[cross-client reconciliation](CROSS_CLIENT_RECONCILIATION.md).

Whole-library migration includes Liked Songs using Spotify's `/me/library` endpoints.
It freshly checks saved membership, saves and verifies every needed replacement,
and removes old likes only after playlist migration succeeds. Playlist migration
likewise re-fetches every target before mutation and verifies replacements before
source removal. Failed preflight blocks writes. Failed addition verification
blocks source removal. Once removal begins, a failed response or final
readback can leave a partial or uncertain result. Check that target's current
membership before attempting another repair.

For an older audit or preview, see the
[audit change guide](https://github.com/mrdc1790/personal-music-library/blob/main/docs/AUDIT_CHANGE_GUIDE.md#which-findings-carry-forward).

Existing users must reconnect once so Spotify can grant the newly required
`user-library-read` and `user-library-modify` scopes. The app invalidates its
older scope set automatically.


## How to tell which kind of duplicate you have

### Spotify share links and track IDs

Some users have observed Spotify share links in the form
`https://open.spotify.com/s/CODE`. The code is opaque: this app's parser accepts
canonical `/track/ID` and `/album/ID` URLs, Spotify track or album URIs, and
22-character IDs, but cannot extract an ID from an `/s/` link. The preview checks
the source and destination locally before starting a scan. It never follows
the share link. In the Spotify web player, find the track or album directly
and copy its address from the browser bar, or paste its Spotify URI. Availability of share-link
formats can vary; this observation does not establish that Spotify will remove
IDs from its Web API. The [Spotify ID documentation](https://developer.spotify.com/documentation/web-api/concepts/spotify-uris-ids)
describes current IDs and URIs.

Spotify has explained that a unique identifier in shared links can associate a
share with a recipient who opens it. For a canonical URL with a query string,
removing the `?` and everything after it removes that share identifier. An opaque
`/s/` code cannot be cleaned in the same way, and opening it may register the
share. Removing a share identifier does not make Spotify listening anonymous.
See [Spotify's explanation](https://community.spotify.com/t5/Other-Podcasts-Partners-etc/Spotify-Messages-Reading-Personal-Emails/m-p/7426673).

| What you see | Example | What to compare |
| --- | --- | --- |
| Two share links point to the same track ID | The same Spotify track URL with a different `si` query value | Read the ID in `/track/<ID>`. These links refer to one catalog object. |
| The same track is in one playlist twice | One Spotify URI at two positions | Review occurrences. A repair preserves both placements. |
| A single and album have different IDs | Tape B's “When I Saw You Again” single and the track on *Ghosts in the Static* | Compare the two release IDs, exact artist, recording ISRC when available, duration, and version. |
| Two copies of an entire release have separate IDs | Flatbush Zombies' *now, more than ever* exists under album IDs `0yb0TeDNLhAoNplQ31GWXR` and `5JtdyxeYQnYizizSev6tro` | Compare both complete tracklists. The identical album title can conceal different IDs for each track. |
| Spotify returns a replacement for a requested track | A market-specific response with `linked_from` | Keep the requested, original, and returned identities. A playable replacement can coexist with an older saved occurrence. |
| A different performance, edit, or master shares a title | Live, radio edit, remix, remaster, or clean version | Review the actual version before approving any replacement. |

For the Flatbush Zombies example, the two copies have six tracks in the same
title order. Track 1 (“herb”) has IDs `43uYudjennDT17Q0bL60Hm` and
`4DzjSVaq4w1jzTVoET8f3v`. Track 4 (“dirty elevator music”) has IDs
`04z06240Vjb63T2eow1TX8` and `3B7JmFqMmpRB6oCV2HAJun`. Start from the
exact old track ID, resolve its original album where available, then enumerate
that album and the proposed destination. Compare track order and metadata
before confirming. If the old album fails to load, search the saved catalog
and prior exports for its identity and leave unknown mappings for review.
[Spotify track relinking reference](https://developer.spotify.com/documentation/web-api/concepts/track-relinking).

## Setup (one time)

### 1. Create a Spotify developer app

1. Open the [Spotify Developer Dashboard](https://developer.spotify.com/dashboard).
2. Create an app and select **Web API**.
3. Open the app settings and add this exact Redirect URI:

    ```text
    http://127.0.0.1:5173/
    ```

4. Copy the app's **Client ID**. You do not need its Client Secret.

Spotify's current development-mode rules may require the app owner to have Premium and may limit which accounts can use the app.

### 2. Start the tool

Install [Node.js](https://nodejs.org/) 18 or newer, then run from this folder:

```powershell
npm start
```

Open [http://127.0.0.1:5173](http://127.0.0.1:5173), paste the Client ID, and authorize Spotify.

For a small test, add the source track to a disposable playlist you own. Paste
the source and replacement track links, then enter that playlist's link in
**Limit to one playlist**. **Build preview** checks that playlist only and
excludes Liked Songs. Review the shown playlist, releases, and occurrence count,
then use **Confirm migration** to apply the repair. The preview reuses unchanged
playlist pages on subsequent runs.

If Windows refuses the port with `EACCES`, it may be in an excluded TCP range
(inspect with `netsh interface ipv4 show excludedportrange protocol=tcp`). Use an
available port without changing Windows reservations, for example:

```powershell
$env:PORT = '18080'
npm start
```

Register `http://127.0.0.1:18080/` as an additional redirect URI in the same Spotify
developer app before connecting at that address. The setup screen displays the
actual redirect URI. Changing host, port, or browser profile uses different local
browser storage; it does not move an existing preview cache or cooldown record.
Do not change origin to try to bypass Spotify cooldowns.

## Using track mode

Choose **Tracks**, then paste either full Spotify links, Spotify URIs, or bare 22-character IDs.

```text
Source:      https://open.spotify.com/track/OLD_TRACK_ID
Destination: spotify:track:NEW_TRACK_ID
```

Yes: for a simple track swap, you can paste the two bare track IDs. **Source** is the old/shadow track that should disappear. **Destination** is the release you want to keep.

## Using album mode

Choose **Albums**, then paste the old and preferred album links/URIs/IDs:

```text
Source:      https://open.spotify.com/album/OLD_ALBUM_ID
Destination: https://open.spotify.com/album/PREFERRED_ALBUM_ID
```

The albums must have matching disc/track positions and the same track count. The preview lists every mapping, for example:

```text
1.1 · Old release track 1 → Preferred release track 1
1.2 · Old release track 2 → Preferred release track 2
```

If a deluxe edition has extra tracks or the sequencing differs, the tool refuses to guess and makes no changes. Use track mode for the exceptional tracks.

**Old-album navigation update (October 6, 2026):** the user reports that **View
album** on an old/shadow track now opens the old album, without an Android app
update. That restores access in the observed cases; it does not prove old/new
IDs or memberships were merged. Keeping the old release is valid; migrate only
when you want a different instance. See the [dated observation](CROSS_CLIENT_RECONCILIATION.md#october-6-2026-old-album-navigation).

## Important limitations

- Spotify only exposes playlist items for playlists you own or collaborate on.
  Any unreadable playlist leaves coverage unknown and blocks confirmation.
  Rate limits and other read failures stop the scan; they are never treated as empty.
- Album matching uses disc number + track number, not title similarity.
- Each ordinary playlist needs room for the replacement occurrences while the
  originals are still present. A 9,995-item playlist with ten replacements
  would temporarily need 10,005 slots. Review available space before confirmation.
  Confirmation [checks fresh playlist headroom](UPDATED_PLAN.md#next-delivery-sequence)
  for every temporary addition before either playlists or Liked Songs are changed.
  [Spotify save-limit FAQ](https://community.spotify.com/forum/en/kb/articles/792-is-there-a-save-limit-on-spotify).
- Local files and podcast episodes are not supported replacement targets. This app does not inventory the desktop Local Files collection, inspect audio folders, verify phone downloads, or reconcile device Liked Songs totals. Local rows in a scanned playlist are not proof of complete local coverage.

## Counts, local files, and ordinary release duplicates

Liked Songs support checks saved membership for the selected source/destination URIs; it is not a full saved-library audit. Desktop, phone, web, Spotifast, and API counts must retain their source, capture time, filters, and coverage. No count is a universal source of truth, and the Local Files total cannot simply be added to or subtracted from Liked Songs. Count disagreement cannot authorize migration or deduplication.

A single and later album may use different Spotify IDs for the same candidate recording without any shadow release or API relink. That case is in scope for an explicitly reviewed track mapping, but automatic recording-equivalence detection is not implemented. Album-position matching does not prove identical recordings; use track mode for single/album pairs. Keep remixes, live versions, edits, remasters, and clean/explicit variants distinct unless deliberately substituting versions.

Migration preserves source occurrence counts plus pre-existing destination occurrences. It is not deduplication: two source placements and one existing destination must produce three destination placements. Liked Songs tracks saved membership per URI instead of playlist multiplicity. See [reconciliation and taxonomy](CROSS_CLIENT_RECONCILIATION.md) for the shared plan and local-file coverage gap.

For the request-pacing design, the 429 incident that led to it, and the
remaining Spotify quota limits, see [Spotify preview rate-limit incident](RATE_LIMIT_INCIDENT.md).

The incident report describes the initial fix; the behavior below supersedes its retry policy.

## Rate-limit recovery

After a preview attempt ends, use **Download preview diagnostics**. The JSON
records elapsed time, scope, coverage counts, saved-page recovery, the last
read response, and the cooldown state. Endpoint counts use the upstream
attempt totals reported by the local relay. The button also appears after a
failed or stopped scan. The file omits account, playlist, and track identifiers,
titles, credentials, query strings, and provider error text. It describes the
latest attempt in this tab and carries no migration approval.

Track previews use two sequential `GET /tracks/{id}` requests. Spotify removed
batch `GET /tracks?ids=...` for development-mode apps; see the
[February 2026 migration guide](https://developer.spotify.com/documentation/web-api/tutorials/february-2026-migration-guide).

The former batch call was a compatibility defect, but its removal alone does not
prove the cause of a particular 429. Rate-limit messages now identify the HTTP
status, endpoint template (without IDs/query values), attempt, and whether a
usable Spotify `Retry-After` was visible. No tokens or account data are logged.

Album previews reuse the track list from Get Album when the page starts at
offset zero, has no next page, and contains the expected track count and
mapping fields. Other responses fall back to the paginated album-tracks
endpoint. This saves one request per complete embedded list, up to two per
album preview. [Spotify Get Album reference](https://developer.spotify.com/documentation/web-api/reference/get-an-album)

Spotify reads now pass through a restricted same-origin route on the existing
localhost server. This makes the real `Retry-After` readable even when Spotify
omits `Access-Control-Expose-Headers`. The relay accepts only allowlisted GET
endpoints, rejects foreign origins/hosts and redirects, uses bounded timeouts,
and never stores credentials or account responses on disk. PKCE/token refresh
stay in the browser; confirmed writes still go directly to Spotify. Restart
`npm start` after updating so the running server includes the relay.

The server must have network access to Spotify. A server started inside a
restricted agent sandbox may receive `EACCES` before contacting Spotify; this is
a local connection failure, not a quota response. The relay reports that failure
without exposing credentials or raw network errors. Current-user playlist
pagination can return `/users/{id}/playlists` next links; the relay maps that alias
to `/me/playlists`, retaining the page query and keeping reads scoped to the
authenticated user. The sibling catalog already accepts Spotify pagination links;
no companion change is required.

The relay serializes reads across tabs and preserves a detected cooldown in
memory. The browser persists cooldowns in local storage per Client ID. Long
cooldowns stop promptly without replaying requests. If no usable retry header
exists, the browser blocks further requests with an unknown deadline rather
than guessing when Spotify will recover. **Check Spotify availability** permits
one deliberate read of the playlist-list endpoint while the deadline is unknown.
It never retries automatically and cannot bypass a known future deadline. A fresh
unknown 429 enforces a 30-second local minimum between checks; this is not a Spotify
recovery estimate. Success unlocks preview, but migration still requires a new
complete preview. Failed checks retain the pause. Use **Record a cooldown from Spotify** to enter a
verified local retry date/time from a prior response; this cannot shorten a
known later deadline. Missing browser storage weakens persistence across reloads,
but in-memory checks still apply while the page/server remains open.

Transient HTTP 500/502/503/504 reads have at most two retries, after two and four
seconds. Network failures, redirects, authentication errors, and writes are not
replayed by the relay. Spotify's quota cannot be reset by reloading or restarting.

Preview pages now commit to this browser's **IndexedDB**, scoped to Client ID,
account, and playlist. The cache contains ordered item URIs and page/version
progress; a separate local draft remembers the selected links and mode. It stores
no credentials. Closing and reopening the tab can resume saved work at the same
browser profile and exact origin (host and port). Browser site-data deletion,
private browsing, or browser eviction can still remove it; it is not a backup.

**Resume preview** rechecks the selected releases, freshly discovers playlists and
Liked Songs membership, then checks a fresh snapshot for every playlist, including
previously negative results. Unchanged completed playlists need one version read;
partial playlists continue at their next saved page. Changed playlists are read
again. Totals, repeated pages, and snapshots are validated before completion.
Old same-tab checkpoints are promoted to IndexedDB when loaded. The progress row
shows checked, remaining, reused, resumed, changed, fetched-page, and unresolved counts.

**Stop scan** stops before another read is dispatched, after the current read and
any resulting checkpoint save. A timeout or quota pause also retains successful
pages. Storage failures visibly fall back to session storage, then memory; those
fallbacks have weaker recovery guarantees. Disconnect removes preview data for
this Client ID and clears this tab's tokens; an erase failure is reported.

Account identity must be checked before checkpoint access, including when a saved
cooldown prevented the startup profile read. Missing identity blocks preview.
The immutable `account_id` is preferred, with an `id` fallback for older responses;
checkpoints under the same verified profile's legacy ID are promoted on load.
This follows Spotify's [current profile identity guidance](https://developer.spotify.com/documentation/web-api/reference/get-current-users-profile).
Partial, unreadable, or persistently changing playlists still block confirmation.
Confirmed migration always uses fresh reads and never trusts cached preview
contents for its final safety checks. A completed personal-library database is
**not required** for this recovery feature.

### Why the library scanner appeared more resilient

The comparison with commit `18b8dcc5445305907ea7f5581c9d37584cee69d9` showed the
same playlist-list endpoint in the old app. That commit sent parallel metadata
reads, capped retry waits at ten seconds, and continued through unreadable
playlists. Reverting would not undo a server-side quota rejection and would
restore those failure modes.

The sibling catalog's Python client can read all HTTP response headers, records
cooldowns, checkpoints pages in SQLite, and revalidates snapshots on resume.
This app now adopts those principles without sharing credentials, files, or
runtime code. The browser's persistent preview cache is recovery data, not a
historical catalog or durable catalog backup. A larger total number of API reads does not establish a larger quota:
client identity, timing, endpoint limits, and retained progress matter. The
original quota trigger remains unproven; no live quota probe was used to test
these changes. The sibling code/tests were inspected; no companion edit is needed.

## Related catalog project

The [shared integration roadmap](https://github.com/mrdc1790/personal-music-library/blob/main/docs/CATALOG_MIGRATOR_ROADMAP.md) is authoritative for cross-project
ownership and acceptance criteria. Expand **Review a saved catalog handoff** to
open a version 1 file from the catalog's
[`export-migrator` walkthrough](https://github.com/mrdc1790/personal-music-library/blob/main/docs/EXAMPLES.md#review-a-saved-track-pair-in-the-browser-migrator).
The browser checks it against the signed-in account and shows the capture date,
source positions, destination positions, and unresolved coverage. Opening the
file makes zero requests. Enter the track IDs in the repair form and build a
fresh preview if you want to review a migration.

The [October 2 performance/design note](UPDATED_PLAN.md) retains benchmark and
quota corrections; its implementation sequence is superseded by the shared roadmap.

[Personal Music Library](https://github.com/mrdc1790/personal-music-library) is the separate, evidence-preserving local catalog for read-only Spotify captures, historical snapshots, duplicate/overlap analysis, local-track references, and reconciliation research. This app is the narrower reviewed migration surface.

The shared long-term goal is a deeply organized, tagged library for DJing,
probably through rekordbox. The catalog's [DJ library workflow](https://github.com/mrdc1790/personal-music-library/blob/main/docs/DJ_LIBRARY_WORKFLOW.md)
owns the planned local-audio tags, filters, preparation preservation, and exchange
pilot. This migrator changes reviewed Spotify references only; a migration does
not transfer audio, cues, grids, or rekordbox preparation. Obsidian can optionally
edit the existing Markdown docs; neither app requires a vault or plugin.

Both projects preserve duplicate occurrences, record unreadable playlists as
unknown coverage, and keep preview read-only. They exchange explicitly selected
files and run with independent storage and OAuth sessions.

## Test

### Walk through an album import preview

1. Run `npm run test:browser` and open the localhost address it prints.
2. Paste `Fixture Artist — Fixture EP` into **Import albums into a playlist**
   or load a text file containing that line. Select **Preview album import**.
   Expect one release track and one track to add, **Fixture Track**.
3. Edit the input or destination and confirm the create button disables
   until a fresh preview. Open `/smoke-status` on the fixture origin to
   verify zero writes. The fixture blocks account writes.

### Walk through a selected-playlist preview

1. Run `npm run test:browser` and open the localhost URL it prints. The fixture
   fills in synthetic source and destination data, so start with that pair.
2. Enter `1111111111111111111111` in **Limit to one playlist** and click
   **Build preview**. Expect **Only playlist: Synthetic playlist 1**, two
   source occurrences to replace, and **Liked Songs excluded**. The existing
   destination copy stays separate from the two required additions.
3. Edit the playlist field after preview to see confirmation become disabled.
   Open `/smoke-status` on the same local origin to inspect fixture counts.
   The selected preview uses playlist-specific reads and reports zero writes.
4. Clear the scope and build again to exercise the separate whole-library
   recovery case below. Use the `npm test` capacity cases for exact fit, one
   over the limit, inconsistent totals, and a blocked target in a batch.

### Run the automated suite and recovery fixture

```powershell
npm test
```

`npm test` includes the supplied Tape B IDs and a synthetic 581-playlist
interruption/reload case, preserving duplicate occurrences and discovering a
changed formerly negative playlist. These fixtures do not establish live account
membership, metadata equivalence, quota availability, or a successful migration.

For a real-browser IndexedDB recovery smoke test, run `npm run test:browser` and
open its printed localhost URL. It is visibly labeled synthetic, blocks external
requests and writes, and uses no Spotify credentials. Build preview to trigger an
intentional interrupted read, close and reopen the same URL, then Resume preview.
Expect one reused playlist, one resumed playlist, one fetched page, and enabled
confirmation after complete coverage. Do not use this fixture as a live migration
tool. Use `npm start` on the configured OAuth origin for the real application.

Authentication uses Authorization Code with PKCE and no Client Secret. Tokens are retained by the browser; each read transiently passes its access token through the local relay to Spotify. The relay never logs or saves tokens.

### Saved waits and request volume

A saved cooldown disables Build preview and shows its deadline and countdown.
Expiry unlocks the button without sending a request. Starting a new local server
or reloading the page does not erase the saved wait. Until a profile read succeeds,
the account row says that the account has not been checked.

The per-page counter reports upstream read attempts returned by the local relay
(including its bounded retries), and direct write attempts. A relay-blocked request
counts as zero upstream attempts. This is not an app-wide Spotify quota meter.

Commit `629a958a26e9ded45a660d21f543ac5a8a29c080` also fetched two track
records before listing playlists. Its lack of pacing and continuation after failed
playlist reads are not safe recovery strategies. The added Liked Songs and snapshot
reads happen after playlist discovery, so they cannot explain an initial rejection
of that list request. The original quota trigger has not been established.

The scanner checks a fresh version immediately before each playlist read, because
a version listed during discovery may be stale by the time a long scan reaches it.
New reads also verify the version after pagination; unchanged completed pages need
only one fresh version check. If a version changes during reading, old pages are
discarded and that playlist is reread once. If it changes again, it is listed as
unresolved and the scanner continues with other playlists. Rebuilding preview
rechecks the saved versions and retries unresolved playlists. Incomplete coverage
still blocks migration. There is no background polling or automatic migration.
Confirmed migration never uses preview checkpoints for its final safety checks.

### Development quota shared with other projects

Spotify's [July 23, 2026 announcement](https://developer.spotify.com/blog/2026-07-23-web-api-quota-updates)
and [quota documentation](https://developer.spotify.com/documentation/web-api/concepts/quota-modes)
state that Development Mode apps owned by one developer share quota, including
across different Client IDs. Endpoints are grouped into shared quota buckets;
Spotify does not publish their exact groupings or limits. `QUOTA_EXCEEDED`
identifies quota exhaustion, distinct from the short rolling-window rate limit.
If the music-library app belongs to the same developer, its traffic can consume
quota used by this migrator. The captured response establishes exhaustion but
does not establish which project consumed it or what today's response would be.
The sibling's cooldown code was checked; no companion runtime edit is needed.
