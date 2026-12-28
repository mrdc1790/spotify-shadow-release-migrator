import { rehearseDiscovery } from './discovery-rehearsal.js';
import { jonConnorDemo, reviewArtist } from './artist-review.js';
import { spawn } from 'child_process';
import { once } from 'events';
import http from 'http';
import { createInterface } from 'readline';
import { fileURLToPath } from 'url';
import { createSpotifyReadRelay, spotifyReadTarget } from './spotify-relay.js';
import { readFileSync } from 'fs';
import { runInNewContext } from 'vm';
import * as spotify from './spotify.js';
import { createPreviewStore } from './preview-store.js';
import { webcrypto } from 'node:crypto';
import { reviewCatalogHandoff } from './catalog-handoff.js';
import { clearRepairs, readRepairs, saveRepair } from './repair-journal.js';
import { rejects, throws } from 'assert/strict';
import {
    buildAuthorizationUrl,
    buildAlbumReplacements,
    findLibraryTarget,
    finishLibraryMigration,
    parseSpotifyInput,
    prepareLibraryMigration,
    retryAfterMilliseconds,
    runSafeMigration,
} from './spotify.js';
import { applyAlbumImport, parseAlbumList, parseImportPlaylist, previewAlbumImport } from './album-import.js';
const tests = [],
    test = (n, f) => tests.push([n, f]),
    equal = (a, b) => {
        if (JSON.stringify(a) !== JSON.stringify(b))
            throw new Error(`Expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
    };
test('the local static server serves GET and HEAD and rejects POST', async () => {
    const child = spawn(process.execPath, [fileURLToPath(new URL('./server.js', import.meta.url))], {
        env: { ...process.env, PORT: '0' },
        stdio: ['ignore', 'pipe', 'ignore'],
    });
    const exited = once(child, 'exit');
    const output = createInterface({ input: child.stdout });
    const signal = AbortSignal.timeout(10_000);
    try {
        const [line] = await Promise.race([
            once(output, 'line', { signal }),
            exited.then(() => {
                throw new Error('Local server exited before listening.');
            }),
        ]);
        const url = line.match(/http:\/\/127\.0\.0\.1:\d+$/)[0];
        const get = await fetch(url, { signal });
        equal(get.status, 200);
        const body = await get.arrayBuffer();
        const head = await fetch(url, { method: 'HEAD', signal });
        equal(head.status, 200);
        equal(Number(head.headers.get('content-length')), body.byteLength);
        equal(await head.text(), '');
        const post = await fetch(url, { method: 'POST', signal });
        equal(post.status, 405);
        equal(post.headers.get('allow'), 'GET, HEAD');
    } finally {
        output.close();
        child.kill();
        await exited;
    }
});

test('parses track and album inputs', () => {
    equal(parseSpotifyInput('spotify:album:4aawyAB9vmqN3uQ7FjRGTy'), {
        type: 'album',
        id: '4aawyAB9vmqN3uQ7FjRGTy',
    });
    equal(parseSpotifyInput('https://open.spotify.com/track/6rqhFgbbKwnb9MLmUQDhG6?si=x'), {
        type: 'track',
        id: '6rqhFgbbKwnb9MLmUQDhG6',
    });
});

test('opaque share links explain how to find an ID before account lookup', async () => {
    const id = 'a'.repeat(22);
    equal(parseSpotifyInput(id), { type: null, id });
    for (const field of ['#source', '#destination']) {
        const app = appFixture();
        app.element(field).value = ' https://open.spotify.com/s/privateCode?si=privateTag ';
        await app.scan();
        equal(app.calls, []);
        const message = app.element('#status').textContent;
        equal(message.includes('web player address bar'), true);
        equal(/privateCode|privateTag/.test(message), false);
    }
    throws(() => parseSpotifyInput('https://example.org/s/code'), /Enter a Spotify/);
});

test('honors Spotify Retry-After without truncating a long cooldown', () => {
    equal(retryAfterMilliseconds('24000'), 24000000);
    equal(retryAfterMilliseconds(null), 30000);
    equal(retryAfterMilliseconds('0'), 30000);
    equal(retryAfterMilliseconds('bad'), 30000);
});

test('builds a PKCE authorization URL with every requested scope', () => {
    const scopes = 'playlist-read-private user-library-read user-library-modify';
    const url = buildAuthorizationUrl({
        clientId: '0123456789abcdef0123456789abcdef',
        redirectUri: 'http://127.0.0.1:5173/',
        scopes,
        challenge: 'challenge-value',
        state: 'state-value',
    });

    equal(url.origin, 'https://accounts.spotify.com');
    equal(url.pathname, '/authorize');
    equal(url.searchParams.get('scope'), scopes);
    equal(url.searchParams.get('code_challenge_method'), 'S256');
    equal(url.searchParams.get('state'), 'state-value');
});
test('pairs albums by disc and track number', () => {
    const r = buildAlbumReplacements(
        [{ disc_number: 1, track_number: 1, name: 'Old', uri: 'old' }],
        [{ disc_number: 1, track_number: 1, name: 'New', uri: 'new' }],
    );
    equal(r[0].destinationUri, 'new');
});
test('rejects albums with different track counts', () => {
    let threw = false;
    try {
        buildAlbumReplacements([{ disc_number: 1, track_number: 1 }], []);
    } catch {
        threw = true;
    }
    equal(threw, true);
});
test('album mapping skips unchanged tracks and rejects conflicting source identities', () => {
    const album = (...uris) => uris.map((uri, i) => ({
        disc_number: 1, track_number: i + 1, uri, name: uri,
    }));
    const changed = buildAlbumReplacements(album('shared', 'old'), album('shared', 'new'));
    equal(changed.map(({ sourceUri, destinationUri }) => [sourceUri, destinationUri]), [['old', 'new']]);
    throws(() => buildAlbumReplacements(album('a', 'a'), album('b', 'c')), /ambiguous/);
    throws(() => buildAlbumReplacements(album('a', 'b'), album('b', 'c')), /also a source/);
    throws(() => buildAlbumReplacements(album('a'), album('a')), /same track IDs/);
});
test('never removes anything when an add fails', async () => {
    const calls = [],
        api = async (p, o) => {
            calls.push(o.method);
            if (o.method === 'POST' && p.includes('two')) throw new Error('denied');
        };
    const targets = [
        {
            id: 'one',
            name: 'One',
            occurrences: 1,
            sourceUris: ['a'],
            sourceCounts: { a: 1 },
            destinationCounts: {},
        },
        {
            id: 'two',
            name: 'Two',
            occurrences: 1,
            sourceUris: ['a'],
            sourceCounts: { a: 1 },
            destinationCounts: {},
        },
    ];
    const inspect = async (id) => ({
        rows: [{ item: { uri: 'a' } }],
        snapshotId: `snap-${id}`,
        total: 1,
    });
    const out = await runSafeMigration(
        targets,
        [{ sourceUri: 'a', destinationUri: 'b' }],
        api,
        inspect,
    );
    equal(out.phase, 'add-failed');
    equal(calls.includes('DELETE'), false);
});
test('preserves duplicate source occurrences and verifies before removal', async () => {
    const calls = [],
        rows = [
            { item: { uri: 'a' } },
            { item: { uri: 'a' } },
            { item: { uri: 'b' } },
            { item: { uri: 'c' } },
        ],
        api = async (_p, o) => {
            calls.push(o.method);
            if (o.method === 'POST')
                for (const uri of JSON.parse(o.body).uris) rows.push({ item: { uri } });
            if (o.method === 'DELETE') {
                const uris = new Set(JSON.parse(o.body).items.map((item) => item.uri));
                for (let i = rows.length - 1; i >= 0; i--)
                    if (uris.has(rows[i].item.uri)) rows.splice(i, 1);
            }
        };
    const target = {
        id: 'one',
        name: 'One',
        occurrences: 3,
        sourceUris: ['a', 'c'],
        sourceCounts: { a: 2, c: 1 },
        destinationCounts: { b: 1 },
    };
    const inspect = async () => ({ rows: [...rows], snapshotId: 'snap', total: rows.length });
    const out = await runSafeMigration(
        [target],
        [
            { sourceUri: 'a', destinationUri: 'b' },
            { sourceUri: 'c', destinationUri: 'd' },
        ],
        api,
        inspect,
    );
    equal(out.phase, 'complete');
    equal(calls, ['POST', 'DELETE']);
    equal(
        rows.map((row) => row.item.uri),
        ['b', 'b', 'b', 'd'],
    );
});
test('stops if the playlist changed after preview', async () => {
    const calls = [],
        target = {
            id: 'one',
            name: 'One',
            occurrences: 1,
            sourceUris: ['a'],
            sourceCounts: { a: 1 },
            destinationCounts: {},
        };
    const out = await runSafeMigration(
        [target],
        [{ sourceUri: 'a', destinationUri: 'b' }],
        async (_p, o) => calls.push(o.method),
        async () => ({ rows: [], snapshotId: 'snap' }),
    );
    equal(out.phase, 'preflight-failed');
    equal(calls, []);
});

test('preflight detects newly present mapped tracks and final readback checks every destination', async () => {
    const tracks = (...uris) => uris.map((uri) => ({ item: { uri } }));
    const replacements = [{ sourceUri: 'a', destinationUri: 'b' }, { sourceUri: 'c', destinationUri: 'd' }];
    const targets = spotify.findTargets([{ id: 'p' }], new Map([['p', tracks('a', 'a', 'b')]]), replacements);
    const calls = [];
    const api = async (_path, options) => calls.push(options.method);
    for (const extra of ['c', 'd']) {
        const outcome = await runSafeMigration(targets, replacements, api,
            async () => ({ rows: tracks('a', 'a', 'b', extra), total: 4, snapshotId: '1' }));
        equal(outcome.phase, 'preflight-failed');
        equal(calls, []);
    }
    const reads = [tracks('a', 'a', 'b'), tracks('a', 'a', 'b', 'b', 'b'), tracks('b', 'b')];
    const outcome = await runSafeMigration(targets, replacements, api, async () => {
        const rows = reads.shift();
        return { rows, total: rows.length, snapshotId: String(3 - reads.length) };
    });
    equal(calls, ['POST', 'DELETE']);
    equal(outcome.phase, 'remove-partial');
    equal(outcome.results[0].removed, false);
    equal(outcome.results[0].finalVersion, '3');
    if (!outcome.results[0].error.includes('destination copy'))
        throw new Error('Incomplete destination readback was not explained.');
});

test('checks every playlist capacity before any write, including Liked Songs preparation', async () => {
    const mapping = [{ sourceUri: 'a', destinationUri: 'b' }];
    const targets = ['one', 'two'].map((id) => ({
        id, name: id, occurrences: 2, sourceUris: ['a'], sourceCounts: { a: 2 }, destinationCounts: { b: 1 },
    }));
    const rows = (count) => ['a', 'a', 'b', ...Array(count - 3).fill('unrelated')].map((uri) => ({ item: { uri } }));
    for (const total of [9999, undefined, 3]) {
        const calls = [];
        const result = await runSafeMigration(
            targets, mapping, async (_path, options) => calls.push(options.method),
            async (id) => ({
                rows: rows(id === 'one' ? 9998 : total === 9999 ? 9999 : 9998),
                total: id === 'one' ? 9998 : total,
                snapshotId: 'snapshot',
            }),
            async () => calls.push('liked'),
        );
        equal(result.phase, 'preflight-failed');
        equal(result.results[0].error, null);
        equal(result.results[1].error.includes(total === 9999 ? 'temporary addition(s)' : 'could not be verified'), true);
        equal(calls, []);
    }
    const calls = [], playlist = rows(9998);
    const result = await runSafeMigration(
        targets.slice(0, 1), mapping,
        async (_path, options) => {
            calls.push(options.method);
            if (options.method === 'POST')
                playlist.push(...JSON.parse(options.body).uris.map((uri) => ({ item: { uri } })));
            else playlist.splice(0, 2);
        },
        async () => ({ rows: [...playlist], total: playlist.length, snapshotId: 'snapshot' }),
        async () => calls.push('liked'),
    );
    equal(result.phase, 'complete');
    equal(calls, ['liked', 'POST', 'DELETE']);
    equal(result.results[0].addCount, 2);
});

test('fresh playlist inspection uses provider totals and a fresh stable snapshot', async () => {
    const id = '1'.repeat(22);
    let metadata = 0;
    const complete = await spotify.inspectFreshPlaylist(id, async (url) =>
        url.includes('fields=')
            ? { snapshot_id: 'stable-' + Math.min(++metadata, 1) }
            : { total: 1, next: null, items: [{ item: { uri: 'a' } }] },
    );
    equal(complete.total, 1);
    equal(complete.snapshotId, 'stable-1');
    equal(metadata, 2);
    await rejects(() => spotify.inspectFreshPlaylist(id, async (url) =>
        url.includes('fields=') ? { snapshot_id: 'stable' } : { total: 2, next: null, items: [null] }),
    /Incomplete or changing playlist pagination/);
    await rejects(() => spotify.inspectFreshPlaylist(id, async (url) =>
        url.includes('fields=') ? { snapshot_id: String(++metadata) } : { total: 0, next: null, items: [] }),
    /changed during both reads/);
});
test('includes Liked Songs in the migration target', () => {
    const target = findLibraryTarget(
        [
            { sourceUri: 'a', destinationUri: 'b' },
            { sourceUri: 'c', destinationUri: 'd' },
        ],
        { a: true, b: false, c: false, d: true },
    );
    equal(target.affected, true);
    equal(target.sourceUris, ['a']);
    equal(target.destinationUrisPresent, ['d']);
});
test('adds and verifies a replacement before removing the old like', async () => {
    const saved = { a: true, b: false },
        calls = [],
        inspect = async (uris) => Object.fromEntries(uris.map((uri) => [uri, Boolean(saved[uri])])),
        api = async (_path, options) => {
            const uris = JSON.parse(options.body).uris;
            calls.push(options.method);
            for (const uri of uris) saved[uri] = options.method === 'PUT';
        };
    const target = findLibraryTarget([{ sourceUri: 'a', destinationUri: 'b' }], saved),
        prepared = await prepareLibraryMigration(
            target,
            [{ sourceUri: 'a', destinationUri: 'b' }],
            api,
            inspect,
        );
    equal(prepared.phase, 'prepared');
    equal(saved, { a: true, b: true });
    const finished = await finishLibraryMigration(prepared, api, inspect);
    equal(finished.phase, 'complete');
    equal(saved, { a: false, b: true });
    equal(calls, ['PUT', 'DELETE']);
});
test('does not remove a like when replacement verification fails', async () => {
    const saved = { a: true, b: false },
        calls = [],
        inspect = async (uris) => Object.fromEntries(uris.map((uri) => [uri, Boolean(saved[uri])])),
        api = async (_path, options) => calls.push(options.method),
        target = findLibraryTarget([{ sourceUri: 'a', destinationUri: 'b' }], saved),
        prepared = await prepareLibraryMigration(
            target,
            [{ sourceUri: 'a', destinationUri: 'b' }],
            api,
            inspect,
        );
    equal(prepared.phase, 'prepare-failed');
    equal(calls, ['PUT']);
    equal(saved.a, true);
});

function queueFixture(overrides = {}) {
    let clock = 100000;
    let stored = 0;
    const sleeps = [];
    const options = {
        now: () => clock,
        sleep: async (ms) => {
            sleeps.push(ms);
            clock += ms;
        },
        readCooldown: () => stored,
        saveCooldown: (value) => {
            stored = value;
        },
        ...overrides,
    };
    return {
        queue: spotify.createSpotifyQueue(options),
        reload: () => spotify.createSpotifyQueue(options),
        advance: (ms) => {
            clock += ms;
        },
        sleeps,
    };
}

const limited = (header) => ({ status: 429, headers: { get: () => header } });

test('queue serializes concurrent callers and paces dispatch', async () => {
    const f = queueFixture();
    const calls = [];
    let active = 0;
    let peak = 0;
    await Promise.all(
        [1, 2, 3].map((id) =>
            f.queue(async () => {
                active++;
                peak = Math.max(peak, active);
                await Promise.resolve();
                calls.push(id);
                active--;
                return { status: 200 };
            }),
        ),
    );
    equal(calls, [1, 2, 3]);
    equal(peak, 1);
    equal(f.sleeps, [350, 350]);
});

test('long cooldown rejects queued work and survives a reloaded queue', async () => {
    const f = queueFixture();
    let calls = 0;
    const request = async () => {
        calls++;
        return limited('24000');
    };
    const results = await Promise.allSettled([f.queue(request), f.queue(request)]);
    equal(
        results.map((r) => r.reason.status),
        [429, 429],
    );
    equal(calls, 1);
    equal(f.sleeps, []);
    await rejects(f.reload()(request), { status: 429 });
    equal(calls, 1);
    f.advance(24000000);
    await f.reload()(async () => ({ status: 200 }));
});

test('short cooldown holds the queue and increases subsequent pacing', async () => {
    const f = queueFixture();
    let calls = 0;
    await Promise.all([
        f.queue(async () => (++calls === 1 ? limited('2') : { status: 200 })),
        f.queue(async () => ({ status: 200 })),
    ]);
    equal(calls, 2);
    equal(f.sleeps, [2000, 700]);
});

test('missing retry header blocks indefinitely without inventing a cooldown', async () => {
    const f = queueFixture();
    let calls = 0;
    await rejects(
        f.queue(async () => {
            calls++;
            return limited(null);
        }),
        { status: 429 },
    );
    equal(calls, 1);
    equal(f.sleeps, []);
    await rejects(
        f.queue(async () => ({ status: 200 })),
        /duration is unknown/,
    );
});

test('exhausted retries open a circuit for queued requests', async () => {
    const f = queueFixture({ maxRetries: 1 });
    let calls = 0;
    const request = async () => {
        calls++;
        return limited('1');
    };
    const outcomes = await Promise.allSettled([f.queue(request), f.queue(request)]);
    equal(
        outcomes.map((r) => r.reason.status),
        [429, 429],
    );
    equal(calls, 2);
});

test('network failures are never retried, and do not poison the queue', async () => {
    const f = queueFixture();
    let calls = 0;
    await rejects(
        f.queue(async () => {
            calls++;
            throw new Error('network');
        }),
        /network/,
    );
    await f.queue(async () => ({ status: 200 }));
    equal(calls, 1);
    equal(f.sleeps, [350]);
});

function appFixture(playlistStatus = 200, membership = [true, false], savedUntil = 0, overrides = {}) {
    let clock = Date.now();
    let timer;
    const storage = overrides.storage || new Map([
        ['spotify_cooldown:synthetic-client', JSON.stringify(savedUntil)],
        ['spotify_client_id', 'synthetic-client'],
        ['spotify_scope_version', 'library-v1'],
    ]);
    class Clock extends Date {
        static now() {
            return clock;
        }
    }
    const elements = new Map();
    let diagnosticBlob;
    const element = (id) => {
        if (!elements.has(id))
            elements.set(id, {
                value: '',
                disabled: false,
                hidden: false,
                textContent: '',
                addEventListener(type, handler) {
                    this['on' + type] = handler;
                },
                replaceChildren() {},
                append() {},
                prepend() {},
                click() {},
            });
        return elements.get(id);
    };
    element('input[name=kind]:checked').value = 'track';
    element('#source').value = 'a'.repeat(22);
    element('#destination').value = 'b'.repeat(22);
    const calls = [];
    const context = {
        spotify,
        applyAlbumImport,
        parseImportPlaylist,
        previewAlbumImport,
        importPlaylistName: "2026 — Unexplored Albums",
        createPreviewStore: overrides.createPreviewStore || ((options) =>
            createPreviewStore({ ...options, sessionStorage: sessionFixture() })),
        reviewCatalogHandoff,
        clearRepairs,
        readRepairs,
        saveRepair,
        Date: Clock,
        setTimeout: (callback) => {
            timer = callback;
            return 1;
        },
        clearTimeout: () => {
            timer = null;
        },
        URL,
        Blob,
        crypto: webcrypto,
        URLSearchParams,
        location: { origin: 'http://localhost' },
        localStorage: {
            get length() { return storage.size; },
            key: (index) => [...storage.keys()][index] ?? null,
            getItem: (key) => storage.get(key) || null,
            setItem: (key, value) => storage.set(key, value),
            removeItem: (key) => storage.delete(key),
        },
        sessionStorage: { getItem: () => String(Date.now() + 3600000) },
        document: { querySelector: element, createElement: () => element('new') },
        fetch: async (url, options) => {
            calls.push([url, options.method || 'GET']);
            let data;
            let status = 200;
            if (url.endsWith('/v1/me')) data = { id: 'synthetic-account' };
            else if (/\/v1\/tracks\/[^/]+$/.test(url))
                data = { name: url.endsWith('a'.repeat(22)) ? 'a' : 'b', artists: [] };
            else if (url.includes('/tracks?'))
                throw new Error('Removed development-mode batch endpoint requested');
            else if (url.includes('/me/playlists'))
                data = {
                    items: [
                        { id: 'p1', name: 'One' },
                        { id: 'p2', name: 'Two' },
                    ],
                    next: null,
                };
            else if (url.includes('/contains')) data = membership;
            else {
                status = playlistStatus;
                data = {
                    total: 1,
                    items: [{ item: { uri: 'spotify:track:' + 'a'.repeat(22) } }],
                    next: null,
                };
            }
            if (url.includes('fields=snapshot_id')) data = { snapshot_id: 'v1' };
            return {
                status,
                ok: status === 200,
                headers: { get: (name) => (name === 'Retry-After' ? '24000' : '1') },
                json: async () => data,
            };
        },
    };
    context.URL = class extends URL {
        static createObjectURL(blob) {
            diagnosticBlob = blob;
            return 'blob:synthetic';
        }
    };
    // Run the real controller against a minimal DOM and mocked HTTP; no Spotify access.
    const source = readFileSync(new URL('./app.js', import.meta.url), 'utf8')
        .replace(/^import \{([\s\S]*?)\} from '.\/spotify.js';/, 'const {$1} = spotify;')
        .replace("import { createPreviewStore } from './preview-store.js';", '')
        .replace("import { reviewCatalogHandoff } from './catalog-handoff.js';", '')
        .replace("import { clearRepairs, readRepairs, saveRepair } from './repair-journal.js';", '')
        .replace(/import \{[\s\S]*?\} from '.\/album-import.js';/, '')
        .replace(/init\(\);\s*$/, '')
        .replace(
            'createSpotifyQueue({',
            'createSpotifyQueue({ minimumInterval: 0, now: () => Date.now(),',
        );
    runInNewContext(
        source +
            '\nstate.token = "test"; globalThis.controller = { scan, execute, api, init, refreshPauseUI, useCatalogPlacement };',
        context,
    );
    return {
        ...context.controller,
        advance: (ms) => {
            clock += ms;
            timer?.();
        },
        element,
        storage,
        localStorage: context.localStorage,
        async diagnostics() {
            element('#savePreviewEvidence').onclick();
            return JSON.parse(await diagnosticBlob.text());
        },
        async outcome() {
            element('#saveRepairReceipt').onclick();
            return JSON.parse(await diagnosticBlob.text());
        },
        calls,
        originalFetch: context.fetch,
        setFetch: (fetch) => {
            context.fetch = fetch;
        },
    };
}

test('preview and execution stay within the selected playlist', async () => {
    const app = appFixture();
    const playlist = '1'.repeat(22);
    const path = `/playlists/${playlist}`;
    const source = 'a'.repeat(22);
    const destination = 'b'.repeat(22);
    const rows = [spotify.trackUri(source), spotify.trackUri(destination), spotify.trackUri(source)];
    app.element('#source').value = source;
    app.element('#destination').value = destination;
    app.element('#playlistScope').value = `https://open.spotify.com/playlist/${playlist}?si=test`;
    let version = 1;
    app.setFetch(async (url, options) => {
        const target = new URL(url, 'http://localhost');
        if (!target.pathname.includes(path)) return app.originalFetch(url, options);
        const method = options.method || 'GET';
        app.calls.push([url, method]);
        let data;
        if (method === 'POST') {
            const [saved] = readRepairs(app.localStorage, 'synthetic-client', 'synthetic-account');
            equal(saved.phase, 'running');
            equal(saved.writes.map((write) => write.http_status), [null]);
            equal(saved.playlists[0].preflight_version, 'v1');
            rows.push(...JSON.parse(options.body).uris);
            version++;
        } else if (method === 'DELETE') {
            const [saved] = readRepairs(app.localStorage, 'synthetic-client', 'synthetic-account');
            equal(saved.writes.map((write) => write.http_status), [201, null]);
            equal(saved.playlists[0].replacement_verified, true);
            const { items, snapshot_id } = JSON.parse(options.body);
            equal(items, [{ uri: spotify.trackUri(source) }]);
            equal(snapshot_id, 'v2');
            rows.splice(0, rows.length, ...rows.filter((uri) => uri !== spotify.trackUri(source)));
            version++;
        } else if (target.searchParams.get('fields') === 'name') {
            data = { name: 'Sample playlist' };
        } else if (target.searchParams.get('fields') === 'snapshot_id') {
            data = { snapshot_id: `v${version}` };
        } else {
            data = { total: rows.length, items: rows.map((uri) => ({ item: { uri } })), next: null };
        }
        return {
            status: method === 'POST' ? 201 : 200,
            ok: true,
            headers: { get: () => null },
            json: async () => data || {},
        };
    });
    await app.scan();
    equal(app.element('#status').textContent, 'Review the mapping and selected playlist before confirming.');
    equal(app.element('#previewScope').textContent, 'Only playlist: Sample playlist');
    equal(app.element('#likedStatus').textContent, 'Liked Songs excluded');
    equal(app.element('#execute').disabled, false);
    equal(app.calls.every(([, method]) => method === 'GET'), true);
    app.element('#playlistScope').oninput();
    equal(app.element('#execute').disabled, true);
    await app.scan();
    await app.execute();
    equal(app.element('#status').className, 'status success');
    equal(rows, Array(3).fill(spotify.trackUri(destination)));
    equal(app.calls.filter(([, method]) => method !== 'GET').map(([, method]) => method), ['POST', 'DELETE']);
    equal(app.calls.some(([url]) => /\/me\/(?:playlists|library)/.test(url)), false);
    const outcome = await app.outcome();
    equal(outcome.phase, 'complete');
    equal(outcome.liked_songs, 'excluded');
    equal(outcome.playlists[0], {
        id: playlist, preflight_version: 'v1', replacement_version: 'v2', final_version: 'v3',
        replacement_verified: true, final_verified: true,
    });
    equal(outcome.writes.map(({ method, target, http_status }) =>
        [method, target, http_status]), [['POST', playlist, 201], ['DELETE', playlist, 200]]);
    const reopened = appFixture(200, [true, false], 0, {storage: app.storage});
    await reopened.init();
    equal(reopened.element('#repairHistory').hidden, false);
    equal(readRepairs(reopened.localStorage, 'synthetic-client', 'synthetic-account')[0], outcome);
    equal(reopened.calls.map(([, method]) => method), ['GET']);
    equal(spotifyReadTarget(`/v1${path}?fields=name`).searchParams.get('fields'), 'name');
    await rejects(async () => spotifyReadTarget(`/v1${path}/items?fields=name`), /Unsupported fields/);
});

