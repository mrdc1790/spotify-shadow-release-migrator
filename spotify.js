export const API_BASE = 'https://api.spotify.com/v1';

export function retryAfterMilliseconds(retryAfter, fallback = 30000) {
    const seconds = Number(retryAfter);
    return Number.isFinite(seconds) && seconds > 0 ? Math.ceil(seconds * 1000) : fallback;
}

export function createSpotifyQueue({
    now = Date.now,
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    readCooldown = () => 0,
    saveCooldown = () => {},
    onWait = () => {},
    minimumInterval = 350,
    maxRetries = 5,
    maxAutomaticWait = 60000,
} = {}) {
    let tail = Promise.resolve();
    let nextRequest = 0;
    let cooldown = 0;
    let interval = minimumInterval;
    let unknownCooldown = false;
    let diagnostic = 'A saved cooldown is active; its original response details are unavailable.';

    function deadline() {
        const record = readCooldown();
        if (record && typeof record === 'object') {
            unknownCooldown = record.unknown === true;
        }
        const stored = Number(record && typeof record === 'object' ? record.until : record);
        if (Number.isFinite(stored)) cooldown = Math.max(cooldown, stored);
        return cooldown;
    }

    function rateLimitError() {
        deadline();
        const error = new Error(
            unknownCooldown
                ? `${diagnostic} Spotify cooldown duration is unknown. Requests are blocked until you record a verified retry time. No automatic retry.`
                : `${diagnostic} Spotify rate limit: next permitted attempt ${new Date(deadline()).toLocaleString()} ` +
                  `(${Math.max(1, Math.ceil((deadline() - now()) / 1000))} seconds) before trying again. ` +
                  'Request stopped. Rebuild a complete preview before migration. Reloading does not clear this cooldown.',
        );
        error.status = 429;
        error.retryAt = unknownCooldown ? null : deadline();
        return error;
    }

    function enqueue(request, label = 'Spotify API', recoveryProbe = false) {
        const queued = tail.then(async () => {
            // Fail queued/new jobs after a stopped request instead of starting another retry cycle.
            if (deadline() > now() || (unknownCooldown && !recoveryProbe)) throw rateLimitError();
            for (let attempt = 0; ; attempt++) {
                let remaining;
                while ((remaining = Math.max(deadline(), nextRequest) - now()) > 0) {
                    if (remaining > maxAutomaticWait) throw rateLimitError();
                    await sleep(remaining);
                }
                let response;
                try {
                    // Authentication is checked by the caller here, after any cooldown.
                    response = await request();
                } finally {
                    nextRequest = now() + interval;
                }
                if (response.status !== 429) {
                    if (recoveryProbe && response.ok) {
                        unknownCooldown = false;
                        saveCooldown({ unknown: false, until: cooldown });
                    }
                    return response;
                }
                interval = Math.min(10000, interval * 2);
                const header = response.headers.get('Retry-After');
                const seconds = Number(header);
                const serverDelay = Number.isFinite(seconds) && seconds > 0;
                const headerState =
                    header === null
                        ? 'unavailable to this page'
                        : seconds === 0
                          ? 'zero or empty'
                          : 'invalid';
                let quotaReason = '';
                try {
                    if ((await response.clone().json()).error?.reason === 'QUOTA_EXCEEDED') {
                        quotaReason = ' QUOTA_EXCEEDED.';
                    }
                } catch {}
                diagnostic =
                    `HTTP 429 on ${label} (attempt ${attempt + 1}). ` +
                    (serverDelay
                        ? `Spotify Retry-After: ${seconds} seconds.`
                        : `Retry-After is ${headerState}.`) +
                    quotaReason +
                    (quotaReason
                        ? ' Development apps owned by the same Spotify developer share quota, including other apps.'
                        : '');
                if (!serverDelay) {
                    unknownCooldown = true;
                    // A local minimum between deliberate checks, not a recovery estimate.
                    cooldown = Math.max(cooldown, now() + 30000);
                    saveCooldown({ unknown: true, until: cooldown });
                    throw rateLimitError();
                }
                const delay = Math.max(retryAfterMilliseconds(header, 30000), 1000 * 2 ** attempt);
                cooldown = Math.max(deadline(), now() + delay);
                unknownCooldown = false;
                if (attempt >= maxRetries) cooldown = Math.max(cooldown, now() + 30000);
                saveCooldown(cooldown);
                if (recoveryProbe || attempt >= maxRetries || delay > maxAutomaticWait)
                    throw rateLimitError();
                onWait(cooldown - now(), diagnostic);
            }
        });
        tail = queued.catch(() => {});
        return queued;
    }
    enqueue.check = () => {
        if (deadline() > now() || unknownCooldown) throw rateLimitError();
    };
    enqueue.probeUnknown = (request, label) => {
        if (!enqueue.cooldownState().unknown)
            return Promise.reject(new Error('An availability check requires an unknown cooldown.'));
        return enqueue(request, label, true);
    };
    enqueue.cooldownState = () => {
        deadline();
        return {
            paused: unknownCooldown || cooldown > now(),
            unknown: unknownCooldown,
            retryAt: unknownCooldown ? null : cooldown,
            probeAt: cooldown,
        };
    };
    enqueue.recordCooldown = (until) => {
        if (!Number.isFinite(until) || until <= now())
            throw new Error('Enter a future retry time from Spotify.');
        cooldown = Math.max(deadline(), until);
        unknownCooldown = false;
        diagnostic = 'Using the retry time recorded from Spotify.';
        saveCooldown({ unknown: false, until: cooldown });
    };
    return enqueue;
}

