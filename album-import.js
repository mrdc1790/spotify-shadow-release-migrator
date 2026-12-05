import { collectPages, inspectFreshPlaylist, playlistCapacity } from './spotify.js';

export const importPlaylistName = '2026 — Unexplored Albums';
const spotifyId = /^[A-Za-z0-9]{22}$/;
const trackUri = /^spotify:track:[A-Za-z0-9]{22}$/;

export function parseAlbumList(input) {
    const entries = [];
    const annotation = /\s*(?:[([]\s*(?:follow(?:ing|ed)?(?:\s+(?:this\s+)?artist)?|artist\s+follow(?:ing|ed)?)\s*[)\]]|\s+(?:follow(?:ing|ed)?\s+artist|artist\s+follow(?:ing|ed)?))\s*$/iu;
    for (const line of input.split(/\r\n?|\n/u)) {
        const clean = line.replace(/\t/gu, ' ')
            .replace(/[\uFFFD\p{Cs}\p{Cf}\p{Cc}]/gu, '')
            .replace(/^\s*(?:[-*•]\s+|\d+[.)]\s+)?/u, '')
            .replace(/\s*[·•]\s*you follow\s+.+$/iu, '');
        if (/^\s*#|^\s*(?:zero liked tracks|follow(?:ing|ed)?\s+artist|artist\s+follow(?:ing|ed)?)\b/iu.test(clean))
            continue;
        const match = clean.match(/^(.+?)\s*[—–]\s*(.+)$|^(.+?)\s+-\s+(.+)$/u);
        if (!match) continue;
        const artist = (match[1] ?? match[3]).replace(annotation, '').trim();
        const album = (match[2] ?? match[4]).replace(annotation, '').trim();
        if (artist && album) entries.push({ artist, album });
    }
    return entries;
}

function nameKey(name) {
    return name.normalize('NFKC').toLowerCase()
        .replace(/[‘’]/gu, "'").replace(/[“”]/gu, '"').replace(/[–—]/gu, '-')
        .replace(/\s+/gu, ' ').trim();
}

export function parseImportPlaylist(input) {
    const value = input.trim();
    if (!value) return null;
    if (spotifyId.test(value)) return value;
    const match = value.match(/^(?:spotify:playlist:|https:\/\/open\.spotify\.com\/playlist\/)([A-Za-z0-9]{22})(?:\?[^\s#]*)?$/u);
    if (!match) throw new Error('Enter a Spotify playlist link, URI, or ID.');
    return match[1];
}

async function findReleases(entry, request) {
    const filterValue = (value) => value.replace(/["“”]/gu, ' ');
    const displayCredit = (value) => nameKey(value).replace(/\s*(?:,|&)\s*/gu, ' & ');
    const requestedArtist = nameKey(entry.artist);
    const search = async (artist) => {
        const query = new URLSearchParams({
            q: `artist:"${filterValue(artist)}" album:"${filterValue(entry.album)}"`,
            type: 'album',
            limit: '10',
        });
        const albums = await collectPages(`/search?${query}`, async (url) => (await request(url)).albums);
        return albums.filter((album) => {
            if (!spotifyId.test(album?.id ?? '') || !['album', 'single'].includes(album.album_type) ||
                typeof album.name !== 'string' || nameKey(album.name) !== nameKey(entry.album)) {
                return false;
            }
            const credits = (album.artists ?? []).map((artist) => artist.name)
                .filter((name) => typeof name === 'string');
            return credits.some((name) => nameKey(name) === requestedArtist) ||
                displayCredit(credits.join(' & ')) === displayCredit(entry.artist);
        });
    };
    let matches = await search(entry.artist);
    const firstCredit = entry.artist.split(/\s+(?:&|and)\s+|,\s+/iu)[0];
    if (!matches.length && firstCredit !== entry.artist) matches = await search(firstCredit);
    return [...new Map(matches.map((album) => [album.id, album])).values()];
}

function identities(track) {
    return [track?.uri, track?.linked_from?.uri].filter((uri) => trackUri.test(uri ?? ''));
}

function missingTracks(tracks, rows) {
    const seen = new Set(rows.flatMap((row) => identities(row?.item ?? row?.track)));
    return tracks.filter((track) => {
        const keys = identities(track);
        const duplicate = keys.some((uri) => seen.has(uri));
        keys.forEach((uri) => seen.add(uri));
        return !duplicate;
    });
}

export async function previewAlbumImport(input, target, request) {
    const entries = parseAlbumList(input);
    if (!entries.length) throw new Error('Enter at least one Artist — Album line.');
    const releases = [];
    const tracks = [];
    let unavailable = 0;
    for (const entry of entries) {
        const matches = await findReleases(entry, request);
        const release = { ...entry, matches, tracks: [] };
        releases.push(release);
        if (matches.length !== 1) continue;
        const album = matches[0];
        const items = await collectPages(`/albums/${album.id}/tracks?limit=50`, request);
        release.tracks = items.sort((a, b) =>
            (a?.disc_number ?? Infinity) - (b?.disc_number ?? Infinity) ||
            (a?.track_number ?? Infinity) - (b?.track_number ?? Infinity));
        for (const track of release.tracks) {
            if (trackUri.test(track?.uri ?? '') && track.is_playable !== false &&
                !track.restrictions?.reason && !track.is_local) tracks.push(track);
            else unavailable++;
        }
    }
    const unique = missingTracks(tracks, []);
    const existing = target ? await inspectFreshPlaylist(target, request) : null;
    const additions = missingTracks(tracks, existing?.rows ?? []);
    if ((existing?.total ?? 0) + additions.length > playlistCapacity)
        throw new Error(`This import would exceed Spotify's ${playlistCapacity}-item playlist limit.`);
    return { target, snapshotId: existing?.snapshotId, releases, additions,
        total: tracks.length + unavailable, unique: unique.length, unavailable };
}

export async function applyAlbumImport(preview, request, onTarget) {
    if (!preview.additions.length) return 0;
    let id = preview.target;
    if (id) {
        const current = await inspectFreshPlaylist(id, request);
        if (current.snapshotId !== preview.snapshotId)
            throw new Error('The destination changed. Build a fresh preview before importing.');
    } else {
        const playlist = await request('/me/playlists', {
            method: 'POST',
            body: JSON.stringify({ name: importPlaylistName, public: false }),
        });
        if (!spotifyId.test(playlist?.id ?? ''))
            throw new Error('Spotify did not return a playlist ID. Check your playlists before retrying.');
        id = playlist.id;
        onTarget(id);
    }

    for (let offset = 0; offset < preview.additions.length; offset += 100) {
        await request(`/playlists/${id}/items`, {
            method: 'POST',
            body: JSON.stringify({ uris: preview.additions.slice(offset, offset + 100).map((track) => track.uri) }),
        });
    }

    const { rows } = await inspectFreshPlaylist(id, request);
    const appended = rows.slice(-preview.additions.length);
    if (appended.length !== preview.additions.length || preview.additions.some((track, index) => {
        const actual = identities(appended[index]?.item ?? appended[index]?.track);
        return !identities(track).some((uri) => actual.includes(uri));
    })) throw new Error('Spotify could not verify the appended tracks in order. Build a fresh preview.');
    return preview.additions.length;
}