test('unfinished duplicate repair requires review against fresh playlist evidence', async () => {
    const id = '1'.repeat(22);
    const source = 'a'.repeat(22);
    const destination = 'b'.repeat(22);
    const before = [source, destination, source];
    const original = appFixture();
    const receipt = {
        format: 'spotify-migrator-outcome-1', id: 'offline', account: 'synthetic-account',
        started_at: '2026-12-03T18:00:00Z', phase: 'running',
        mappings: [{ source_uri: spotify.trackUri(source), destination_uri: spotify.trackUri(destination) }],
        writes: [{ target: id, method: 'POST', http_status: null }],
        playlists: [{ id, preflight_version: 'v1', final_verified: false }],
        liked_songs: 'excluded',
    };
    saveRepair(original.localStorage, 'synthetic-client', receipt);
    for (const [version, rows, remaining] of [
        ['v3', [destination, destination, destination], 0],
        ['v1', before, 2],
        ['v2', [...before, destination, destination], 2],
        ['v9', [destination, source], 1],
    ]) {
        const app = appFixture(200, [true, false], 0, { storage: new Map(original.storage) });
        await app.init();
        app.element('#savedRepair').value = receipt.id;
        app.element('#savedRepair').onchange();
        equal(app.element('#savedRepairStatus').textContent.includes('unknown result'), true);
        equal(app.element('#execute').disabled, true);
        app.element('#source').value = source;
        app.element('#destination').value = destination;
        app.element('#playlistScope').value = id;
        app.setFetch(async (url, options) => {
            const target = new URL(url, 'http://localhost');
            if (!target.pathname.includes('/playlists/' + id)) return app.originalFetch(url, options);
            equal(options.method || 'GET', 'GET');
            const data = {
                name: 'Synthetic', snapshot_id: version, total: rows.length, next: null,
                items: rows.map(track => ({ item: { uri: spotify.trackUri(track) } })),
            };
            return { ok: true, status: 200, headers: { get: () => null }, json: async () => data };
        });
        const list = app.element('#playlistList');
        const labels = [];
        list.append = item => labels.push(item.textContent);
        await app.scan();
        equal(labels.map(label => Number(label.split(' — ')[1].split(' ')[0])), remaining ? [remaining] : []);
        equal(Number(app.element('#targetCount').textContent), Number(remaining > 0));
        equal(app.element('#execute').disabled, remaining === 0);
        equal(app.calls.every(([, method]) => method === 'GET'), true);
        equal(readRepairs(app.localStorage, 'synthetic-client', receipt.account), [receipt]);
    }
});