export function buildAuthorizationUrl({ clientId, redirectUri, scopes, challenge, state }) {
    const url = new URL('https://accounts.spotify.com/authorize');
    url.search = new URLSearchParams({
        client_id: clientId,
        response_type: 'code',
        redirect_uri: redirectUri,
        scope: scopes,
        code_challenge_method: 'S256',
        code_challenge: challenge,
        state,
    });
    return url;
}

export function parseSpotifyInput(input) {
    const value = String(input || '').trim();
    if (/^https?:\/\/open\.spotify\.com\/s\/[^/?#]+/i.test(value))
        throw new Error(
            'This Spotify share link hides the item ID. Copy the track or album URL from the Spotify web player address bar, or paste its Spotify URI or 22-character ID. Opening a shared link may identify you to the sender.',
        );
    let match = value.match(/^spotify:(track|album):([A-Za-z0-9]{22})$/);
    if (match) return { type: match[1], id: match[2] };
    try {
        const url = new URL(value);
        if (url.hostname === 'open.spotify.com') {
            match = url.pathname.match(/^\/(track|album)\/([A-Za-z0-9]{22})(?:\/|$)/);
            if (match) return { type: match[1], id: match[2] };
        }
    } catch {}
    if (/^[A-Za-z0-9]{22}$/.test(value)) return { type: null, id: value };
    throw new Error('Enter a Spotify track or album URL, URI, or 22-character ID.');
}
export function parseTrackId(input) {
    const parsed = parseSpotifyInput(input);
    if (parsed.type === 'album') throw new Error('Expected a track, but received an album.');
    return parsed.id;
}
export const trackUri = (id) => `spotify:track:${id}`;
export const itemUri = (row) => row?.item?.uri || row?.track?.uri || null;
export async function collectPages(firstUrl, request) {
    const items = [];
    const seen = new Set();
    let url = firstUrl;
    while (url) {
        if (seen.has(url))
            throw new Error('Spotify repeated a page; coverage could not be verified.');
        seen.add(url);
        const page = await request(url);
        if (
            !page ||
            !Array.isArray(page.items) ||
            !(page.next === null || (typeof page.next === 'string' && page.next.length > 0))
        ) {
            throw new Error(
                'Spotify returned incomplete pagination; coverage could not be verified.',
            );
        }
        items.push(...page.items);
        url = page.next;
    }
    return items;
}
// Checkpoint only preview reads. Confirmed execution always performs uncached reads.
export function createPlaylistCheckpoints({
    load = () => null,
    save = () => {},
    onProgress = () => {},
} = {}) {
    const memory = new Map();
    async function changed(id) {
        memory.delete(id);
        await save(id, null);
        onProgress({ type: 'changed', id });
        const error = new Error('Playlist changed during preview; its old pages were discarded.');
        error.code = 'PLAYLIST_CHANGED';
        return error;
    }

    async function inspect(id, request) {
        function isPlaylistPage(url) {
            try {
                const parsed = new URL(url);
                return (
                    parsed.origin === 'https://api.spotify.com' &&
                    parsed.pathname === `/v1/playlists/${id}/items` &&
                    !parsed.username &&
                    !parsed.password &&
                    !parsed.hash
                );
            } catch {
                return false;
            }
        }
        const metadataUrl = `${API_BASE}/playlists/${id}?fields=snapshot_id`;
        // A large scan may reach this playlist long after discovery. Use a fresh
        // version immediately before reading or resuming, then verify it afterward.
        const current = await request(metadataUrl);
        if (!current?.snapshot_id) throw new Error('Playlist snapshot is unavailable.');
        let cached = memory.get(id) || (await load(id));
        if (cached && cached.snapshot !== current.snapshot_id)
            onProgress({ type: 'changed', id });
        if (
            !cached ||
            cached.snapshot !== current.snapshot_id ||
            !Array.isArray(cached.rows) ||
            !Array.isArray(cached.seen) ||
            typeof cached.complete !== 'boolean' ||
            !cached.rows.every(
                (row) => row?.item && (row.item.uri === null || typeof row.item.uri === 'string'),
            ) ||
            !cached.seen.every(isPlaylistPage) ||
            cached.seen.length === 0 ||
            new Set(cached.seen).size !== cached.seen.length ||
            !(Number.isInteger(cached.total) && cached.total >= cached.rows.length) ||
            !(cached.next === null || isPlaylistPage(cached.next)) ||
            (cached.next === null && cached.rows.length !== cached.total) ||
            (cached.complete && (cached.next !== null || cached.rows.length !== cached.total))
        ) {
            cached = {
                snapshot: current.snapshot_id,
                rows: [],
                next: `${API_BASE}/playlists/${id}/items?limit=50`,
                seen: [],
                total: null,
                complete: false,
            };
        }
        if (cached.complete) {
            onProgress({ type: 'reused', id, rows: cached.rows.length });
            return cached.rows;
        }
        if (cached.rows.length || cached.seen.length)
            onProgress({ type: 'resumed', id, rows: cached.rows.length });
        memory.set(id, cached);
        while (cached.next) {
            if (cached.seen.includes(cached.next))
                throw new Error('Repeated playlist page; preview incomplete.');
            const page = await request(cached.next);
            if (
                cached.total !== null &&
                Number.isInteger(page?.total) &&
                cached.total !== page.total
            ) {
                const latest = await request(metadataUrl);
                if (latest?.snapshot_id && latest.snapshot_id !== cached.snapshot)
                    throw await changed(id);
            }
            if (
                !page ||
                !Array.isArray(page.items) ||
                !Number.isInteger(page.total) ||
                page.total < 0 ||
                !(page.next === null || isPlaylistPage(page.next)) ||
                (cached.total !== null && cached.total !== page.total) ||
                cached.rows.length + page.items.length > page.total ||
                (page.next === null && cached.rows.length + page.items.length !== page.total) ||
                (page.next && page.items.length === 0)
            ) {
                throw new Error('Incomplete or changing playlist pagination; preview unavailable.');
            }
            cached.rows.push(...page.items.map((row) => {
                const item = { uri: itemUri(row) };
                const originalUri = (row?.item ?? row?.track)?.linked_from?.uri;
                if (typeof originalUri === 'string') item.linked_from = { uri: originalUri };
                return { item };
            }));
            cached.total = page.total;
            cached.seen.push(cached.next);
            cached.next = page.next;
            await save(id, cached);
            onProgress({ type: 'page', id, rows: cached.rows.length, total: cached.total });
        }
        const after = await request(metadataUrl);
        if (!after?.snapshot_id) throw new Error('Playlist snapshot is unavailable.');
        if (after?.snapshot_id !== cached.snapshot) {
            throw await changed(id);
        }
        cached.complete = true;
        await save(id, cached);
        onProgress({ type: 'complete', id, rows: cached.rows.length, snapshotId: cached.snapshot });
        return cached.rows;
    }

    return async function inspectWithRetry(id, request, onChange = () => {}) {
        for (let attempt = 0; attempt < 2; attempt++) {
            try {
                return await inspect(id, request);
            } catch (error) {
                if (error.code !== 'PLAYLIST_CHANGED') throw error;
                if (attempt === 1) {
                    error.message =
                        'Playlist changed during both reads; coverage remains unresolved. Rebuild preview to retry.';
                    throw error;
                }
                onChange();
            }
        }
    };
}

export async function inspectFreshPlaylist(id, request) {
    let snapshotId;
    const inspect = createPlaylistCheckpoints({
        onProgress(event) {
            if (event.type === 'complete') snapshotId = event.snapshotId;
        },
    });
    const rows = await inspect(id, request);
    return { rows, snapshotId, total: rows.length };
}

export function buildAlbumReplacements(sourceTracks, destinationTracks) {
    if (sourceTracks.length !== destinationTracks.length)
        throw new Error(
            `The albums have different track counts (${sourceTracks.length} vs ${destinationTracks.length}), so they cannot be safely paired.`,
        );
    const position = (track) => `${track.disc_number}:${track.track_number}`;
    const byPosition = new Map(destinationTracks.map((track) => [position(track), track]));
    if (byPosition.size !== destinationTracks.length ||
        new Set(sourceTracks.map(position)).size !== sourceTracks.length)
        throw new Error('The album has duplicate disc and track positions.');
    const replacements = sourceTracks.map((source) => {
        const destination = byPosition.get(position(source));
        if (!destination)
            throw new Error(
                `No destination match for disc ${source.disc_number}, track ${source.track_number}: ${source.name}.`,
            );
        return {
            sourceUri: source.uri,
            destinationUri: destination.uri,
            sourceName: source.name,
            destinationName: destination.name,
            position: `${source.disc_number}.${source.track_number}`,
        };
    });
    const sourceUris = new Set(replacements.map((item) => item.sourceUri));
    const destinationUris = new Set(replacements.map((item) => item.destinationUri));
    if (sourceUris.size !== replacements.length || destinationUris.size !== replacements.length
        || replacements.some((item) => !item.sourceUri || !item.destinationUri))
        throw new Error('The album mapping is ambiguous. No changes were made.');
    const changes = replacements.filter((item) => item.sourceUri !== item.destinationUri);
    if (changes.some((item) => sourceUris.has(item.destinationUri)))
        throw new Error('A changed destination is also a source track. Use separate track previews.');
    if (!changes.length) throw new Error('The albums contain the same track IDs in the same positions.');
    return changes;
}
export function findTargets(playlists, contents, replacements) {
    const sources = new Set(replacements.map((r) => r.sourceUri));
    const destinations = new Set(replacements.map((r) => r.destinationUri));
    return playlists.flatMap((playlist) => {
        const rows = contents.get(playlist.id);
        if (!rows) return [];
        const observed = counts(rows);
        const count = (values) => Object.fromEntries([...values].map((uri) => [uri, observed[uri] || 0]));
        const sourceUris = Object.keys(observed).filter((uri) => sources.has(uri));
        const occurrences = sourceUris.reduce((total, uri) => total + observed[uri], 0);
        if (!occurrences) return [];
        return [
            {
                ...playlist,
                occurrences,
                sourceUris,
                destinationUrisPresent: Object.keys(observed).filter((uri) => destinations.has(uri)),
                sourceCounts: count(sources),
                destinationCounts: count(destinations),
            },
        ];
    });
}
export function findLibraryTarget(replacements, membership) {
    const sourceUris = replacements
            .map((r) => r.sourceUri)
            .filter((uri) => membership[uri] === true),
        destinationUrisPresent = [
            ...new Set(
                replacements.map((r) => r.destinationUri).filter((uri) => membership[uri] === true),
            ),
        ];
    return {
        affected: sourceUris.length > 0,
        occurrences: sourceUris.length,
        sourceUris,
        destinationUrisPresent,
        expectedMembership: Object.fromEntries(
            replacements.flatMap((r) => [
                [r.sourceUri, membership[r.sourceUri] === true],
                [r.destinationUri, membership[r.destinationUri] === true],
            ]),
        ),
    };
}
async function chunks(items, size, action) {
    for (let i = 0; i < items.length; i += size) await action(items.slice(i, i + size));
}
function counts(rows) {
    return rows.reduce((result, row) => {
        const uri = itemUri(row);
        if (uri) result[uri] = (result[uri] || 0) + 1;
        return result;
    }, {});
}
function sameCounts(expected, actual) {
    return Object.entries(expected).every(([uri, count]) => (actual[uri] || 0) === count);
}
export const playlistCapacity = 10_000;

// Pure rehearsal only. These positions must never be sent to the live URI executor.
export function rehearseLocalReplacement(preview, current, positions, destination) {
    const playlistId = preview?.id;
    const valid = (state) =>
        state?.id === playlistId &&
        state.public === false &&
        state.collaborative === false &&
        typeof state.snapshotId === 'string' &&
        Boolean(state.snapshotId.trim()) &&
        Array.isArray(state.uris) &&
        state.uris.length === state.total &&
        Array.from(state.uris).every((uri) => typeof uri === 'string' && uri.length > 0);
    const same = (a, b) => a.length === b.length && a.every((uri, i) => uri === b[i]);
    if (
        !playlistId ||
        !valid(preview) ||
        !valid(current) ||
        current.snapshotId !== preview.snapshotId ||
        !same(current.uris, preview.uris)
    )
        throw new Error('Expected the same complete private playlist and snapshot.');
    const selected = new Set(positions);
    const source = current.uris[positions[0]];
    if (
        !source?.startsWith('spotify:local:') ||
        typeof destination !== 'string' ||
        !/^spotify:track:[a-zA-Z0-9]{22}$/.test(destination) ||
        selected.size !== positions.length ||
        [...selected].some((i) => !Number.isSafeInteger(i) || current.uris[i] !== source) ||
        current.total + selected.size > playlistCapacity
    )
        throw new Error('Invalid local selection, destination or capacity.');
    const additions = Array(selected.size).fill(destination);
    const appended = [...current.uris, ...additions];
    const expected = appended.filter((_, i) => !selected.has(i));
    const version = current.snapshotId;
    return {
        additions,
        verifyAdd(after) {
            if (!valid(after) || after.snapshotId === version || !same(appended, after.uris))
                throw new Error('Could not verify additions and original order.');
            const snapshotId = after.snapshotId;
            return {
                snapshotId,
                positions: [...selected].sort((a, b) => b - a),
                verifyFinal(final) {
                    if (!valid(final) || final.snapshotId === snapshotId || !same(expected, final.uris))
                        throw new Error('Unexpected final playlist.');
                    return true;
                },
            };
        },
    };
}

export async function runSafeMigration(targets, replacements, api, inspectPlaylist, beforeWrites,
    onVerification = () => {}) {
    const local = (uri) => uri?.startsWith('spotify:local:');
    if (
        replacements.some((pair) => local(pair.sourceUri) || local(pair.destinationUri)) ||
        targets.some((target) => target.sourceUris.some(local))
    )
        throw new Error('Local files are offline review only.');
    const bySource = new Map(replacements.map((r) => [r.sourceUri, r.destinationUri]));
    const additions = targets.map((target) =>
        target.sourceUris.flatMap((uri) => Array(target.sourceCounts?.[uri] || 1).fill(bySource.get(uri))),
    );
    const expectedDestinations = targets.map((target, i) => {
        const expected = { ...target.destinationCounts };
        for (const uri of additions[i]) expected[uri] = (expected[uri] || 0) + 1;
        return expected;
    });
    const results = targets.map((t) => ({
        id: t.id,
        name: t.name,
        added: false,
        verified: false,
        removed: false,
        addCount: 0,
        removeCount: t.occurrences || t.sourceUris.length,
        preflightVersion: null,
        replacementVersion: null,
        finalVersion: null,
        error: null,
    }));
    if (!inspectPlaylist)
        return {
            phase: 'verification-unavailable',
            results: results.map((result) => ({
                ...result,
                error: 'Fresh playlist verification is required before migration.',
            })),
        };
    const inspections = [];
    for (let i = 0; i < results.length; i++) {
        try {
            const inspection = await inspectPlaylist(results[i].id),
                actual = counts(inspection.rows);
            results[i].preflightVersion = inspection.snapshotId ?? null;
            if (
                !sameCounts(
                    targets[i].sourceCounts ||
                        Object.fromEntries(targets[i].sourceUris.map((uri) => [uri, 1])),
                    actual,
                ) ||
                !sameCounts(targets[i].destinationCounts || {}, actual)
            )
                throw new Error(
                    'Playlist changed since preview; rebuild the preview before migrating.',
                );
            if (!Number.isSafeInteger(inspection.total) || inspection.total !== inspection.rows.length)
                throw new Error('Playlist capacity could not be verified.');
            if (additions[i].some((uri) => !uri)) throw new Error('A replacement track is missing from the reviewed mapping.');
            if (inspection.total + additions[i].length > playlistCapacity)
                throw new Error(
                    `Playlist has ${inspection.total} items and needs room for ${additions[i].length} temporary addition(s). Limit: ${playlistCapacity}.`,
                );
            inspections[i] = inspection;
        } catch (error) {
            results[i].error = error.message;
        } finally {
            onVerification(results);
        }
    }
    if (results.some((result) => result.error)) return { phase: 'preflight-failed', results };
    if (beforeWrites) await beforeWrites();
    for (let i = 0; i < results.length; i++) {
        const result = results[i],
            needed = additions[i];
        try {
            await chunks(needed, 100, (uris) =>
                api(`/playlists/${result.id}/items`, {
                    method: 'POST',
                    body: JSON.stringify({ uris }),
                }),
            );
            result.addCount = needed.length;
            result.added = true;
        } catch (error) {
            result.error = error.message;
        }
    }
    if (results.some((result) => !result.added)) return { phase: 'add-failed', results };
    for (let i = 0; i < results.length; i++) {
        const result = results[i],
            target = targets[i];
        try {
            const inspection = await inspectPlaylist(result.id);
            const actual = counts(inspection.rows);
            result.replacementVersion = inspection.snapshotId ?? null;
            if (!sameCounts(expectedDestinations[i], actual) || !sameCounts(target.sourceCounts || {}, actual))
                throw new Error(
                    'Fresh verification did not find every replacement; source tracks were kept.',
                );
            inspections[i] = inspection;
            result.verified = true;
        } catch (error) {
            result.error = error.message;
        } finally {
            onVerification(results);
        }
    }
    if (results.some((result) => !result.verified))
        return { phase: 'verification-failed', results };
    for (let i = 0; i < results.length; i++) {
        const result = results[i],
            target = targets[i],
            inspection = inspections[i];
        try {
            const sourceItems = target.sourceUris.map((uri) => ({ uri }));
            await chunks(sourceItems, 100, (items) =>
                api(`/playlists/${result.id}/items`, {
                    method: 'DELETE',
                    body: JSON.stringify({ items, snapshot_id: inspection.snapshotId }),
                }),
            );
            const final = await inspectPlaylist(result.id);
            result.finalVersion = final.snapshotId ?? null;
            const afterDelete = counts(final.rows);
            if (Object.keys(target.sourceCounts || Object.fromEntries(target.sourceUris.map((uri) => [uri, 1])))
                .some((uri) => afterDelete[uri]))
                throw new Error('Spotify did not verify every source removal.');
            if (!sameCounts(expectedDestinations[i], afterDelete))
                throw new Error('Final playlist readback could not verify every destination copy.');
            result.removed = true;
        } catch (error) {
            result.error = error.message;
        } finally {
            onVerification(results);
        }
    }
    return {
        phase: results.every((result) => result.removed) ? 'complete' : 'remove-partial',
        results,
    };
}
export async function prepareLibraryMigration(target, replacements, api, inspectLibrary) {
    if (!target?.affected)
        return {
            phase: 'not-affected',
            sourceUris: [],
            destinationUris: [],
            addedUris: [],
        };
    const current = await inspectLibrary(Object.keys(target.expectedMembership));
    if (Object.entries(target.expectedMembership).some(([uri, saved]) => current[uri] !== saved))
        return {
            phase: 'preflight-failed',
            error: 'Liked Songs changed since preview; rebuild the preview before migrating.',
        };
    const bySource = new Map(replacements.map((r) => [r.sourceUri, r.destinationUri])),
        destinationUris = [
            ...new Set(target.sourceUris.map((uri) => bySource.get(uri)).filter(Boolean)),
        ],
        addedUris = destinationUris.filter((uri) => !current[uri]);
    try {
        await chunks(addedUris, 40, (uris) =>
            api('/me/library', { method: 'PUT', body: JSON.stringify({ uris }) }),
        );
        const verified = await inspectLibrary([...target.sourceUris, ...destinationUris]);
        if (
            target.sourceUris.some((uri) => !verified[uri]) ||
            destinationUris.some((uri) => !verified[uri])
        )
            throw new Error('Liked Songs replacement verification failed; old likes were kept.');
        return {
            phase: 'prepared',
            sourceUris: target.sourceUris,
            destinationUris,
            addedUris,
        };
    } catch (error) {
        return {
            phase: 'prepare-failed',
            sourceUris: target.sourceUris,
            destinationUris,
            addedUris,
            error: error.message,
        };
    }
}
export async function finishLibraryMigration(prepared, api, inspectLibrary) {
    if (prepared.phase === 'not-affected') return { phase: 'not-affected' };
    if (prepared.phase !== 'prepared') return prepared;
    try {
        await chunks(prepared.sourceUris, 40, (uris) =>
            api('/me/library', { method: 'DELETE', body: JSON.stringify({ uris }) }),
        );
        const verified = await inspectLibrary([
            ...prepared.sourceUris,
            ...prepared.destinationUris,
        ]);
        if (
            prepared.sourceUris.some((uri) => verified[uri]) ||
            prepared.destinationUris.some((uri) => !verified[uri])
        )
            throw new Error('Spotify did not verify the final Liked Songs state.');
        return { phase: 'complete' };
    } catch (error) {
        return { phase: 'remove-failed', error: error.message };
    }
}
export async function runSafeSwap(targets, sourceUri, destinationUri, api) {
    return runSafeMigration(
        targets.map((t) => ({
            ...t,
            sourceUris: t.sourceUris || [sourceUri],
            destinationUrisPresent:
                t.destinationUrisPresent || (t.destinationPresent ? [destinationUri] : []),
        })),
        [{ sourceUri, destinationUri }],
        api,
    );
}
