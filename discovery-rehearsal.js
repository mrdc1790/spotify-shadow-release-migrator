/** Offline experiment only. No UI, storage, OAuth, or account write adapter. */
import { reviewCatalogHandoff } from './catalog-handoff.js';
import { inspectFreshPlaylist, trackUri } from './spotify.js';

// A historical ID-only observation cannot substitute for an ordered URI read.
// Treat relinks, non-track items, missing rows and uncertain totals conservatively.
function hasOrderedTracks(source) {
    return source?.coverage === 'complete' && source.version
        && source.completed_at && source.provider_total === source.observed_count
        && source.occurrences.every(row =>
            row.identity_basis === 'returned_uri_only' && row.returned_uri.startsWith('spotify:track:')
            && (!row.returned_id || row.returned_uri === trackUri(row.returned_id)));
}

export async function rehearseDiscovery(document, current) {
    const { account, sourceId, destinationId, playlists, versionOf, readPage, membership } = current;
    const history = reviewCatalogHandoff(document, account);
    if (history.sourceId !== sourceId || history.destinationId !== destinationId)
        throw new Error('Select the same exact pair before comparing coverage.');
    if (current.manifestComplete !== true || !Array.isArray(playlists) || new Set(playlists).size !== playlists.length ||
        playlists.some(id => typeof id !== 'string' || !/^[A-Za-z0-9]{22}$/.test(id)))
        throw new Error('Expected a distinct current playlist manifest.');

    const sameContext = current.market && current.market === document.snapshot.market &&
        current.apiMode && current.apiMode === document.snapshot.api_mode;
    const sources = new Map(document.sources.map(source => [source.id, source]));
    const comparisons = [];
    for (const id of playlists) {
        const saved = sources.get(id);
        if (sameContext && hasOrderedTracks(saved)) {
            const version = await versionOf(id);
            if (typeof version !== 'string' || !version.trim()) throw new Error('Unknown version.');
            if (version === saved.version) {
                comparisons.push({ id, reused: true, rows: saved.occurrences.map(row => row.returned_uri) });
                continue;
            }
        }
        const fresh = await inspectFreshPlaylist(id, readPage);
        comparisons.push({ id, reused: false, rows: fresh.rows.map(row => row.item.uri) });
    }
    const liked = await membership([sourceId, destinationId]);
    if (!Array.isArray(liked) || liked.length !== 2 || !liked.every(value => typeof value === 'boolean'))
        throw new Error('Unknown Liked Songs membership.');
    return { comparisons, liked };
}
