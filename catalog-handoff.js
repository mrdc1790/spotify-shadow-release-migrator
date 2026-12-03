const id = /^[A-Za-z0-9]{22}$/;
const itemUri = /^spotify:(?:track|episode):[A-Za-z0-9]{22}$/;
const coverage = ['complete', 'unresolved', 'failed', 'capturing', 'pending', 'not_requested'];
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const count = (value) => Number.isSafeInteger(value) && value >= 0;
const text = (value) => typeof value === 'string' && Boolean(value.trim());
const date = (value) => typeof value === 'string'
    && /^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(value)
    && Number.isFinite(Date.parse(value));
const optional = (value, check) => value === null || check(value);
const failure = (value) => value === null || (isObject(value)
    && optional(value.http_status, (status) => count(status) && status >= 100 && status <= 599));
const spotifyId = (value) => typeof value === 'string' && id.test(value);

function trackMatch(row) {
    if (row.missing || row.local) return null;
    if (row.original_id) return row.original_id;
    if (conflictingReturnedIdentity(row)) return null;
    if (row.returned_uri)
        return row.returned_uri.startsWith('spotify:track:') ? row.returned_uri.slice(14) : null;
    return row.returned_id;
}

function conflictingReturnedIdentity(row) {
    return row.returned_uri && row.returned_id && !row.returned_uri.endsWith(':' + row.returned_id);
}

function validOccurrence(row, position) {
    if (!isObject(row) || row.position !== position || typeof row.local !== 'boolean'
        || typeof row.missing !== 'boolean' || !optional(row.returned_uri, text)
        || !optional(row.original_id, spotifyId) || !optional(row.returned_id, spotifyId))
        return false;
    if (row.missing && (row.returned_uri || row.original_id || row.returned_id)) return false;
    if (row.local) {
        if (row.original_id || row.returned_id) return false;
        if (row.returned_uri && !row.returned_uri.startsWith('spotify:local:')) return false;
        return row.identity_basis === (row.returned_uri ? 'local_metadata_reference' : 'unidentified');
    }
    if (row.returned_uri && !itemUri.test(row.returned_uri)) return false;
    const basis = row.original_id ? 'original_id_evidence'
        : row.returned_uri ? 'returned_uri_only'
        : row.returned_id ? 'returned_id_only' : 'unidentified';
    return row.identity_basis === basis;
}

export function reviewCatalogHandoff(document, account, legacyAccount) {
    if (!isObject(document) || document.format !== 'spotify-migrator-discovery-1'
        || document.producer !== 'personal-music-library')
        throw new Error('Unsupported catalog handoff format.');
    if (!account) throw new Error('Verify your Spotify account before opening a catalog handoff.');
    const { snapshot, discovery, pair, sources } = document;
    if (!isObject(snapshot) || !text(snapshot.account)
        || !Number.isSafeInteger(snapshot.id) || snapshot.id < 1
        || typeof snapshot.checksum !== 'string' || !/^[a-f0-9]{64}$/.test(snapshot.checksum)
        || !date(document.exported_at) || !optional(snapshot.captured_at, date)
        || !optional(snapshot.checkpoint_at, date) || !optional(snapshot.api_mode, text)
        || !optional(snapshot.market, text))
        throw new Error('Invalid catalog capture metadata.');
    if (snapshot.account !== account && snapshot.account !== legacyAccount)
        throw new Error('This catalog handoff belongs to a different Spotify account.');
    if (!isObject(pair) || !spotifyId(pair.source_id) || !spotifyId(pair.destination_id)
        || pair.source_id === pair.destination_id)
        throw new Error('The handoff requires two different exact Spotify track IDs.');
    if (!isObject(discovery) || !['complete', 'incomplete', 'unknown', 'selected'].includes(discovery.coverage)
        || !count(discovery.observed_playlists) || !optional(discovery.provider_total, count)
        || !failure(discovery.failure) || !Array.isArray(sources)
        || sources.length !== discovery.observed_playlists + 1
        || (discovery.coverage === 'complete' && discovery.provider_total !== discovery.observed_playlists))
        throw new Error('Invalid playlist discovery coverage.');

    const ids = new Set();
    const observations = sources.map((source) => {
        if (!isObject(source) || (source.id !== 'liked' && !spotifyId(source.id))
            || ids.has(source.id) || !text(source.name) || !coverage.includes(source.coverage)
            || !optional(source.version, text) || (source.id === 'liked' && source.version !== null)
            || !optional(source.provider_total, count) || !failure(source.failure)
            || !optional(source.completed_at, date) || !optional(source.validated_at, date)
            || !count(source.observed_count) || !Array.isArray(source.occurrences)
            || source.observed_count !== source.occurrences.length
            || (source.coverage === 'complete' && (source.failure !== null
                || ![null, source.observed_count].includes(source.provider_total))))
            throw new Error('Invalid or conflicting source coverage in catalog handoff.');
        ids.add(source.id);
        const sourcePositions = [];
        const destinationPositions = [];
        let unidentified = 0;
        let conflicting = 0;
        source.occurrences.forEach((row, position) => {
            if (!validOccurrence(row, position))
                throw new Error('Invalid position or occurrence identity in catalog handoff.');
            const track = trackMatch(row);
            if (track === pair.source_id) sourcePositions.push(position + 1);
            if (track === pair.destination_id) destinationPositions.push(position + 1);
            if (row.identity_basis === 'unidentified') unidentified++;
            if (conflictingReturnedIdentity(row)) conflicting++;
        });
        return { id: source.id, name: source.name, coverage: source.coverage,
            observedCount: source.observed_count, sourcePositions, destinationPositions, unidentified, conflicting,
            completedAt: source.completed_at, failureStatus: source.failure?.http_status ?? null };
    });
    if (!ids.has('liked')) throw new Error('The handoff is missing Liked Songs coverage.');
    return { snapshot: snapshot.id, capturedAt: snapshot.captured_at, discovery: discovery.coverage,
        sourceId: pair.source_id, destinationId: pair.destination_id, observations };
}