test('repair journal scopes unfinished attempts to account and app and erases only that app', () => {
    const app = appFixture();
    const receipt = { format: 'spotify-migrator-outcome-1', id: 'example',
        account: 'account-one', started_at: '2026-12-03T18:00:00Z', phase: 'running',
        writes: [{ target: 'zz'.repeat(11), method: 'POST', http_status: null }], playlists: [] };
    saveRepair(app.localStorage, 'app-one', receipt);
    saveRepair(app.localStorage, 'other-app', { ...receipt, id: 'other' });
    equal(readRepairs(app.localStorage, 'app-one', 'account-one'), [receipt]);
    equal(readRepairs(app.localStorage, 'app-one', 'account-two'), []);
    clearRepairs(app.localStorage, 'app-one');
    equal(readRepairs(app.localStorage, 'app-one', 'account-one'), []);
    equal(readRepairs(app.localStorage, 'other-app', 'account-one').length, 1);
});

test('an invalid playlist scope cannot fall back to a whole-library preview', async () => {
    const app = appFixture();
    app.element('#playlistScope').value = 'https://open.spotify.com/track/' + 'a'.repeat(22);
    await app.scan();
    equal(app.element('#execute').disabled, true);
    equal(app.element('#status').textContent.includes('Enter a Spotify playlist'), true);
    equal(app.calls.some(([url]) => /\/me\/(?:playlists|library)/.test(url)), false);
});

test('album preview skips a complete embedded list and paginates an incomplete list', async () => {
    const app = appFixture();
    const sourceId = 'a'.repeat(22);
    const destinationId = 'b'.repeat(22);
    const track = (id, number) => ({
        uri: spotify.trackUri(id),
        name: `Synthetic track ${number}`,
        disc_number: 1,
        track_number: number,
    });
    const sourceTracks = [track(sourceId, 1), track('c'.repeat(22), 2)];
    const destinationTracks = [track(destinationId, 1), track('d'.repeat(22), 2)];
    const albumReads = [];
    const response = (data) => ({
        status: 200,
        ok: true,
        headers: { get: () => null },
        json: async () => data,
    });
    app.element('input[name=kind]:checked').value = 'album';
    app.setFetch(async (url, options) => {
        const match = url.match(/\/v1\/albums\/([^/?]+)(\/tracks)?(\?.*)?$/);
        if (!match) {
            if (url.includes('/contains')) {
                return response([true, false, false, false]);
            }
            return app.originalFetch(url, options);
        }
        const [, id, path, query] = match;
        albumReads.push([id, path, query]);
        const next = `${spotify.API_BASE}/albums/${destinationId}/tracks?limit=50&offset=1`;
        let data;
        if (!path) {
            const tracks =
                id === sourceId
                    ? { items: sourceTracks, next: null }
                    : { items: destinationTracks.slice(0, 1), next };
            data = {
                name: id,
                artists: [],
                total_tracks: 2,
                tracks: { ...tracks, total: 2, offset: 0 },
            };
        } else {
            data = query.includes('offset=1')
                ? { items: destinationTracks.slice(1), next: null }
                : { items: destinationTracks.slice(0, 1), next };
        }
        return response(data);
    });
    await app.scan();
    equal(albumReads, [
        [sourceId, undefined, undefined],
        [destinationId, undefined, undefined],
        [destinationId, '/tracks', '?limit=50'],
        [destinationId, '/tracks', '?limit=50&offset=1'],
    ]);
    equal(app.element('#preview').hidden, false);
    equal(app.element('#execute').disabled, false);
});

test('preview stops at rate-limited playlist, blocks confirmation, and makes no writes', async () => {
    const app = appFixture(429);
    await Promise.all([app.scan(), app.scan()]);
    await app.execute();
    equal(app.calls.length, 6);
    equal(
        app.calls.every(([, method]) => method === 'GET'),
        true,
    );
    equal(app.element('#execute').disabled, true);
    equal(app.element('#scan').disabled, true);
    equal(app.element('#preview').hidden, true);
    equal(app.element('#status').textContent.includes('24000 seconds'), true);
});

test('preview diagnostics retain aggregate evidence without playlist or account details', async () => {
    const app = appFixture(429);
    await app.scan();
    equal(app.element('#savePreviewEvidence').hidden, false);
    const report = await app.diagnostics();
    equal(report.outcome, 'rate-limited');
    equal(report.failureStatus, 429);
    equal(report.cooldown.state, 'known');
    equal(report.likedSongs, 'checked');
    equal(report.writeAttempts, 0);
    equal(report.playlists.discovered, 2);
    equal(report.playlists.unresolved, 1);
    equal(report.lastResponse, { operation: '/v1/playlists/{id}', status: 429 });
    if (/synthetic-account|synthetic-client|spotify:track|\/p1|\/p2|\?/.test(JSON.stringify(report)))
        throw new Error('Preview diagnostics exposed private request details.');
    equal(app.element('#execute').disabled, true);
});

test('a historical placement fills one playlist without making requests or restoring approval', async () => {
    const app = appFixture();
    app.element('#source').value = 'a'.repeat(22);
    app.element('#destination').value = 'b'.repeat(22);
    await app.scan();
    const before = app.calls.length;
    const pair = { sourceId: 'c'.repeat(22), destinationId: 'd'.repeat(22) };
    const playlist = { id: '1'.repeat(22), sourcePositions: [1, 3] };
    throws(() => app.useCatalogPlacement(pair, playlist, 'wrong'), /connected Spotify account/);
    throws(() => app.useCatalogPlacement(pair, { ...playlist, id: 'liked' }, 'synthetic-account'), /Choose a playlist/);
    app.useCatalogPlacement(pair, playlist, 'synthetic-account');
    equal(app.element('#source').value, 'spotify:track:' + pair.sourceId);
    equal(app.element('#destination').value, 'spotify:track:' + pair.destinationId);
    equal(app.element('#playlistScope').value, playlist.id);
    equal(app.element('#execute').disabled, true);
    equal(app.element('#preview').hidden, true);
    equal(app.calls.length, before);
});

