import { jonConnorDemo, reviewArtist } from './artist-review.js';

const get = (id) => document.getElementById(id);
let report,
    revision = 0;

function reset() {
    revision++;
    report = undefined;
    get('report').hidden = true;
    get('results').replaceChildren();
    get('notice').textContent = '';
}

function describe(track) {
    return [
        track.title,
        track.artists.join(', '),
        track.album,
        track.albumId,
        track.id,
        track.isrc,
        track.duration && track.duration + ' ms',
        track.explicit === true ? 'explicit' : track.explicit === false ? 'non-explicit' : null,
    ]
        .filter(Boolean)
        .join(' · ');
}

function add(parent, tag, text) {
    const node = document.createElement(tag);
    node.textContent = text;
    parent.append(node);
}

function counts(row) {
    const liked = row.placements.filter((item) => item.source === 'liked').length;
    return (
        (liked ? 'Liked Songs + ' : '') + (row.placements.length - liked) + ' playlist placements'
    );
}

function render() {
    const results = get('results');
    results.replaceChildren();
    const byId = new Map(report.rows.map((row) => [row.id, row]));
    for (const row of report.rows) {
        if (get('filter').value && get('filter').value !== row.status) continue;
        const details = document.createElement('details');
        add(details, 'summary', [row.evidence[0].title, row.status, counts(row)].join(' — '));
        if (report.localReview) {
            add(details, 'p', describe(row.evidence[0]));
        } else {
            add(details, 'p', 'Observed source group · ' + row.id);
            for (const item of row.evidence) add(details, 'p', 'Returned · ' + describe(item));
        }
        for (const candidate of row.candidates) {
            if (row.evidence.length > 1)
                add(details, 'p', 'Compared with returned ID · ' + candidate.comparedWith);
            const existing = byId.get(candidate.track.id);
            add(details, 'h3', 'Compare · ' + describe(candidate.track));
            if (existing) add(details, 'p', 'Also observed separately · ' + counts(existing));
            if (candidate.conflicts.length)
                add(details, 'p', 'Conflicts · ' + candidate.conflicts.join(', '));
            if (candidate.unknown.length)
                add(details, 'p', 'Unknown · ' + candidate.unknown.join(', '));
        }
        const list = document.createElement('ul');
        for (const item of row.placements) {
            add(
                list,
                'li',
                (item.source === 'liked' ? 'Liked Songs' : item.name || item.source) +
                    ' #' +
                    (item.position + 1) +
                    (report.localReview
                        ? ' (historical)'
                        : ' · returned ' + (item.returnedId ?? 'unknown')),
            );
        }
        details.append(list);
        results.append(details);
    }
}

function show(data, demo) {
    report = reviewArtist(data.snapshot, data.tracks, data.artist, data.localAlbum);
    const { rows, incomplete, unidentified, excludedLocal, catalogSize } = report;
    get('heading').textContent = (demo ? 'Fictional demo · ' : '') + report.artist;
    get('coverage').textContent = [
        report.captured,
        report.auditStatus,
        report.comparison,
        report.discoveryIncomplete && 'Playlist discovery incomplete',
        report.selectedOnly && 'Selected playlists only',
        incomplete.length + ' incomplete sources',
        incomplete.includes('liked') && 'Liked Songs incomplete',
        unidentified + ' unidentified audit rows',
        excludedLocal + ' local tracks excluded',
    ]
        .filter(Boolean)
        .join(' · ');
    const placements = rows.flatMap((row) => row.placements);
    const liked = placements.filter((item) => item.source === 'liked').length;
    get('totals').textContent =
        rows.length +
        (report.localReview ? ' local rows · ' : ' ID groups · ') +
        liked +
        ' Liked Songs observations · ' +
        (placements.length - liked) +
        ' playlist placements · ' +
        catalogSize +
        ' comparison tracks';
    const filter = get('filter');
    filter.replaceChildren(new Option('All findings', ''));
    for (const status of new Set(rows.map((row) => row.status))) {
        filter.add(
            new Option(
                status + ' (' + rows.filter((row) => row.status === status).length + ')',
                status,
            ),
        );
    }
    render();
    get('report').hidden = false;
    get('report').scrollIntoView();
}

for (const id of ['artist', 'audit', 'catalog', 'localAlbum']) get(id).oninput = reset;
get('filter').onchange = render;
get('demo').onclick = () => {
    reset();
    show(jonConnorDemo(), true);
};
get('review').onclick = async () => {
    reset();
    const current = revision;
    const audit = get('audit').files[0],
        catalog = get('catalog').files[0];
    if (!audit) {
        get('notice').textContent = 'Choose a snapshot first.';
        return;
    }
    get('notice').textContent = 'Reading local files…';
    try {
        const snapshot = JSON.parse(await audit.text());
        const tracks = catalog ? JSON.parse(await catalog.text()) : [];
        if (revision !== current) return;
        get('notice').textContent = '';
        show(
            {
                snapshot,
                tracks,
                artist: get('artist').value.trim(),
                localAlbum: get('localAlbum').value.trim(),
            },
            false,
        );
    } catch {
        if (revision === current)
            get('notice').textContent =
                'Could not review these files. Check the artist, audit positions, and track array format.';
    }
};
get('download').onclick = () => {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(
        new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' }),
    );
    link.download = 'private-artist-review.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
};
