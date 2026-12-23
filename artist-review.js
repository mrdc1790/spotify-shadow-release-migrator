// Historical evidence only. This module has no network, storage or migration dependencies.
const normalize = (value) =>
    String(value ?? '')
        .normalize('NFKC')
        .trim()
        .toLowerCase()
        .replace(/\s+/g, ' ');
const code = (value) => normalize(value).replaceAll('-', '').toUpperCase();
const validId = (value) => typeof value === 'string' && /^[a-zA-Z0-9]{22}$/.test(value);

function recording(track) {
    return {
        id: track.id,
        title: track.name,
        album: track.album?.name,
        albumId: track.album?.id,
        artists: track.artists?.map((artist) => artist.name) ?? [],
        artistIds: track.artists?.map((artist) => artist.id) ?? [],
        isrc: code(track.external_ids?.isrc),
        duration: track.duration_ms,
        explicit: track.explicit,
        playable: track.is_playable,
    };
}

function observed(row) {
    const track = row.raw?.item ?? row.raw?.track;
    return recording({
        ...track,
        id: row.returned_id,
        name: row.title,
        artists: row.artists?.map((name, i) => ({
            name,
            id: row.artist_ids?.[i] ?? track?.artists?.[i]?.id,
        })),
        external_ids: { isrc: row.isrc ?? track?.external_ids?.isrc },
        duration_ms: row.duration_ms ?? track?.duration_ms,
        explicit: row.explicit ?? track?.explicit,
        is_playable: row.is_playable ?? track?.is_playable,
    });
}

function compare(left, right) {
    const conflicts = [],
        unknown = [];
    function check(field, a, b) {
        if (a == null || b == null || a === '' || b === '') unknown.push(field);
        else if (a !== b) conflicts.push(field);
    }
    check('title', normalize(left.title), normalize(right.title));
    const validCode = (value) => (/^[A-Z]{2}[A-Z0-9]{3}[0-9]{7}$/.test(value) ? value : null);
    check('ISRC', validCode(left.isrc), validCode(right.isrc));
    check(
        'artist credits',
        left.artists.map(normalize).join('|'),
        right.artists.map(normalize).join('|'),
    );
    check(
        'artist IDs',
        left.artistIds.every(validId) ? left.artistIds.join('|') : null,
        right.artistIds.every(validId) ? right.artistIds.join('|') : null,
    );
    check(
        'explicit',
        typeof left.explicit === 'boolean' ? left.explicit : null,
        typeof right.explicit === 'boolean' ? right.explicit : null,
    );
    if (![left.duration, right.duration].every((n) => Number.isInteger(n) && n > 0))
        unknown.push('duration');
    else if (Math.abs(left.duration - right.duration) > 3000) conflicts.push('duration');
    check('playability', right.playable, true);
    return { track: right, conflicts, unknown };
}