test('catalog handoff validates provenance and ordered historical observations', () => {
    const at = '2026-11-26T13:00:00Z';
    const sourceId = 'a'.repeat(22), destinationId = 'b'.repeat(22);
    const track = (position, id) => ({
        position, original_id: null, returned_id: id, returned_uri: spotify.trackUri(id),
        local: false, missing: false, identity_basis: 'returned_uri_only',
    });
    const source = (id, occurrences, extra = {}) => ({
        id, name: 'Synthetic source', version: null, coverage: 'complete',
        provider_total: occurrences.length, observed_count: occurrences.length,
        completed_at: at, validated_at: null, failure: null, occurrences, ...extra,
    });
    const first = '1'.repeat(22), incomplete = '2'.repeat(22), negative = '3'.repeat(22);
    const handoff = {
        format: 'spotify-migrator-discovery-1', producer: 'personal-music-library', exported_at: at,
        snapshot: { id: 1, checksum: 'e'.repeat(64), account: 'legacy', captured_at: at,
            checkpoint_at: null, api_mode: 'development', market: null },
        discovery: { coverage: 'complete', observed_playlists: 3, provider_total: 3, failure: null },
        pair: { source_id: sourceId, destination_id: destinationId },
        sources: [
            source(first, [
                track(0, sourceId), track(1, destinationId),
                { ...track(2, destinationId), original_id: sourceId, identity_basis: 'original_id_evidence' },
                { ...track(3, sourceId), returned_id: destinationId },
            ]),
            source(incomplete, [], { coverage: 'failed', provider_total: 2, failure: { http_status: 403 } }),
            source(negative, []),
            source('liked', [track(0, sourceId)], { coverage: 'capturing', provider_total: 3 }),
        ],
    };
    const result = reviewCatalogHandoff(handoff, 'stable', 'legacy');
    equal(result.observations.map((row) => row.sourcePositions), [[1, 3], [], [], [1]]);
    equal(result.observations[0].destinationPositions, [2]);
    equal(result.observations[0].conflicting, 1);
    equal(result.observations[1].failureStatus, 403);
    equal(result.observations.map((row) => row.coverage), ['complete', 'failed', 'complete', 'capturing']);
    throws(() => reviewCatalogHandoff(handoff, 'wrong'), /different Spotify account/);
    throws(() => reviewCatalogHandoff(handoff, null, 'legacy'), /Verify your Spotify account/);
    throws(() => reviewCatalogHandoff({ ...handoff, format: 'unknown' }, 'legacy'), /Unsupported/);
    const corrupt = structuredClone(handoff);
    corrupt.sources[0].occurrences[2].position = 1;
    throws(() => reviewCatalogHandoff(corrupt, 'legacy'), /position/);
    corrupt.sources[0].occurrences[2].position = 2;
    corrupt.sources[1].coverage = 'complete';
    throws(() => reviewCatalogHandoff(corrupt, 'legacy'), /conflicting source coverage/);
});

function discoveryFixture() {
    const sourceId = 's'.repeat(22);
    const destinationId = 'd'.repeat(22);
    const other = 'n'.repeat(22);
    const date = '2026-01-01T00:00:00Z';
    const playlists = ['1', '2', '3', '4', '5'].map(name => name.repeat(22));
    function saved(id, tracks, coverage = 'complete') {
        return {
            id, name: 'Fictional', coverage, version: id === 'liked' ? null : 'v1',
            provider_total: tracks.length, observed_count: tracks.length, failure: null,
            completed_at: date, validated_at: null,
            occurrences: tracks.map((track, position) => ({
                position, returned_id: track, returned_uri: spotify.trackUri(track),
                original_id: null, local: false, missing: false, identity_basis: 'returned_uri_only',
            })),
        };
    }
    const document = {
        format: 'spotify-migrator-discovery-1', producer: 'personal-music-library', exported_at: date,
        snapshot: { id: 1, checksum: 'c'.repeat(64), account: 'synthetic', captured_at: date,
            checkpoint_at: null, api_mode: 'development', market: 'US' },
        discovery: { coverage: 'complete', observed_playlists: 4, provider_total: 4, failure: null },
        pair: { source_id: sourceId, destination_id: destinationId },
        sources: [
            saved(playlists[0], [sourceId, destinationId, sourceId]),
            saved(playlists[1], [other]), saved(playlists[2], [other]),
            saved(playlists[3], [other], 'unresolved'), saved('liked', [sourceId]),
        ],
    };
    const live = new Map([
        [playlists[0], [sourceId, destinationId, sourceId]], [playlists[1], [other]],
        [playlists[2], [other, sourceId]], [playlists[3], [destinationId]], [playlists[4], [sourceId]],
    ]);
    const reads = { versions: 0, pages: 0, liked: 0 };
    async function versionOf(id) {
        reads.versions++;
        return id === playlists[2] ? 'v2' : 'v1';
    }
    async function readPage(url) {
        const path = new URL(url);
        const id = path.pathname.split('/')[3];
        if (path.origin !== new URL(spotify.API_BASE).origin || !live.has(id))
            throw new Error('Unexpected fictional route.');
        if (path.searchParams.has('fields')) return { snapshot_id: await versionOf(id) };
        reads.pages++;
        const items = live.get(id).map(track => ({ item: { uri: spotify.trackUri(track) } }));
        return { items, total: items.length, next: null };
    }
    async function membership() {
        reads.liked++;
        return [false, true];
    }
    const current = { account: 'synthetic', sourceId, destinationId, market: 'US', apiMode: 'development',
        manifestComplete: true, playlists, versionOf, readPage, membership };
    return { current, document, reads, live };
}

test('offline version rehearsal agrees with cold reads and rechecks both fresh targets and likes', async () => {
    const cold = discoveryFixture();
    const baseline = [];
    for (const id of cold.current.playlists) {
        const { rows } = await spotify.inspectFreshPlaylist(id, cold.current.readPage);
        baseline.push(rows.map(row => row.item.uri));
    }
    const likes = await cold.current.membership();
    equal(cold.reads, { versions: 10, pages: 5, liked: 1 });

    const { current, document, reads, live } = discoveryFixture();
    const { comparisons, liked } = await rehearseDiscovery(document, current);
    equal(comparisons.map(row => row.rows), baseline);
    equal(comparisons.map(row => row.reused), [true, true, false, false, false]);
    equal(liked, likes);
    equal(reads, { versions: 9, pages: 3, liked: 1 });

    // Even a matching version during comparison cannot replace execution-time evidence.
    live.set(current.playlists[0], [current.destinationId]);
    const sourceUri = spotify.trackUri(current.sourceId);
    const destinationUri = spotify.trackUri(current.destinationId);
    const unexpected = [];
    const outcome = await runSafeMigration([{
        id: current.playlists[0], name: 'Fictional', sourceUris: [sourceUri],
        sourceCounts: { [sourceUri]: 2 }, destinationCounts: { [destinationUri]: 1 },
    }], [{ sourceUri, destinationUri }], async () => unexpected.push('write'),
    id => spotify.inspectFreshPlaylist(id, current.readPage), async () => unexpected.push('liked'));
    equal(outcome.phase, 'preflight-failed');
    equal(unexpected, []);
    equal(reads.pages, 4);
});

test('offline evidence rejects wrong scope, unreadable metadata and unknown membership', async () => {
    const { current, document, reads } = discoveryFixture();
    await rejects(rehearseDiscovery(document, { ...current, account: 'other' }), /different Spotify account/);
    await rejects(rehearseDiscovery(document, { ...current, sourceId: current.destinationId }), /exact pair/);
    await rejects(rehearseDiscovery(document, { ...current, manifestComplete: false }), /manifest/);
    equal(reads, { versions: 0, pages: 0, liked: 0 });
    await rejects(rehearseDiscovery(document, { ...current, versionOf: async () => null }), /Unknown version/);
    await rejects(rehearseDiscovery(document, { ...current, membership: async () => [false] }), /membership/);
    await rejects(rehearseDiscovery(document, {
        ...current, readPage: async () => { throw new Error('Fixture read interrupted'); },
    }), /interrupted/);
});

test('offline comparison treats ambiguous rows, unknown totals and changed contexts as cold reads', async () => {
    const { current, document } = discoveryFixture();
    const [positive, negative] = document.sources;
    positive.occurrences[0].returned_id = current.destinationId;
    negative.provider_total = null;
    const result = await rehearseDiscovery(document, current);
    equal(result.comparisons.filter(row => row.reused).length, 0);
    for (const change of [{ market: null }, { market: 'CA' }, { apiMode: 'other' }]) {
        const fixture = discoveryFixture();
        const report = await rehearseDiscovery(fixture.document, { ...fixture.current, ...change });
        equal(report.comparisons.filter(row => row.reused).length, 0);
    }
});

test('unreadable playlist keeps migration unavailable', async () => {
    const app = appFixture(403);
    await app.scan();
    await app.execute();
    equal(app.element('#execute').disabled, true);
    equal(
        app.calls.every(([, method]) => method === 'GET'),
        true,
    );
});

test('complete read-only preview enables confirmation', async () => {
    const app = appFixture();
    await app.scan();
    equal(app.element('#execute').disabled, false);
    equal(app.element('#preview').hidden, false);
    equal(
        app.calls.every(([, method]) => method === 'GET'),
        true,
    );
});

test('incomplete membership and malformed pages fail closed', async () => {
    const app = appFixture(200, [true]);
    await app.scan();
    equal(app.element('#execute').disabled, true);
    equal(app.calls.length, 5);
    await rejects(
        spotify.collectPages('/page', async () => ({ next: null })),
        /incomplete/,
    );
});

test('rate limit during migration preflight releases controls without writing', async () => {
    const app = appFixture();
    await app.scan();
    const methods = [];
    app.setFetch(async (_url, options) => {
        methods.push(options.method || 'GET');
        return limited('24000');
    });
    await app.execute();
    equal(methods, ['GET']);
    equal(app.element('#execute').disabled, true);
    equal(app.element('#scan').disabled, true);
    equal(app.element('#status').textContent.includes('rate limit'), true);
});

test('a failed rebuild invalidates a previously successful preview', async () => {
    const app = appFixture();
    await app.scan();
    equal(app.element('#execute').disabled, false);
    let requests = 0;
    app.setFetch(async () => {
        requests++;
        throw new Error('offline');
    });
    await app.scan();
    await app.execute();
    equal(requests, 1);
    equal(app.element('#execute').disabled, true);
    equal(app.element('#preview').hidden, true);
});