// A shortened title is a discovery hint only. Compare full credits and versions below.
function baseTitle(title) {
    return normalize(title)
        .split(/\s*[(\[]|\s+(?:feat|ft)\./)[0]
        .trim();
}

export function reviewArtist(snapshot, tracks, artist, localAlbum = '') {
    const album = normalize(localAlbum);
    const name = normalize(artist);
    const locals = [];
    if (
        (!album && !name) ||
        !Array.isArray(snapshot?.occurrences) ||
        !Array.isArray(snapshot.playlists) ||
        !Array.isArray(tracks)
    )
        throw new Error('Choose an audit snapshot, an artist and an optional track array.');
    const sources = new Map([['liked', snapshot.liked_exported === true]]);
    for (const playlist of snapshot.playlists) {
        const id = playlist.metadata?.id;
        if (!id || sources.has(id)) throw new Error('Invalid playlist manifest.');
        sources.set(id, playlist.exported === true);
    }
    const matches = (track) =>
        album
            ? normalize(track.album) === album
            : track.artists.some((credit) => normalize(credit) === name);
    const catalog = new Map();
    const compareWithinAudit = tracks.length === 0;
    for (const raw of tracks) {
        if (!validId(raw?.id) || !raw.name || !raw.artists?.length || raw.is_local)
            throw new Error('Expected Spotify tracks with IDs, names and artist credits.');
        const track = recording(raw);
        if (!matches(track)) continue;
        if (
            catalog.has(track.id) &&
            JSON.stringify(catalog.get(track.id)) !== JSON.stringify(track)
        )
            throw new Error('Conflicting destination records for one ID.');
        catalog.set(track.id, track);
    }

    const groups = new Map(),
        positions = new Map();
    let unidentified = 0,
        excludedLocal = 0;
    for (const row of snapshot.occurrences) {
        if (!sources.has(row.source) || !Number.isSafeInteger(row.position) || row.position < 0)
            throw new Error('Invalid audit source or position.');
        if (!positions.has(row.source)) positions.set(row.source, new Set());
        const seen = positions.get(row.source);
        if (seen.has(row.position)) throw new Error('Duplicate audit position.');
        seen.add(row.position);
        if (row.missing || !row.artists?.length) {
            unidentified++;
            continue;
        }
        if (album) {
            const raw = row.raw?.item ?? row.raw?.track;
            if (normalize(raw?.album?.name) !== album) continue;
            const track = observed(row);
            if (row.is_local && row.source !== 'liked') {
                locals.push({ row, track });
            } else if (!row.is_local && compareWithinAudit && validId(track.id)) {
                catalog.set(JSON.stringify(track), track);
            }
            continue;
        }
        if (!row.artists.some((credit) => normalize(credit) === name)) continue;
        if (row.is_local) {
            excludedLocal++;
            continue;
        }
        const returned = observed(row);
        // A returned recording is evidence for comparison only, never proof of current membership.
        if (compareWithinAudit && validId(returned.id)) {
            catalog.set(JSON.stringify(returned), returned);
        }
        const originalId =
            row.original_id ?? row.raw?.item?.linked_from?.id ?? row.raw?.track?.linked_from?.id;
        const id = originalId ?? returned.id;
        if (!validId(id)) {
            unidentified++;
            continue;
        }
        if (!groups.has(id)) groups.set(id, { id, observations: new Map(), placements: [] });
        const group = groups.get(id);
        group.observations.set(JSON.stringify(returned), returned);
        group.placements.push({
            source: row.source,
            position: row.position,
            returnedId: returned.id,
            originalId: originalId ?? null,
        });
    }

    const totals = new Map(
        snapshot.playlists.map(({ metadata }) => [
            metadata.id,
            (metadata.items ?? metadata.tracks)?.total,
        ]),
    );
    const incomplete = [];
    for (const [source, exported] of sources) {
        const seen = positions.get(source) ?? new Set();
        const checkpoint = snapshot.checkpoint?.sources?.[source];
        if (
            !exported ||
            (totals.get(source) != null && totals.get(source) !== seen.size) ||
            (snapshot.checkpoint && !checkpoint) ||
            (checkpoint &&
                (checkpoint.status !== 'complete' || checkpoint.provider_total !== seen.size)) ||
            [...seen].some((position) => position >= seen.size)
        )
            incomplete.push(source);
    }
    // Index the candidate pool once for large artist inventories.
    const index = new Map();
    function keys(item) {
        const title = normalize(item.title);
        return [
            item.id && 'id:' + item.id,
            title && 'title:' + title,
            item.isrc && 'isrc:' + item.isrc,
        ].filter(Boolean);
    }
    for (const track of catalog.values()) {
        for (const key of keys(track)) {
            if (!index.has(key)) index.set(key, []);
            index.get(key).push(track);
        }
    }
    const rows = [];
    const playlists = new Map(snapshot.playlists.map((p) => [p.metadata.id, p]));
    for (const { row, track } of locals) {
        const title = baseTitle(track.title);
        const candidates = [...catalog.values()]
            .filter((other) => title && baseTitle(other.title) === title)
            .map((other) => compare(track, other));
        const playlist = playlists.get(row.source);
        const placement = {
            source: row.source,
            name: playlist.metadata.name,
            position: row.position,
            snapshotId: playlist.metadata.snapshot_id ?? null,
        };
        let status = 'No candidate';
        if (incomplete.includes(row.source) || !placement.snapshotId)
            status = 'Incomplete playlist evidence';
        else if (candidates.length > 1) status = 'Multiple observations';
        else if (candidates.length === 1)
            status = candidates[0].conflicts.length ? 'Conflicting evidence' : 'Review candidate';
        rows.push({
            id: row.source + '#' + (row.position + 1),
            evidence: [track],
            placements: [placement],
            candidates,
            status,
        });
    }
    for (const { id, observations, placements } of groups.values()) {
        const evidence = [...observations.values()];
        const candidates = [];
        for (const item of evidence) {
            const related = new Set(keys(item).flatMap((key) => index.get(key) ?? []));
            for (const track of related) {
                if (track.id !== id)
                    candidates.push({ comparedWith: item.id, ...compare(item, track) });
            }
        }
        let status = 'No candidate';
        if (evidence.some((item) => item.id !== id)) status = 'Relinked or unresolved ID';
        else if (evidence.length > 1) status = 'Inconsistent observations';
        else if (!compareWithinAudit && catalog.has(id)) status = 'Same ID observed';
        else if (candidates.length > 1) status = 'Multiple candidates';
        else if (candidates.length) {
            const { conflicts, unknown } = candidates[0];
            status = conflicts.length
                ? 'Conflicting evidence'
                : unknown.length
                  ? 'Missing evidence'
                  : 'Recording candidate';
        }
        rows.push({ id, evidence, placements, candidates, status });
    }
    return {
        artist: album ? localAlbum : artist,
        localReview: Boolean(album),
        captured: snapshot.created_at,
        auditStatus: snapshot.status ?? 'unknown',
        selectedOnly: Boolean(snapshot.selected_playlists),
        incomplete,
        unidentified,
        excludedLocal,
        comparison: compareWithinAudit ? 'Within saved audit' : 'Supplied tracklist',
        discoveryIncomplete: Boolean(
            snapshot.checkpoint && snapshot.checkpoint.discovery_complete !== true,
        ),
        catalogSize: catalog.size,
        rows,
    };
}

// Fictional recordings, identifiers and placements. No Spotify data required.
export function jonConnorDemo() {
    const artist = 'Jon Connor';
    const make = (n, name) => ({
        id: String(n).padStart(22, '0'),
        name,
        artists: [{ name: artist, id: 'A'.repeat(22) }],
        duration_ms: 180000,
        explicit: true,
        is_playable: true,
        external_ids: { isrc: 'XXABC260000' + n },
    });
    const old = ['Demo One', 'Demo Two', 'Demo Three', 'Demo Four', 'Demo Five'].map((title, i) =>
        make(i + 1, title),
    );
    const tracks = old.slice(0, 4).map((track, i) => ({ ...track, id: make(i + 10).id }));
    tracks[2].explicit = false;
    tracks.push({ ...tracks[3], id: make(20).id });
    const occurrences = [];
    function add(track, source, position, original_id = null) {
        occurrences.push({
            source,
            position,
            original_id,
            returned_id: track.id,
            title: track.name,
            artists: [artist],
            artist_ids: [track.artists[0].id],
            raw: { item: track },
        });
    }
    old.forEach((track, i) =>
        add(i === 1 ? tracks[1] : track, 'liked', i, i === 1 ? track.id : null),
    );
    add(old[0], 'demo', 0);
    add(tracks[0], 'demo', 1);
    add(old[0], 'demo', 2);
    return {
        artist,
        tracks,
        snapshot: {
            status: 'synthetic',
            liked_exported: true,
            occurrences,
            playlists: [{ metadata: { id: 'demo' }, exported: true }],
        },
    };
}