test('track preview uses individual development-mode endpoints, never the removed batch endpoint', async () => {
    const app = appFixture();
    await app.scan();
    equal(
        app.calls.filter(([url]) => /\/tracks\//.test(url)).map(([url]) => new URL(url, 'http://localhost').pathname),
        ['/spotify-read/v1/tracks/' + 'a'.repeat(22), '/spotify-read/v1/tracks/' + 'b'.repeat(22)],
    );
    equal(
        app.calls.some(([url]) => url.includes('/tracks?')),
        false,
    );
    equal(app.element('#execute').disabled, false);
});

test('429 diagnostics identify the operation without IDs or query parameters', async () => {
    const app = appFixture();
    let calls = 0;
    app.setFetch(async (url, options) => {
        if (url.endsWith('/v1/me')) return app.originalFetch(url, options);
        calls++;
        return limited(null);
    });
    await app.scan();
    const message = app.element('#status').textContent;
    equal(calls, 1);
    equal(message.includes('HTTP 429 on GET /v1/tracks/{id} (attempt 1)'), true);
    equal(message.includes('unavailable to this page'), true);
    equal(message.includes('duration is unknown'), true);
    equal(message.includes('a'.repeat(22)), false);
    equal(app.element('#execute').disabled, true);
});

test('valid server Retry-After is distinguished from fallback', async () => {
    const f = queueFixture();
    await rejects(
        f.queue(async () => limited('120'), 'GET /v1/tracks/{id}'),
        (error) => {
            equal(error.status, 429);
            equal(error.message.includes('Spotify Retry-After: 120 seconds'), true);
            equal(error.message.includes('local safety backoff'), false);
            return true;
        },
    );
});

test('unknown cooldown survives reload and cannot be bypassed by waiting 30 seconds', async () => {
    const f = queueFixture();
    await rejects(
        f.queue(async () => limited(null)),
        /duration is unknown/,
    );
    f.advance(3600000);
    let called = false;
    const reloaded = f.reload();
    await rejects(
        reloaded(async () => {
            called = true;
        }),
        /duration is unknown/,
    );
    equal(called, false);
    reloaded.recordCooldown(3701000);
    await rejects(
        reloaded(async () => {
            called = true;
        }),
        { status: 429 },
    );
    f.advance(1000);
    await reloaded(async () => ({ status: 200 }));
});

test('actual incident cooldown lasts the full 32923 seconds', async () => {
    const f = queueFixture();
    await rejects(
        f.queue(async () => limited('32923')),
        { status: 429 },
    );
    f.advance(32922000);
    await rejects(
        f.reload()(async () => ({ status: 200 })),
        { status: 429 },
    );
    f.advance(1000);
    await f.reload()(async () => ({ status: 200 }));
});

test('playlist checkpoint resumes only after snapshot revalidation and retains duplicates', async () => {
    let stored = null;
    let version = 'one';
    let fail = true;
    const calls = [];
    const first = `${spotify.API_BASE}/playlists/p/items?limit=50`;
    const second = `${spotify.API_BASE}/playlists/p/items?limit=50&offset=2`;
    const request = async (url) => {
        calls.push(url);
        if (url.includes('fields=')) return { snapshot_id: version };
        if (url === first)
            return {
                items: [{ item: { uri: 'a' } }, { item: { uri: 'a' } }],
                next: second,
                total: 3,
            };
        if (fail) throw Object.assign(new Error('quota'), { status: 429 });
        return { items: [{ item: { uri: 'b' } }], next: null, total: 3 };
    };
    const options = {
        load: () => stored,
        save: (_id, value) => {
            stored = JSON.parse(JSON.stringify(value));
        },
    };
    await rejects(spotify.createPlaylistCheckpoints(options)('p', request), /quota/);
    equal(stored.rows.length, 2);
    fail = false;
    calls.length = 0;
    const resumed = await spotify.createPlaylistCheckpoints(options)('p', request);
    equal(resumed.map(spotify.itemUri), ['a', 'a', 'b']);
    equal(calls.includes(first), false);
    equal(calls.filter((url) => url.includes('fields=')).length, 2);
    calls.length = 0;
    await spotify.createPlaylistCheckpoints(options)('p', request);
    equal(calls.length, 1);
    version = 'two';
    calls.length = 0;
    await spotify.createPlaylistCheckpoints(options)('p', request);
    equal(calls.includes(first), true);
});

test('checkpoint rejects truncated totals and changing snapshots', async () => {
    const collect = spotify.createPlaylistCheckpoints();
    await rejects(
        collect('p', async (url) =>
            url.includes('fields=') ? { snapshot_id: 'v' } : { items: [], next: null, total: 3 },
        ),
        /pagination/,
    );
    let metadata = 0;
    await rejects(
        spotify.createPlaylistCheckpoints()('p', async (url) =>
            url.includes('fields=')
                ? { snapshot_id: String(++metadata) }
                : { items: [], next: null, total: 0 },
        ),
        /changed/,
    );
});

test('malformed saved checkpoint is recaptured instead of declared complete', async () => {
    for (const corrupt of [
        { rows: [], total: null, next: null },
        { rows: [], total: 2, next: null },
        { rows: [null], total: 1, next: null },
    ]) {
        let pages = 0;
        const inspect = spotify.createPlaylistCheckpoints({
            load: () => ({ snapshot: 'v', seen: [], complete: false, ...corrupt }),
        });
        const rows = await inspect('p', async (url) => {
            if (url.includes('fields=')) return { snapshot_id: 'v' };
            pages++;
            return { items: [{ item: { uri: 'fresh' } }], total: 1, next: null };
        });
        equal(pages, 1);
        equal(rows.map(spotify.itemUri), ['fresh']);
    }
});

async function withRelay(read, testBody) {
    let clock = 100000;
    const sleeps = [];
    const handler = createSpotifyReadRelay({
        read,
        now: () => clock,
        sleep: async (ms) => {
            clock += ms;
            sleeps.push(ms);
        },
    });
    const server = http.createServer((req, res) => handler(req, res));
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    const request = (
        path = '/spotify-read/v1/me/playlists?limit=50',
        method = 'GET',
        headers = {},
    ) =>
        new Promise((resolve, reject) => {
            const req = http.request(
                {
                    host: '127.0.0.1',
                    port,
                    path,
                    method,
                    headers: {
                        Authorization: 'Bearer synthetic-test-token',
                        'X-Spotify-Relay': '1',
                        Connection: 'close',
                        ...headers,
                    },
                },
                (res) => {
                    const chunks = [];
                    res.on('data', (chunk) => chunks.push(chunk));
                    res.on('end', () =>
                        resolve({
                            status: res.statusCode,
                            headers: res.headers,
                            body: Buffer.concat(chunks).toString(),
                        }),
                    );
                },
            );
            req.on('error', reject);
            req.end();
        });
    try {
        await testBody(request, sleeps);
    } finally {
        await new Promise((resolve) => server.close(resolve));
    }
}

test('local relay exposes the real long Retry-After and blocks later upstream reads', async () => {
    let calls = 0;
    await withRelay(
        async (url, token) => {
            calls++;
            equal(url.origin, 'https://api.spotify.com');
            equal(token, 'Bearer synthetic-test-token');
            return {
                status: 429,
                headers: { 'retry-after': '32923' },
                body: JSON.stringify({ error: { status: 429, reason: 'QUOTA_EXCEEDED' } }),
            };
        },
        async (request) => {
            const results = await Promise.all([request(), request()]);
            equal(
                results.map((r) => r.status),
                [429, 429],
            );
            equal(
                results.map((r) => r.headers['retry-after']),
                ['32923', '32923'],
            );
            equal(calls, 1);
            equal(
                results.map((r) => r.headers['x-spotify-upstream-requests']),
                ['1', '0'],
            );
            equal(results[0].headers['cache-control'], 'no-store');
            equal(results[0].body.includes('synthetic-test-token'), false);
        },
    );
});

test('relay refuses writes, foreign origins, unexpected hosts, targets, and unauthenticated reads', async () => {
    let calls = 0;
    await withRelay(
        async () => {
            calls++;
        },
        async (request) => {
            equal((await request(undefined, 'POST')).status, 405);
            equal((await request(undefined, 'DELETE')).status, 405);
            equal(
                (await request(undefined, 'GET', { Origin: 'https://untrusted.example' })).status,
                403,
            );
            equal((await request(undefined, 'GET', { Host: 'untrusted.example' })).status, 403);
            equal((await request(undefined, 'GET', { 'X-Spotify-Relay': '' })).status, 403);
            equal((await request(undefined, 'GET', { Authorization: '' })).status, 401);
            equal((await request('/spotify-read//untrusted.example/v1/me')).status, 400);
            equal((await request('/spotify-read/v1/not-allowed')).status, 400);
            equal(
                (await request('/spotify-read/v1/me?redirect=https://untrusted.example')).status,
                400,
            );
            equal(calls, 0);
        },
    );
});

test('relay retries transient read failures with bounded backoff but never follows redirects', async () => {
    let calls = 0;
    await withRelay(
        async () => ({ status: ++calls <= 2 ? 503 : 200, headers: {}, body: '{}' }),
        async (request, sleeps) => {
            equal((await request()).status, 200);
            equal(calls, 3);
            equal(sleeps, [2000, 4000]);
        },
    );
    await withRelay(
        async () => ({ status: 302, headers: { location: 'https://untrusted.example' }, body: '' }),
        async (request) => {
            equal((await request()).status, 502);
        },
    );
});

test('relay network failures produce sanitized errors', async () => {
    await withRelay(
        async () => {
            throw new Error('synthetic-test-token');
        },
        async (request) => {
            const response = await request();
            equal(response.status, 502);
            equal(response.body.includes('synthetic-test-token'), false);
        },
    );
});

test('browser writes remain direct and foreign pagination cannot receive credentials', async () => {
    const app = appFixture();
    await app.api('/me/library', { method: 'PUT', body: JSON.stringify({ uris: [] }) });
    equal(app.calls[0], ['https://api.spotify.com/v1/me/library', 'PUT']);
    await rejects(app.api('https://untrusted.example/v1/me'), /destination refused/);
    equal(app.calls.length, 1);
});

test('relay stops after bounded retries on persistent server errors', async () => {
    let calls = 0;
    await withRelay(
        async () => {
            calls++;
            return { status: 503, headers: {}, body: '{}' };
        },
        async (request) => {
            equal((await request()).status, 503);
            equal(calls, 3);
        },
    );
});

test('quota reason is preserved without exposing arbitrary response data', async () => {
    const f = queueFixture();
    await rejects(
        f.queue(async () => ({
            ...limited('32923'),
            clone: () => ({ json: async () => ({ error: { reason: 'QUOTA_EXCEEDED' } }) }),
        })),
        /QUOTA_EXCEEDED/,
    );
});

test('recording a verified cooldown invalidates an existing preview', async () => {
    const app = appFixture();
    await app.scan();
    const reads = app.calls.length;
    app.element('#retryTime').value = '2099-01-01T12:00';
    app.element('#recordCooldown').onclick();
    await app.execute();
    await app.scan();
    equal(app.calls.length, reads);
    equal(app.element('#execute').disabled, true);
    equal(app.element('#preview').hidden, true);
});

test('saved cooldown prevents startup reads and expires without automatic traffic', async () => {
    const app = appFixture(200, [true, false], Date.now() + 60000);
    await app.init();
    await app.scan();
    equal(app.calls.length, 0);
    equal(app.element('#scan').disabled, true);
    equal(app.element('#cooldownStatus').textContent.includes('no request sent'), true);
    equal(app.element('#account').textContent, '');
    equal(app.element('#account').hidden, true);
    equal(app.element('#accountLabel').textContent.includes('account not checked'), true);
    app.advance(61000);
    equal(app.element('#scan').disabled, false);
    equal(app.element('#cooldownStatus').hidden, true);
    equal(app.calls.length, 0);
});

test('fresh playlist version precedes pages and unchanged contents need only one check', async () => {
    const calls = [];
    const inspect = spotify.createPlaylistCheckpoints();
    const request = async (url) => {
        calls.push(url);
        return url.includes('/items?')
            ? { items: [{ item: { uri: 'a' } }], total: 1, next: null }
            : { snapshot_id: 'v1' };
    };
    await inspect('one', request);
    equal(calls.length, 3);
    equal(calls[0].includes('snapshot_id'), true);
    equal(calls[1].includes('/items?'), true);
    equal(calls[2].includes('snapshot_id'), true);
    await inspect('one', request);
    equal(calls.length, 4);
    equal(calls[3].includes('snapshot_id'), true);
});

test('availability relay probe makes one upstream attempt even for a server error', async () => {
    let calls = 0;
    await withRelay(
        async () => {
            calls++;
            return { status: 503, headers: {}, body: '{}' };
        },
        async (request) => {
            const result = await request(undefined, 'GET', { 'X-Spotify-Read-Probe': '1' });
            equal(result.status, 503);
            equal(result.headers['x-spotify-upstream-requests'], '1');
            equal(calls, 1);
        },
    );
});

test('deliberate unknown-cooldown check recovers only after a successful read', async () => {
    const f = queueFixture();
    await rejects(
        f.queue(async () => limited(null)),
        { status: 429 },
    );
    let calls = 0;
    const check = async () => {
        calls++;
        return { status: 200, ok: true };
    };
    await rejects(f.queue.probeUnknown(check), { status: 429 });
    equal(calls, 0);
    f.advance(30000);
    await f.queue.probeUnknown(async () => ({ status: 401, ok: false }));
    equal(f.queue.cooldownState().unknown, true);
    await f.queue.probeUnknown(check);
    equal(calls, 1);
    equal(f.reload().cooldownState().paused, false);
});

test('availability check never retries a 429 or bypasses a known future deadline', async () => {
    const f = queueFixture();
    await rejects(
        f.queue(async () => limited(null)),
        { status: 429 },
    );
    f.advance(30000);
    let calls = 0;
    const check = async () => {
        calls++;
        return limited('2');
    };
    await rejects(f.queue.probeUnknown(check), { status: 429 });
    equal(calls, 1);
    equal(f.queue.cooldownState().unknown, false);
    await rejects(f.queue(check), { status: 429 });
    equal(calls, 1);
    equal(f.sleeps, []);
});

test('failed availability transport leaves unknown cooldown intact', async () => {
    const f = queueFixture();
    await rejects(
        f.queue(async () => limited(null)),
        { status: 429 },
    );
    f.advance(30000);
    await rejects(
        f.queue.probeUnknown(async () => {
            throw new Error('offline');
        }),
        /offline/,
    );
    equal(f.reload().cooldownState().unknown, true);
});

test('unknown saved wait has one read-only recovery and still requires a complete preview', async () => {
    const app = appFixture(200, [true, false], { unknown: true, until: 0 });
    app.refreshPauseUI();
    equal(app.element('#checkAvailability').hidden, false);
    await Promise.all([
        app.element('#checkAvailability').onclick(),
        app.element('#checkAvailability').onclick(),
    ]);
    equal(app.calls, [['/spotify-read/v1/me/playlists?limit=1', 'GET']]);
    equal(app.element('#scan').disabled, false);
    equal(app.element('#execute').disabled, true);
    await app.execute();
    equal(app.calls.length, 1);
    await rejects(app.api('/me/library', { method: 'PUT' }, true), /read-only/);
});

test('Spotify user-playlist next links stay scoped to the authenticated playlist list', async () => {
    await withRelay(
        async (url) => {
            equal(url.pathname, '/v1/me/playlists');
            equal(url.searchParams.get('offset'), '50');
            equal(url.searchParams.get('limit'), '50');
            return { status: 200, headers: {}, body: '{"items":[],"next":null}' };
        },
        async (request) => {
            const response = await request(
                '/spotify-read/v1/users/synthetic-user/playlists?offset=50&limit=50',
            );
            equal(response.status, 200);
        },
    );
    await rejects(
        async () => spotifyReadTarget('https://foreign.example/v1/users/synthetic/playlists'),
        /Unsupported/,
    );
    await rejects(async () => spotifyReadTarget('/v1/users/synthetic'), /Unsupported/);
});

test('relay distinguishes network permissions from quota without revealing raw errors', async () => {
    await withRelay(
        async () => {
            throw Object.assign(new Error('synthetic-test-token private details'), {
                code: 'EACCES',
            });
        },
        async (request) => {
            const response = await request();
            equal(response.status, 502);
            equal(response.body.includes('blocked from connecting'), true);
            equal(response.body.includes('synthetic-test-token'), false);
            equal(response.body.includes('private details'), false);
        },
    );
});

test('changed playlist retries once with fresh pages and preserves duplicate occurrences', async () => {
    let metadata = 0;
    let pages = 0;
    let changes = 0;
    const stored = new Map();
    const inspect = spotify.createPlaylistCheckpoints({
        load: (id) => stored.get(id),
        save: (id, value) => stored.set(id, structuredClone(value)),
    });
    const request = async (url) => {
        if (url.includes('fields=')) return { snapshot_id: ++metadata === 1 ? 'old' : 'new' };
        pages++;
        return {
            items:
                pages === 1
                    ? [{ item: { uri: 'old' } }]
                    : [{ item: { uri: 'new' } }, { item: { uri: 'new' } }],
            total: pages === 1 ? 1 : 2,
            next: null,
        };
    };
    const rows = await inspect('p', request, () => changes++);
    equal(rows.map(spotify.itemUri), ['new', 'new']);
    equal(pages, 2);
    equal(changes, 1);
    equal(stored.get('p').snapshot, 'new');
    const resumed = await spotify.createPlaylistCheckpoints({ load: (id) => stored.get(id) })(
        'p',
        request,
    );
    equal(resumed.map(spotify.itemUri), ['new', 'new']);
    equal(pages, 2);
});

test('changing page total restarts only after a verified version change', async () => {
    let metadata = 0;
    let pages = 0;
    const rows = await spotify.createPlaylistCheckpoints()('p', async (url) => {
        if (url.includes('fields=')) return { snapshot_id: ++metadata === 1 ? 'old' : 'new' };
        pages++;
        if (pages === 1) return {
            items: [{ item: { uri: 'old' } }],
            total: 2,
            next: `${spotify.API_BASE}/playlists/p/items?limit=50&offset=1`,
        };
        return { items: [{ item: { uri: 'new' } }], total: 1, next: null };
    });
    equal(rows.map(spotify.itemUri), ['new']);
    equal(pages, 3);
});

test('persistently changing playlist stays unresolved while other playlists finish', async () => {
    const app = appFixture();
    let snapshots = 0;
    app.setFetch(async (url, options) => {
        if (url.includes('/playlists/p1?fields='))
            return {
                status: 200,
                ok: true,
                headers: { get: () => null },
                json: async () => ({ snapshot_id: String(++snapshots) }),
            };
        return app.originalFetch(url, options);
    });
    await app.scan();
    equal(snapshots, 4);
    equal(
        app.calls.some(([url]) => url.includes('/playlists/p2/items')),
        true,
    );
    equal(app.element('#preview').hidden, false);
    equal(app.element('#execute').disabled, true);
    equal(app.element('#status').textContent.includes('unresolved'), true);
    await app.execute();
    equal(
        app.calls.every(([, method]) => method === 'GET'),
        true,
    );
});

function indexedDBFixture({ failCommit = false, failOpen = false, holdCommit = false } = {}) {
    let records = new Map();
    const pending = [];
    const copy = (value) => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
    const database = {
        close() {},
        createObjectStore() {},
        transaction() {
            const staged = new Map(records);
            let aborted = false;
            const tx = {
                abort() {
                    aborted = true;
                    queueMicrotask(() => tx.onabort?.());
                },
                objectStore: () => ({
                    get(key) {
                        const request = {};
                        queueMicrotask(() => {
                            request.result = copy(records.get(key));
                            request.onsuccess?.();
                        });
                        return request;
                    },
                    put: (value, key) => staged.set(key, copy(value)),
                    delete: (key) => staged.delete(key),
                    openCursor() {
                        const request = {};
                        const keys = [...staged.keys()];
                        function next() {
                            queueMicrotask(() => {
                                const key = keys.shift();
                                request.result = key === undefined ? null : {
                                    key,
                                    delete: () => staged.delete(key),
                                    continue: next,
                                };
                                request.onsuccess?.();
                            });
                        }
                        next();
                        return request;
                    },
                }),
            };
            const commit = () => {
                if (aborted) return;
                if (failCommit) tx.onabort?.();
                else {
                    records = staged;
                    tx.oncomplete?.();
                }
            };
            if (holdCommit) pending.push(commit);
            else setImmediate(commit);
            return tx;
        },
    };
    return {
        indexedDB: {
            open() {
                const request = {};
                queueMicrotask(() => {
                    if (failOpen) request.onerror?.();
                    else {
                        request.result = database;
                        request.onsuccess?.();
                    }
                });
                return request;
            },
        },
        commit: () => pending.splice(0).forEach((commit) => commit()),
    };
}

function sessionFixture() {
    const values = new Map();
    return {
        getItem: (key) => values.get(key) ?? null,
        setItem: (key, value) => values.set(key, value),
        removeItem: (key) => values.delete(key),
    };
}

test('durable checkpoint waits for commit and survives a new store and empty session', async () => {
    const fixture = indexedDBFixture({ holdCommit: true });
    const store = createPreviewStore(fixture);
    let settled = false;
    const save = store.save('app:account:p', { rows: ['a', 'a', 'b'] }).then(() => {
        settled = true;
    });
    await new Promise(setImmediate);
    equal(settled, false);
    fixture.commit();
    await save;
    const reloaded = createPreviewStore({ ...fixture, sessionStorage: sessionFixture() });
    const loaded = reloaded.load('app:account:p');
    await new Promise(setImmediate);
    fixture.commit();
    equal(await loaded, { rows: ['a', 'a', 'b'] });
});

test('database abort falls back visibly to session storage without claiming durability', async () => {
    const fixture = indexedDBFixture({ failCommit: true });
    const sessionStorage = sessionFixture();
    const status = [];
    const store = createPreviewStore({ ...fixture, sessionStorage, onStatus: (text) => status.push(text) });
    await store.save('key', { complete: false, rows: ['a', 'a'] });
    equal(status[status.length - 1].startsWith('Session storage only'), true);
    equal(await store.load('key'), { complete: false, rows: ['a', 'a'] });
    equal(status.some((text) => text.includes('including after tab close')), false);
});

test('unavailable stores report memory fallback and do not lose same-tab checkpoint reuse', async () => {
    const status = [];
    const storageError = () => {
        throw new Error('private storage detail');
    };
    const store = createPreviewStore({
        indexedDB: undefined,
        sessionStorage: { getItem: storageError, setItem: storageError },
        onStatus: (text) => status.push(text),
    });
    const inspect = spotify.createPlaylistCheckpoints({ load: store.load, save: store.save });
    let pages = 0;
    const request = async (url) => {
        if (url.includes('fields=')) return { snapshot_id: 'v' };
        pages++;
        return { items: [{ item: { uri: 'a' } }], total: 1, next: null };
    };
    await inspect('p', request);
    await inspect('p', request);
    equal(pages, 1);
    equal(status[status.length - 1].startsWith('Memory only'), true);
    equal(status.some((text) => text.includes('private storage detail')), false);
});

test('session checkpoints are promoted and persistent data remains account and app scoped', async () => {
    const fixture = indexedDBFixture();
    const sessionStorage = sessionFixture();
    sessionStorage.setItem('app1:account1:p', JSON.stringify({ rows: ['old', 'old'] }));
    const store = createPreviewStore({ ...fixture, sessionStorage });
    equal(await store.load('app1:account1:p'), { rows: ['old', 'old'] });
    equal(sessionStorage.getItem('app1:account1:p'), null);
    equal(await store.load('app1:account2:p'), null);
    equal(await store.load('app2:account1:p'), null);
    await store.save('app2:account1:p', { rows: ['other'] });
    await store.clear('app1:');
    equal(await store.load('app1:account1:p'), null);
    equal(await store.load('app2:account1:p'), { rows: ['other'] });
});

test('blocked database opening is bounded and falls back without waiting on Spotify', async () => {
    const status = [];
    const store = createPreviewStore({
        indexedDB: { open: () => ({}) },
        sessionStorage: sessionFixture(),
        timeout: 5,
        onStatus: (text) => status.push(text),
    });
    await store.save('key', { rows: [] });
    equal(status[status.length - 1].startsWith('Session storage only'), true);
});

test('supplied Tape B links produce a read-only preview and expose resume progress', async () => {
    const sourceId = '5DdmY05GZLzvkvbAHrUVYv';
    const destinationId = '3xm40MKtw5Xu7FeBmruQWZ';
    const app = appFixture();
    app.element('#source').value = `https://open.spotify.com/track/${sourceId}?si=05870a053443435e`;
    app.element('#destination').value = `https://open.spotify.com/track/${destinationId}?si=b1368c5afb8e44a0`;
    app.setFetch(async (url, options) => {
        const result = await app.originalFetch(url, options);
        if (url.includes('/items?')) result.json = async () => ({
            items: [sourceId, sourceId, destinationId].map((id) => ({ item: { uri: spotify.trackUri(id) } })),
            total: 3,
            next: null,
        });
        return result;
    });
    await app.scan();
    equal(app.element('#execute').disabled, false);
    equal(app.element('#targetCount').textContent, 2);
    equal(app.element('#sourceName').textContent.includes(sourceId), true);
    equal(app.element('#destinationName').textContent.includes(destinationId), true);
    equal(app.element('#scanProgress').textContent.includes('2 pages fetched'), true);
    await app.scan();
    equal(app.element('#scanProgress').textContent.includes('2 reused'), true);
    equal(app.element('#scanProgress').textContent.includes('0 pages fetched'), true);
    equal(app.calls.some(([url]) => url.endsWith(`/tracks/${sourceId}`)), true);
    equal(app.calls.some(([url]) => url.endsWith(`/tracks/${destinationId}`)), true);
    equal(app.calls.every(([, method]) => method === 'GET'), true);
});

test('scan after cooldown checks account identity before caching and fails closed if absent', async () => {
    const app = appFixture(200, [true, false], Date.now() + 60000);
    await app.init();
    app.advance(61000);
    app.setFetch(async (url, options) => {
        const result = await app.originalFetch(url, options);
        if (url.endsWith('/v1/me')) result.json = async () => ({});
        return result;
    });
    await app.scan();
    equal(app.calls.length, 1);
    equal(app.calls[0][0].endsWith('/v1/me'), true);
    equal(app.element('#execute').disabled, true);
    equal(app.element('#status').textContent.includes('account identity'), true);
});

test('stop keeps the current successful page and resume revalidates before continuing', async () => {
    const app = appFixture();
    let stopped = false;
    app.setFetch(async (url, options) => {
        const result = await app.originalFetch(url, options);
        if (url.includes('/playlists/p1/items?') && !stopped) {
            stopped = true;
            app.element('#stopScan').onclick();
        }
        return result;
    });
    await app.scan();
    equal(app.element('#execute').disabled, true);
    equal(app.calls.some(([url]) => url.includes('/playlists/p2/')), false);
    const pageReads = app.calls.filter(([url]) => url.includes('/playlists/p1/items?')).length;
    await app.scan();
    equal(app.element('#execute').disabled, false);
    equal(app.calls.filter(([url]) => url.includes('/playlists/p1/items?')).length, pageReads);
    equal(app.element('#scanProgress').textContent.includes('1 resumed'), true);
    equal(app.calls.every(([, method]) => method === 'GET'), true);
});

test('581-playlist fixture resumes after reload and discovers a changed formerly negative playlist', async () => {
    const stored = new Map();
    const source = 'spotify:track:5DdmY05GZLzvkvbAHrUVYv';
    const destination = 'spotify:track:3xm40MKtw5Xu7FeBmruQWZ';
    let retry = false;
    const calls = [];
    const events = [];
    const options = {
        load: async (id) => stored.get(id),
        save: async (id, value) => stored.set(id, JSON.parse(JSON.stringify(value))),
        onProgress: (event) => events.push(event),
    };
    const request = async (url) => {
        calls.push(url);
        const id = new URL(url).pathname.split('/')[3];
        if (url.includes('fields=')) return { snapshot_id: retry && id === 'p7' ? 'v2' : 'v1' };
        if (id === 'p400') {
            if (!url.includes('offset=')) return {
                items: [source, source].map((uri) => ({ item: { uri } })),
                total: 3,
                next: `${spotify.API_BASE}/playlists/p400/items?limit=50&offset=2`,
            };
            if (!retry) throw new Error('Synthetic timeout');
            return { items: [{ item: { uri: destination } }], total: 3, next: null };
        }
        const uris = id === 'p7' && !retry ? [destination] : [source, source, destination];
        return { items: uris.map((uri) => ({ item: { uri } })), total: uris.length, next: null };
    };
    const first = spotify.createPlaylistCheckpoints(options);
    await rejects((async () => {
        for (let i = 0; i < 581; i++) await first(`p${i}`, request);
    })(), /Synthetic timeout/);
    equal(stored.get('p400').rows.length, 2);
    equal(stored.get('p400').complete, false);
    retry = true;
    calls.length = 0;
    events.length = 0;
    const afterReload = spotify.createPlaylistCheckpoints(options);
    const contents = new Map();
    for (let i = 0; i < 581; i++) contents.set(`p${i}`, await afterReload(`p${i}`, request));
    equal(events.filter((event) => event.type === 'reused').length, 399);
    equal(events.filter((event) => event.type === 'resumed').length, 1);
    equal(events.filter((event) => event.type === 'changed').length, 1);
    equal(events.filter((event) => event.type === 'page').length, 182);
    equal(calls.length, 945);
    const targets = spotify.findTargets([{ id: 'p7' }, { id: 'p400' }], contents, [{ sourceUri: source, destinationUri: destination }]);
    equal(targets.map((target) => target.sourceCounts[source]), [2, 2]);
    equal(targets.map((target) => target.destinationCounts[destination]), [1, 1]);
});

function savedPreviewFixture(records) {
    return {
        createPreviewStore: () => ({
            load: async (key) => records.has(key) ? JSON.parse(JSON.stringify(records.get(key))) : null,
            save: async (key, value) => records.set(key, JSON.parse(JSON.stringify(value))),
        }),
    };
}

test('immutable account identity is used while legacy profile checkpoints are promoted', async () => {
    const saved = new Map([['spotify_preview:synthetic-client:legacy-profile:p1', {
        snapshot: 'v1',
        rows: [{ item: { uri: 'spotify:track:' + 'a'.repeat(22) } }],
        seen: [`${spotify.API_BASE}/playlists/p1/items?limit=50`],
        next: null,
        total: 1,
        complete: true,
    }]]);
    const app = appFixture(200, [true, false], 0, savedPreviewFixture(saved));
    app.setFetch(async (url, options) => {
        const result = await app.originalFetch(url, options);
        if (url.endsWith('/v1/me')) result.json = async () => ({ id: 'legacy-profile', account_id: 'stable-account' });
        return result;
    });
    await app.scan();
    equal(app.element('#execute').disabled, false);
    equal(saved.has('spotify_preview:synthetic-client:stable-account:p1'), true);
    equal(app.calls.some(([url]) => url.includes('/playlists/p1/items?')), false);
    equal(app.element('#scanProgress').textContent.includes('1 reused'), true);
});

test('saved draft restores inputs after reopen without restoring migration approval', async () => {
    const draft = {
        version: 1,
        kind: 'track',
        source: 'spotify:track:5DdmY05GZLzvkvbAHrUVYv',
        destination: 'spotify:track:3xm40MKtw5Xu7FeBmruQWZ',
    };
    const saved = new Map([['spotify_preview:synthetic-client:synthetic-account:draft', draft]]);
    const app = appFixture(200, [true, false], 0, savedPreviewFixture(saved));
    app.element('#source').value = '';
    app.element('#destination').value = '';
    await app.init();
    equal(app.element('#source').value, draft.source);
    equal(app.element('#destination').value, draft.destination);
    equal(app.element('#scan').textContent, 'Resume preview');
    equal(app.element('#preview').hidden, true);
    equal(app.element('#execute').disabled, true);
    equal(app.calls.length, 1);
    await app.execute();
    equal(app.calls.length, 1);
});

test('editing the selected mapping invalidates an earlier complete preview', async () => {
    const app = appFixture();
    await app.scan();
    const reads = app.calls.length;
    app.element('#destination').value = 'c'.repeat(22);
    app.element('#destination').oninput();
    equal(app.element('#execute').disabled, true);
    equal(app.element('#preview').hidden, true);
    await app.execute();
    equal(app.calls.length, reads);
});

test('saved draft survives a paused startup and resumes after the cooldown expires', async () => {
    const draft = {
        version: 1,
        kind: 'track',
        source: 'spotify:track:5DdmY05GZLzvkvbAHrUVYv',
        destination: 'spotify:track:3xm40MKtw5Xu7FeBmruQWZ',
    };
    const key = 'spotify_preview:synthetic-client:synthetic-account:draft';
    const saved = new Map([[key, draft]]);
    const app = appFixture(200, [true, false], Date.now() + 60000, savedPreviewFixture(saved));
    app.element('#source').value = '';
    app.element('#destination').value = '';
    await app.init();
    equal(app.calls.length, 0);
    app.advance(61000);
    await app.scan();
    equal(app.element('#execute').disabled, false);
    equal(app.element('#source').value, draft.source);
    equal(app.element('#destination').value, draft.destination);
    equal(saved.get(key).source, draft.source);
    equal(saved.get(key).destination, draft.destination);
    equal(saved.get(key).kind, draft.kind);
    equal(saved.get(key).version, draft.version);
    equal(app.calls.every(([, method]) => method === 'GET'), true);
});

test('cached and returned pagination cannot read a different playlist or foreign host', async () => {
    for (const next of [
        'https://foreign.invalid/v1/playlists/p/items?offset=1',
        `${spotify.API_BASE}/playlists/other/items?offset=1`,
    ]) {
        const calls = [];
        const saved = {
            snapshot: 'v',
            rows: [{ item: { uri: 'stale' } }],
            seen: [`${spotify.API_BASE}/playlists/p/items?limit=50`],
            total: 2,
            next,
            complete: false,
        };
        const inspect = spotify.createPlaylistCheckpoints({ load: async () => saved });
        await rejects(inspect('p', async (url) => {
            calls.push(url);
            return url.includes('fields=') ? { snapshot_id: 'v' } : {
                items: [{ item: { uri: 'fresh' } }], total: 2, next,
            };
        }), /pagination/);
        equal(calls.includes(next), false);
        equal(calls.length, 2);
    }
});

let failures = 0;

test('album list parsing ignores headings and follow annotations, and preserves Unicode names', () => {
    const input = '\uFEFF# December — Albums\nNew Releases\nFollow artist — Link\n' +
        '• Bjo\u0308rk [Following] — Vespertine\uFFFD\r\n2. Artist - Name — An EP (Follow artist)\n' +
        'Zero liked tracks, artist followed — 1\nArtist A & Artist B — Collaboration\u2060\uFFFD · You follow Artist B';
    equal(parseAlbumList(input), [
        { artist: 'Bjo\u0308rk', album: 'Vespertine' },
        { artist: 'Artist - Name', album: 'An EP' },
        { artist: 'Artist A & Artist B', album: 'Collaboration' },
    ]);
    const id = 'p'.repeat(22);
    equal(parseImportPlaylist(`https://open.spotify.com/playlist/${id}?si=xyz`), id);
    throws(() => parseImportPlaylist(`https://open.spotify.com/album/${id}`), /playlist link/);
});

test('the Spotify relay allows only album search in the search endpoint', async () => {
    equal(spotifyReadTarget('/v1/search?q=artist%3AA&type=album&offset=10').pathname, '/v1/search');
    for (const query of ['q=album&type=track', 'q=album&type=album&type=track', 'type=album', 'q=A&type=album&uris=x'])
        await rejects(async () => spotifyReadTarget(`/v1/search?${query}`), /Unsupported/);
    await rejects(async () => spotifyReadTarget('/v1/me?q=secret'), /Unsupported/);
});

test('album import verifies search results, paginates, batches, and resumes without duplicate writes', async () => {
    const playlistId = 'p'.repeat(22);
    const release = (key, name, artist = 'Artist') => ({
        id: key.repeat(22), name, artists: [{ name: artist }], album_type: 'single',
    });
    const track = (number) => ({
        uri: `spotify:track:${String(number).padStart(22, '0')}`,
        name: `Track ${number}`, track_number: number, disc_number: 1,
    });
    const original = track(0);
    const items = Array.from({ length: 101 }, (_, n) => track(n + 1));
    const unavailable = { ...track(102), is_playable: false };
    const writes = [];
    const rows = [];
    let version = 0;
    let failSecondBatch = true;
    let savedId;
    const request = async (url, options) => {
        const target = new URL(url.replace(/^\/(?!v1\/)/, '/v1/'), spotify.API_BASE);
        if (options?.method === 'POST') {
            const body = JSON.parse(options.body);
            writes.push({ path: target.pathname, body });
            if (target.pathname === '/v1/me/playlists') return { id: playlistId };
            equal(target.pathname, `/v1/playlists/${playlistId}/items`);
            if (failSecondBatch && body.uris.length < 100) throw new Error('Synthetic failed batch');
            rows.push(...body.uris.map((uri) => ({ item: { uri } })));
            version++;
            return { snapshot_id: String(version) };
        }
        const query = target.searchParams.get('q') || '';
        const offset = target.searchParams.has('offset');
        const page = (items, next = null) => ({ items, next });
        if (query.includes('"First"')) {
            if (!offset) return { albums: page([release('z', 'First', 'Wrong Artist')],
                `${target.href}&offset=10`) };
            return { albums: page([release('a', 'First'), release('y', 'First Deluxe')]) };
        }
        if (query.includes('"Second"')) {
            const correct = { ...release('b', 'Second'), artists: [{ name: 'Artist' }, { name: 'Guest' }] };
            return { albums: page(query.includes('artist:"Artist"')
                ? [release('x', 'Second'), correct]
                : []) };
        }
        if (query.includes('"Various Editions"'))
            return { albums: page([release('c', 'Various Editions'), release('d', 'Various Editions')]) };
        if (query) return { albums: page([]) };
        if (target.pathname.includes(release('a', 'First').id))
            return offset ? page([original, ...items.slice(49)]) :
                page(items.slice(0, 49), `${target.href}&offset=49`);
        if (target.pathname.includes(release('b', 'Second').id)) return page([
            { ...track(103), linked_from: items[50] }, unavailable,
        ]);
        if (target.pathname === `/v1/playlists/${playlistId}/items`) {
            const start = Number(target.searchParams.get('offset') ?? 0);
            return {
                items: rows.slice(start, start + 50), total: rows.length,
                next: start + 50 < rows.length
                    ? `${spotify.API_BASE}/playlists/${playlistId}/items?limit=50&offset=${start + 50}`
                    : null,
            };
        }
        if (target.pathname === `/v1/playlists/${playlistId}`) return { snapshot_id: String(version) };
        throw new Error(`Unexpected request ${url}`);
    };

    const input = 'Artist — First\nArtist — Various Editions\nArtist & Guest — Second\nArtist — Missing';
    const preview = await previewAlbumImport(input, null, request);
    equal(writes.length, 0);
    equal(preview.releases.map((row) => row.matches.length), [1, 2, 1, 0]);
    equal(preview.total, 104);
    equal(preview.unavailable, 1);
    equal(preview.additions.map(({ uri }) => uri), [original, ...items].map(({ uri }) => uri));
    await rejects(() => applyAlbumImport(preview, request, (id) => { savedId = id; }), /failed batch/);
    equal(savedId, playlistId);
    equal(writes[0].body, { name: '2026 — Unexplored Albums', public: false });
    equal(writes.slice(1).map(({ body }) => body.uris.length), [100, 2]);

    const resumed = await previewAlbumImport(input, savedId, request);
    equal(resumed.additions.length, 2);
    version++;
    await rejects(() => applyAlbumImport(resumed, request), /destination changed/);
    equal(writes.length, 3);
    failSecondBatch = false;
    const fresh = await previewAlbumImport(input, savedId, request);
    equal(await applyAlbumImport(fresh, request), 2);
    equal((await previewAlbumImport(input, savedId, request)).additions.length, 0);
    equal(rows.map(({ item }) => item.uri), preview.additions.map(({ uri }) => uri));
});

test('Jon Connor review separates relinks, duplicates, missing and conflicting releases', () => {
    const { snapshot, tracks, artist } = jonConnorDemo();
    const report = reviewArtist(snapshot, tracks, artist);
    equal(
        report.rows.map((row) => row.status),
        [
            'Recording candidate',
            'Relinked or unresolved ID',
            'Conflicting evidence',
            'Multiple candidates',
            'No candidate',
            'Same ID observed',
        ],
    );
    equal(
        report.rows[0].placements.map(({ source, position }) => [source, position]),
        [
            ['liked', 0],
            ['demo', 0],
            ['demo', 2],
        ],
    );
    equal(report.rows[1].placements[0].returnedId, tracks[1].id);
    equal(report.rows[1].id, snapshot.occurrences[1].original_id);
    equal(report.rows[2].candidates[0].conflicts, ['explicit']);
    equal(report.rows[3].candidates.length, 2);
    equal(report.rows[5].placements.length, 1);
});

test('offline inventory keeps partial coverage visible and excludes unrelated and local rows', () => {
    const { snapshot } = jonConnorDemo();
    snapshot.liked_exported = false;
    snapshot.playlists[0].exported = false;
    snapshot.occurrences[0].artists = ['John Connor'];
    snapshot.occurrences[1].is_local = true;
    snapshot.occurrences[2].missing = true;
    snapshot.occurrences[3].artists = ['Guest', 'Jon Connor'];
    snapshot.account_id = 'private';
    const report = reviewArtist(snapshot, [], '  JON   Connor ');
    equal(report.incomplete, ['liked', 'demo']);
    equal(report.unidentified, 1);
    equal(report.excludedLocal, 1);
    equal(report.rows.flatMap((row) => row.placements).length, 5);
    equal(JSON.stringify(report).includes('private'), false);
    snapshot.occurrences.push(snapshot.occurrences[0]);
    throws(() => reviewArtist(snapshot, [], 'Jon Connor'), /Duplicate/);
});

test('a single audit surfaces coexisting IDs and relinks without assuming a direction', () => {
    const { snapshot, artist } = jonConnorDemo();
    snapshot.playlists[0].metadata.items = { total: 4 };
    const result = reviewArtist(snapshot, [], artist);
    equal(result.comparison, 'Within saved audit');
    equal(result.incomplete, ['demo']);
    const [old, relink, , , , other] = result.rows;
    equal(old.candidates[0].track.id, other.id);
    equal(other.candidates[0].track.id, old.id);
    equal(relink.candidates[0].track.id, relink.placements[0].returnedId);
    equal(relink.status, 'Relinked or unresolved ID');
});

test('one title cannot override version, artist, availability or missing evidence', () => {
    const { snapshot, tracks, artist } = jonConnorDemo();
    const track = structuredClone(tracks[0]);
    track.artists[0].id = 'Z'.repeat(22);
    track.duration_ms += 3001;
    track.is_playable = false;
    track.name += ' (Live)';
    const first = () => reviewArtist(snapshot, [track], artist).rows[0];
    equal(first().candidates[0].conflicts, ['title', 'artist IDs', 'duration', 'playability']);
    Object.assign(track, tracks[0], { external_ids: undefined });
    equal(first().status, 'Missing evidence');
    throws(() => reviewArtist(snapshot, [track, tracks[0]], artist), /Conflicting/);
    snapshot.occurrences[5].title = 'Different';
    equal(first().status, 'Inconsistent observations');
});

test('240 synthetic likes and three playlists preserve all copies and block removals on a missed add', async () => {
    const pairs = Array.from({ length: 240 }, (_, i) => ({
        sourceUri: spotify.trackUri(String(i).padStart(22, '0')),
        destinationUri: spotify.trackUri(String(i + 500).padStart(22, '0')),
    }));
    for (const loseCopy of [true, false]) {
        const likes = new Set(pairs.map((pair) => pair.sourceUri));
        const playlists = ['a', 'b', 'c'].map((id) => ({ id }));
        const contents = new Map();
        for (const [i, { id }] of playlists.entries()) {
            const group = pairs.slice(i * 80, (i + 1) * 80);
            contents.set(id, [
                ...group.map((pair) => pair.sourceUri),
                ...Array(25).fill(group[0].sourceUri),
                group[0].destinationUri,
            ]);
        }
        const inspect = async (id) => ({
            rows: contents.get(id).map((uri) => ({ item: { uri } })),
            total: contents.get(id).length,
            snapshotId: 'fixture',
        });
        const rows = new Map();
        for (const { id } of playlists) rows.set(id, (await inspect(id)).rows);
        const targets = spotify.findTargets(playlists, rows, pairs);
        const membership = async (uris) =>
            Object.fromEntries(uris.map((uri) => [uri, likes.has(uri)]));
        const liked = findLibraryTarget(pairs, await membership([...likes]));
        let removals = 0;
        const api = async (path, { method, body }) => {
            const { uris, items } = JSON.parse(body);
            if (method === 'DELETE') removals++;
            if (path === '/me/library') {
                equal(uris.length <= 40, true);
                for (const uri of uris) method === 'PUT' ? likes.add(uri) : likes.delete(uri);
                return;
            }
            const id = path.split('/')[2];
            if (method === 'POST') {
                equal(uris.length <= 100, true);
                contents.get(id).push(...uris);
                if (loseCopy && id === 'c' && uris.length < 100) contents.get(id).pop();
            } else {
                const removed = new Set(items.map((item) => item.uri));
                contents.set(
                    id,
                    contents.get(id).filter((uri) => !removed.has(uri)),
                );
            }
        };
        let prepared;
        const outcome = await runSafeMigration(targets, pairs, api, inspect, async () => {
            prepared = await prepareLibraryMigration(liked, pairs, api, membership);
            equal(prepared.phase, 'prepared');
        });
        if (loseCopy) {
            equal(outcome.phase, 'verification-failed');
            equal(removals, 0);
            equal(likes.size, 480);
        } else {
            equal(outcome.phase, 'complete');
            equal((await finishLibraryMigration(prepared, api, membership)).phase, 'complete');
            equal(
                [...likes],
                pairs.map((pair) => pair.destinationUri),
            );
            for (const [i, { id }] of playlists.entries()) {
                equal(contents.get(id).length, 106);
                equal(
                    contents.get(id).filter((uri) => uri === pairs[80 * i].destinationUri).length,
                    27,
                );
            }
        }
    }
});

test('offline album review preserves local positions and conflicting version evidence', () => {
    const album = { name: 'Demo' };
    const local = {
        source: 'p',
        is_local: true,
        title: 'Song (Live)',
        artists: ['Singer'],
        raw: { item: { album } },
        duration_ms: 1000,
    };
    const snapshot = {
        playlists: [
            { exported: true, metadata: { id: 'p', snapshot_id: 'v1', items: { total: 2 } } },
        ],
        occurrences: [0, 1].map((position) => ({ ...local, position })),
    };
    const track = {
        id: 'a'.repeat(22),
        name: 'Song',
        artists: [{ name: 'Singer' }],
        album,
        is_playable: false,
        duration_ms: 6000,
    };
    const review = () => reviewArtist(snapshot, [track], '', ' demo ').rows;
    equal(
        review().map((row) => row.placements[0].position),
        [0, 1],
    );
    equal(review()[0].candidates[0].conflicts, ['title', 'duration', 'playability']);
    equal(review()[0].placements[0].snapshotId, 'v1');
    snapshot.occurrences.pop();
    equal(review()[0].status, 'Incomplete playlist evidence');
    track.album = { name: 'Other' };
    equal(review()[0].candidates, []);
});

test('private local rehearsal checks snapshots, duplicate additions, order and final readback', async () => {
    const local = 'spotify:local:Demo:Test:Song:10';
    const dest = 'spotify:track:' + 'a'.repeat(22);
    const state = (snapshotId, uris) => ({
        id: 'p',
        public: false,
        collaborative: false,
        snapshotId,
        uris,
        total: uris.length,
    });
    const start = state('one', [local, dest, local, local]);
    const plan = (current, positions = [0, 2]) =>
        spotify.rehearseLocalReplacement(start, current, positions, dest);
    for (const change of [
        { public: true },
        { collaborative: true },
        { total: 5 },
        { snapshotId: 'two' },
    ])
        throws(() => plan({ ...start, ...change }), /private playlist/);
    throws(() => plan(start, [0, 0]), /Invalid/);
    throws(() => plan(start, [1]), /Invalid/);
    const rehearsal = plan(start);
    equal(rehearsal.additions, [dest, dest]);
    throws(() => rehearsal.verifyAdd(state('two', [...start.uris, dest])), /verify/);
    throws(
        () => rehearsal.verifyAdd(state('two', [dest, local, local, local, dest, dest])),
        /verify/,
    );
    const removal = rehearsal.verifyAdd(state('two', [...start.uris, dest, dest]));
    equal(removal.positions, [2, 0]);
    equal(removal.snapshotId, 'two');
    throws(() => removal.verifyFinal(state('three', [dest, dest, dest])), /final/);
    equal(removal.verifyFinal(state('three', [dest, local, dest, dest])), true);
    await rejects(
        runSafeMigration([{ sourceUris: [local] }], [{ sourceUri: local, destinationUri: dest }]),
        /offline/,
    );
});

for (const [n, f] of tests) {
    try {
        await f();
        console.log(`PASS ${n}`);
    } catch (e) {
        failures++;
        console.error(`FAIL ${n}\n${e.stack || e}`);
    }
}
if (failures) process.exitCode = 1;
console.log(`${tests.length - failures}/${tests.length} tests passed.`);
