import {
    API_BASE,
    buildAuthorizationUrl,
    buildAlbumReplacements,
    collectPages,
    findLibraryTarget,
    findTargets,
    finishLibraryMigration,
    inspectFreshPlaylist,
    parseSpotifyInput,
    prepareLibraryMigration,
    createSpotifyQueue,
    createPlaylistCheckpoints,
    runSafeMigration,
    trackUri,
} from './spotify.js';
import { createPreviewStore } from './preview-store.js';
import { reviewCatalogHandoff } from './catalog-handoff.js';
import { clearRepairs, readRepairs, saveRepair } from './repair-journal.js';
import {
    applyAlbumImport,
    importPlaylistName,
    parseImportPlaylist,
    previewAlbumImport,
} from './album-import.js';

const scopes =
    'playlist-read-private playlist-read-collaborative playlist-modify-public playlist-modify-private user-library-read user-library-modify';

const scopeVersion = 'library-v1';

const redirectUri = `${location.origin}/`;

const state = {
    token: null,
    accountId: null,
    legacyAccountId: null,
    targets: [],
    libraryTarget: null,
    replacements: [],
    skipped: [],
};

let previewReady = false;
let scanning = false;
let importingAlbums = false;
let albumPreview;
let executing = false;
let pauseTimer;
let readAttempts = 0;
let writeAttempts = 0;
let pauseAfterRequest = false;
let checkingAvailability = false;
let resumeAvailable = false;
let stopRequested = false;
let progress;
let previewInspector;
let previewScope;
let previewEvidence;
let repairReceipt;
let savedRepairs = [];

function refreshPauseUI() {
    const wait = queueSpotifyRequest.cooldownState();
    const label = $('#cooldownStatus');
    label.hidden = !wait.paused;
    const activity = pauseAfterRequest ? 'no further request sent' : 'no request sent';
    label.textContent = wait.unknown
        ? `Paused: the saved retry time is unknown; ${activity}. Use Check Spotify availability for one read, or record a verified retry time below.`
        : wait.paused
          ? `Paused until ${new Date(wait.retryAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}; ${activity}. ${Math.ceil((wait.retryAt - Date.now()) / 1000)} seconds remaining. This is a saved deadline, not a new Spotify rejection.`
          : '';
    const spotifyBusy = scanning || executing || checkingAvailability || importingAlbums;
    $('#scan').disabled = wait.paused || spotifyBusy;
    $('#previewAlbums').disabled = wait.paused || spotifyBusy;
    $('#applyAlbums').disabled = wait.paused || spotifyBusy || !albumPreview?.additions.length;
    for (const selector of ['#albumList', '#albumTarget', '#albumFile']) {
        $(selector).disabled = importingAlbums;
    }
    $('#scan').textContent = wait.paused
        ? 'Paused'
        : resumeAvailable ? 'Resume preview' : 'Build preview';
    $('#stopScan').hidden = !scanning;
    $('#stopScan').disabled = stopRequested;
    $('#disconnect').disabled = spotifyBusy;
    for (const selector of [
        '#source',
        '#destination',
        '#playlistScope',
        'input[name=kind][value="track"]',
        'input[name=kind][value="album"]',
    ]) {
        $(selector).disabled = scanning || executing;
    }
    if (wait.paused) $('#execute').disabled = true;
    $('#checkAvailability').hidden = !wait.unknown;
    $('#checkAvailability').disabled =
        !state.token || spotifyBusy || wait.probeAt > Date.now();
    $('#checkAvailability').textContent = checkingAvailability
        ? 'Checking…'
        : wait.probeAt > Date.now()
          ? `Check available in ${Math.ceil((wait.probeAt - Date.now()) / 1000)} seconds`
          : 'Check Spotify availability';
    if (pauseTimer) globalThis.clearTimeout?.(pauseTimer);
    pauseTimer = wait.paused ? globalThis.setTimeout?.(refreshPauseUI, 1000) : null;
}

// Store only a cooldown timestamp, scoped to the configured app, never credentials.
function cooldownKey() {
    return `spotify_cooldown:${localStorage.getItem('spotify_client_id') || ''}`;
}

const queueSpotifyRequest = createSpotifyQueue({
    readCooldown: () => {
        try {
            return JSON.parse(localStorage.getItem(cooldownKey()) || '0');
        } catch {
            return 0;
        }
    },
    saveCooldown: (deadline) => {
        try {
            localStorage.setItem(cooldownKey(), JSON.stringify(deadline));
        } catch {}
        refreshPauseUI();
    },
    onWait: (delay, diagnostic) =>
        message(`${diagnostic} Paused for ${Math.ceil(delay / 1000)} seconds before retrying…`),
});

function checkpointKey(id) {
    if (!state.accountId) return null;
    return `spotify_preview:${localStorage.getItem('spotify_client_id')}:${state.accountId}:${id}`;
}

async function loadCheckpoint(id) {
    const key = checkpointKey(id);
    let value = await previewStore.load(key);
    if (value === null && state.legacyAccountId && state.legacyAccountId !== state.accountId) {
        const oldKey = `spotify_preview:${localStorage.getItem('spotify_client_id')}:${state.legacyAccountId}:${id}`;
        value = await previewStore.load(oldKey);
        if (value !== null) await previewStore.save(key, value);
    }
    return value;
}

const previewStore = createPreviewStore({
    onStatus: (text) => {
        $('#cacheStatus').textContent = text;
    },
});

const $ = (s) => document.querySelector(s);
const status = $('#status');
const authStatus = $('#authStatus');

function message(text, kind = '') {
    status.textContent = text;
    status.className = `status ${kind}`;
}

function savePreviewEvidence() {
    if (!previewEvidence || scanning) return;
    downloadJSON(previewEvidence, 'spotify-preview-diagnostics.json');
}

function downloadJSON(documentData, filename) {
    const url = URL.createObjectURL(
        new Blob([JSON.stringify(documentData, null, 2) + '\n'], {
            type: 'application/json',
        }),
    );
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.click();
    globalThis.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function persistRepair() {
    const status = $('#repairStorageStatus');
    try {
        saveRepair(localStorage, localStorage.getItem('spotify_client_id'), repairReceipt);
        status.hidden = true;
    } catch {
        status.textContent = 'Latest repair evidence could not be saved in this browser. Download the outcome when the attempt ends.';
        status.hidden = false;
    }
}

function showSavedRepair() {
    const receipt = savedRepairs.find((item) => item.id === $('#savedRepair').value);
    const label = $('#savedRepairStatus');
    if (!receipt) {
        label.textContent = '';
        return;
    }
    const verified = receipt.playlists.filter((item) => item?.final_verified === true).length;
    label.textContent = `${receipt.writes.length} recorded write attempts · ${verified} of ${receipt.playlists.length} playlists verified after removal.`;
    if (!receipt.finished_at)
        label.textContent += ' No final result was saved. A write without a response has an unknown result. Verify current Spotify state before retrying.';
}

function refreshRepairHistory() {
    const select = $('#savedRepair');
    const selected = select.value;
    try {
        savedRepairs = state.accountId
            ? readRepairs(localStorage, localStorage.getItem('spotify_client_id'), state.accountId) : [];
    } catch {
        savedRepairs = [];
    }
    select.replaceChildren();
    for (const receipt of savedRepairs) {
        const option = document.createElement('option');
        option.value = receipt.id;
        option.textContent = `${new Date(receipt.started_at).toLocaleString()} · ${receipt.finished_at ? receipt.phase : 'unfinished'}`;
        select.append(option);
    }
    if (savedRepairs.some((receipt) => receipt.id === selected)) select.value = selected;
    $('#repairHistory').hidden = savedRepairs.length === 0;
    showSavedRepair();
}

function useCatalogPlacement(review, source, reviewedAccount) {
    if (scanning || executing || checkingAvailability)
        throw new Error('Wait for the current operation to finish.');
    if (!state.accountId || state.accountId !== reviewedAccount)
        throw new Error('Open the handoff again for the connected Spotify account.');
    if (source.id === 'liked' || !source.sourcePositions.length)
        throw new Error('Choose a playlist with observed source placements.');
    document.querySelector('input[name=kind][value="track"]').checked = true;
    $('#source').value = trackUri(review.sourceId);
    $('#destination').value = trackUri(review.destinationId);
    $('#playlistScope').value = source.id;
    invalidatePreview();
    resumeAvailable = false;
    refreshPauseUI();
    message('Filled Track mode for one playlist. Build preview to check current Spotify state.', 'success');
}

async function openCatalogHandoff() {
    const input = $('#catalogHandoff');
    const file = input.files[0];
    const report = $('#catalogReport');
    const label = $('#catalogStatus');
    report.replaceChildren();
    report.hidden = true;
    label.textContent = '';
    if (!file) return;
    try {
        if (!state.accountId) throw new Error('Verify your Spotify account before opening a catalog handoff.');
        const reviewedAccount = state.accountId;
        const documentText = await file.text();
        if (input.files[0] !== file || state.accountId !== reviewedAccount) return;
        const review = reviewCatalogHandoff(
            JSON.parse(documentText), state.accountId, state.legacyAccountId,
        );
        const headline = document.createElement('p');
        headline.textContent = `Historical snapshot ${review.snapshot} · ${review.capturedAt ? new Date(review.capturedAt).toLocaleString() : 'capture time unknown'} · playlist discovery ${review.discovery}`;
        const pair = document.createElement('p');
        pair.textContent = `${review.sourceId} → ${review.destinationId}`;
        const list = document.createElement('ul');
        for (const source of review.observations) {
            const row = document.createElement('li');
            const positions = (values) => values.length
                ? ` (positions ${values.join(', ')})` : '';
            row.textContent = `${source.name} · ${source.coverage}${source.failureStatus ? ` (HTTP ${source.failureStatus})` : ''} · ${source.observedCount} observed · ${source.sourcePositions.length} source${positions(source.sourcePositions)} · ${source.destinationPositions.length} destination${positions(source.destinationPositions)}`;
            if (source.unidentified) row.textContent += ` · ${source.unidentified} unidentified`;
            if (source.conflicting) row.textContent += ` · ${source.conflicting} conflicting returned IDs`;
            if (source.completedAt) row.textContent += ` · captured ${new Date(source.completedAt).toLocaleString()}`;
            if (source.id !== 'liked' && source.sourcePositions.length) {
                const use = document.createElement('button');
                use.type = 'button';
                use.className = 'secondary catalog-use';
                use.textContent = 'Use this playlist';
                use.setAttribute('aria-label', 'Use ' + source.name + ' for preview');
                use.addEventListener('click', () => {
                    try {
                        useCatalogPlacement(review, source, reviewedAccount);
                        label.textContent = 'Selected ' + source.name + ' and filled the saved track pair.';
                    } catch (error) {
                        label.textContent = error.message;
                    }
                });
                row.append(' ', use);
            }
            list.append(row);
        }
        report.append(headline, pair, list);
        report.hidden = false;
        label.textContent = 'Opened locally. Historical placement counts apply only to the rows captured.';
    } catch (error) {
        if (input.files[0] === file)
            label.textContent = error instanceof SyntaxError ? 'Choose a valid JSON handoff file.' : error.message;
    }
}

function showProgress(event) {
    if (!progress) return;
    if (event?.type === 'page') progress.pages++;
    if (['reused', 'resumed', 'changed'].includes(event?.type))
        progress[event.type].add(event.id);
    $('#scanProgress').hidden = false;
    $('#scanProgress').textContent =
        `Checked ${progress.checked} of ${progress.total} playlists · ${progress.total - progress.checked} remaining · ${progress.reused.size} reused · ${progress.resumed.size} resumed · ${progress.changed.size} changed · ${progress.pages} pages fetched · ${progress.unresolved} unresolved.`;
}

async function ensureAccount(restoreDraft = false) {
    if (!state.accountId) {
        const me = await api('/me');
        const accountId = me?.account_id || me?.id;
        if (typeof accountId !== 'string' || !accountId)
            throw new Error(
                'Spotify account identity is unavailable; preview cannot be scoped safely.',
            );
        state.accountId = accountId;
        state.legacyAccountId = typeof me.id === 'string' ? me.id : null;
        const name = me.display_name || accountId;
        $('#accountLabel').textContent = 'Connected as';
        $('#account').textContent = name;
        $('#account').hidden = false;
        refreshRepairHistory();
    }
    if (restoreDraft) {
        const draft = await loadCheckpoint('draft');
        if (
            draft?.version === 1 &&
            ['track', 'album'].includes(draft.kind) &&
            typeof draft.source === 'string' &&
            typeof draft.destination === 'string' &&
            (draft.playlistScope === undefined || typeof draft.playlistScope === 'string') &&
            !$('#source').value &&
            !$('#destination').value &&
            !$('#playlistScope').value
        ) {
            $('#source').value = draft.source;
            $('#destination').value = draft.destination;
            $('#playlistScope').value = draft.playlistScope ?? '';
            document.querySelector(`input[name=kind][value="${draft.kind}"]`).checked = true;
            resumeAvailable = true;
            refreshPauseUI();
            message('Saved preview found. Resume to recheck playlist versions and continue; nothing has been changed.');
        }
    }
}

function randomString(n = 64) {
    const bytes = crypto.getRandomValues(new Uint8Array(n));
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~';
    return Array.from(bytes, (b) => chars[b % chars.length]).join('');
}

function b64(bytes) {
    return btoa(String.fromCharCode(...new Uint8Array(bytes)))
        .replace(/=/g, '')
        .replace(/\+/g, '-')
        .replace(/\//g, '_');
}

async function login() {
    const clientId = $('#clientId').value.trim();

    if (!clientId) {
        authStatus.textContent = 'Enter the Client ID from your Spotify app.';
        authStatus.className = 'status error';
        return;
    }

    try {
        authStatus.textContent = 'Opening Spotify authorization…';
        authStatus.className = 'status';
        localStorage.setItem('spotify_client_id', clientId);

        const verifier = randomString();
        const oauthState = randomString(24);
        const challenge = b64(
            await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)),
        );

        sessionStorage.setItem('pkce_verifier', verifier);
        sessionStorage.setItem('oauth_state', oauthState);

        const url = buildAuthorizationUrl({
            clientId,
            redirectUri,
            scopes,
            challenge,
            state: oauthState,
        });
        location.assign(url);
    } catch (error) {
        authStatus.textContent = `Could not start Spotify login: ${error.message}`;
        authStatus.className = 'status error';
    }
}

async function tokenRequest(body) {
    const response = await fetch('https://accounts.spotify.com/api/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(body),
    });
    if (!response.ok)
        throw new Error('Spotify login failed. Check the Client ID and redirect URI.');
    const token = await response.json();
    sessionStorage.setItem('access_token', token.access_token);
    sessionStorage.setItem('expires_at', String(Date.now() + token.expires_in * 1000));
    if (token.refresh_token) localStorage.setItem('refresh_token', token.refresh_token);
    return token.access_token;
}
async function finish(code, returned) {
    const verifier = sessionStorage.getItem('pkce_verifier'),
        expected = sessionStorage.getItem('oauth_state'),
        client_id = localStorage.getItem('spotify_client_id');
    if (!verifier || returned !== expected) throw new Error('Invalid login state. Connect again.');
    const token = await tokenRequest({
        client_id,
        grant_type: 'authorization_code',
        code,
        redirect_uri: redirectUri,
        code_verifier: verifier,
    });
    localStorage.setItem('spotify_scope_version', scopeVersion);
    history.replaceState({}, '', '/');
    return token;
}
async function refresh() {
    const refresh_token = localStorage.getItem('refresh_token'),
        client_id = localStorage.getItem('spotify_client_id');
    if (!refresh_token || !client_id) return null;
    try {
        return await tokenRequest({
            client_id,
            grant_type: 'refresh_token',
            refresh_token,
        });
    } catch {
        return null;
    }
}

async function api(path, options = {}, recoveryProbe = false) {
    if (scanning && stopRequested)
        throw new Error('Preview stopped. Saved pages are kept; resume when ready.');
    const url = path.startsWith('http') ? path : `${API_BASE}${path}`;
    const target = new URL(url);
    if (
        target.origin !== 'https://api.spotify.com' ||
        !target.pathname.startsWith('/v1/') ||
        target.username ||
        target.password ||
        target.hash
    ) {
        throw new Error('Unexpected Spotify request destination refused.');
    }
    const readOnly = (options.method || 'GET').toUpperCase() === 'GET';
    if (recoveryProbe && (!readOnly || path !== '/me/playlists?limit=1'))
        throw new Error('Availability checks must use the read-only playlist endpoint.');
    const requestUrl = readOnly ? `/spotify-read${target.pathname}${target.search}` : url;
    const evidencePath = target.pathname.replace(
        /\/(tracks|albums|playlists|users)\/[^/]+/g,
        '/$1/{id}',
    );
    const operation = `${options.method || 'GET'} ${evidencePath}`;
    // Keep diagnostic labels within the same narrow family as the read relay.
    const evidenceOperation = evidencePath === '/v1/search' ? evidencePath : /^\/v1\/(?:me(?:\/playlists|\/library\/contains)?|users\/\{id\}\/playlists|tracks\/\{id\}|albums\/\{id\}(?:\/tracks)?|playlists\/\{id\}(?:\/items)?)$/.test(evidencePath)
        ? evidencePath : 'other';
    const sendRequest = recoveryProbe ? queueSpotifyRequest.probeUnknown : queueSpotifyRequest;
    const response = await sendRequest(
        async () => {
            if (scanning && stopRequested)
                throw new Error('Preview stopped. Saved pages are kept; resume when ready.');
            if (
                !state.token ||
                Date.now() >= Number(sessionStorage.getItem('expires_at') || 0) - 30000
            ) {
                state.token = await refresh();
            }
            if (!state.token) throw new Error('Spotify session expired. Reconnect.');
            let attempt;
            if (!readOnly) {
                writeAttempts++;
                if (executing && repairReceipt) {
                    const playlist = target.pathname.match(/^\/v1\/playlists\/([A-Za-z0-9]{22})\/items$/);
                    const writeTarget = playlist?.[1] || (target.pathname === '/v1/me/library' ? 'liked' : null);
                    if (writeTarget) {
                        attempt = { target: writeTarget, method: options.method,
                            at: new Date().toISOString(), http_status: null };
                        repairReceipt.writes.push(attempt);
                        persistRepair();
                    }
                }
            }
            const evidence = scanning && readOnly ? previewEvidence : null;
            const result = await fetch(requestUrl, {
                ...options,
                headers: {
                    Authorization: `Bearer ${state.token}`,
                    'Content-Type': 'application/json',
                    ...(readOnly ? { 'X-Spotify-Relay': '1' } : {}),
                    ...(recoveryProbe ? { 'X-Spotify-Read-Probe': '1' } : {}),
                    ...options.headers,
                },
            });
            if (attempt) {
                attempt.http_status = result.status;
                persistRepair();
            }
            if (result.status === 429) pauseAfterRequest = true;
            const count = result.headers.get('X-Spotify-Upstream-Requests');
            const reported = readOnly && count !== null && /^\d+$/.test(count)
                ? Number(count) : null;
            if (reported !== null) readAttempts += reported;
            if (evidence) {
                const bucket = evidence.reads[evidenceOperation] ??= {
                    responses: 0, reportedUpstreamAttempts: 0, responsesWithoutAttemptCount: 0,
                };
                bucket.responses++;
                if (reported === null) bucket.responsesWithoutAttemptCount++;
                else bucket.reportedUpstreamAttempts += reported;
                evidence.lastResponse = { operation: evidenceOperation, status: result.status };
            }
            $('#requestCount').textContent =
                `This page: ${readAttempts} reported Spotify read attempts; ${writeAttempts} write attempts.`;
            return result;
        },
        operation,
    );
    if (!response.ok) {
        let detail = '';
        try {
            detail = (await response.json()).error?.message || '';
        } catch {}
        if (
            readOnly &&
            response.status === 404 &&
            response.headers.get('X-Spotify-Relay-Response') !== '1'
        ) {
            detail =
                'The local read relay is unavailable. Stop the old server with Ctrl+C and run npm start again.';
        }
        const error = new Error(
            `${operation}: ${detail || `Spotify request failed (${response.status}).`}`,
        );
        error.status = response.status;
        throw error;
    }
    return response.status === 204 ? null : response.json();
}
function trackLabel(track, requestedId) {
    const release = [track.album?.name, track.album?.release_date].filter(Boolean).join(' · ');
    const returned = track.id && track.id !== requestedId ? ` · Spotify returned ${track.id}` : '';
    return `${track.name} — ${track.artists.map((artist) => artist.name).join(', ')}${release ? ` · ${release}` : ''} · ${requestedId}${returned}`;
}

function albumTracks(album, id) {
    const page = album?.tracks;
    if (
        page?.offset === 0 &&
        page.next === null &&
        page.total === album.total_tracks &&
        Array.isArray(page.items) &&
        page.items.length > 0 &&
        page.items.length === page.total &&
        page.items.every(
            (track) =>
                typeof track?.uri === 'string' &&
                track.uri.startsWith('spotify:track:') &&
                typeof track.name === 'string' &&
                Number.isInteger(track.disc_number) &&
                Number.isInteger(track.track_number),
        )
    ) {
        return page.items;
    }
    return collectPages(`${API_BASE}/albums/${id}/tracks?limit=50`, api);
}

async function resolveInputs() {
    const chosen = document.querySelector('input[name=kind]:checked').value,
        source = parseSpotifyInput($('#source').value),
        destination = parseSpotifyInput($('#destination').value);
    const sourceType = source.type || chosen,
        destinationType = destination.type || chosen;
    if (sourceType !== destinationType)
        throw new Error('Use two tracks or two albums—not one of each.');
    if (source.id === destination.id) throw new Error('Source and destination must differ.');
    if (sourceType === 'track') {
        // The batch GET /tracks endpoint is unavailable in development mode.
        const a = await api(`/tracks/${source.id}`);
        const b = await api(`/tracks/${destination.id}`);
        if (!a || !b)
            throw new Error(
                'Spotify could not load both tracks. Check that they are available to this account.',
            );
        return {
            sourceLabel: trackLabel(a, source.id),
            destinationLabel: trackLabel(b, destination.id),
            replacements: [
                {
                    sourceUri: trackUri(source.id),
                    destinationUri: trackUri(destination.id),
                    sourceName: a.name,
                    destinationName: b.name,
                },
            ],
        };
    }
    const a = await api(`/albums/${source.id}`);
    const b = await api(`/albums/${destination.id}`);
    const aTracks = await albumTracks(a, source.id);
    const bTracks = await albumTracks(b, destination.id);
    return {
        sourceLabel: `${a.name} — ${a.artists.map((x) => x.name).join(', ')}`,
        destinationLabel: `${b.name} — ${b.artists.map((x) => x.name).join(', ')}`,
        replacements: buildAlbumReplacements(aTracks, bTracks),
    };
}
async function inspectLibrary(uris) {
    const result = {};
    for (let i = 0; i < uris.length; i += 40) {
        const batch = uris.slice(i, i + 40),
            saved = await api(`/me/library/contains?uris=${encodeURIComponent(batch.join(','))}`);
        if (
            !Array.isArray(saved) ||
            saved.length !== batch.length ||
            saved.some((value) => typeof value !== 'boolean')
        ) {
            throw new Error('Spotify returned incomplete Liked Songs membership.');
        }
        batch.forEach((uri, index) => (result[uri] = saved[index]));
    }
    return result;
}
function parsePlaylistScope(value) {
    if (!value) return null;
    const id = value.match(/^(?:spotify:playlist:)?([A-Za-z0-9]{22})$/);
    const link = value.match(
        /^https:\/\/open\.spotify\.com\/playlist\/([A-Za-z0-9]{22})\/?(?:[?#].*)?$/,
    );
    if (id || link) return (id || link)[1];
    throw new Error('Enter a Spotify playlist URL, URI, or 22-character ID.');
}

async function scan() {
    if (scanning || executing || checkingAvailability || importingAlbums) return;
    if (queueSpotifyRequest.cooldownState().paused) {
        refreshPauseUI();
        return;
    }
    scanning = true;
    stopRequested = false;
    const kind = document.querySelector('input[name=kind]:checked').value;
    const startedAt = Date.now();
    const writesBeforeScan = writeAttempts;
    previewEvidence = {
        format: 'spotify-preview-diagnostics-1',
        startedAt: new Date(startedAt).toISOString(),
        scope: $('#playlistScope').value.trim() ? 'selected-playlist' : 'library',
        kind,
        reads: {},
        lastResponse: null,
        likedSongs: $('#playlistScope').value.trim() ? 'excluded' : 'unchecked',
    };
    $('#savePreviewEvidence').hidden = true;
    refreshPauseUI();
    previewReady = false;
    state.targets = [];
    state.libraryTarget = null;
    state.skipped = [];
    try {
        $('#scan').disabled = true;
        $('#execute').disabled = true;
        $('#preview').hidden = true;
        progress = null;
        $('#scanProgress').hidden = true;
        queueSpotifyRequest.check();
        // A paused startup can leave empty fields until the account draft loads.
        for (const field of ['#source', '#destination']) {
            if ($(field).value.trim()) parseSpotifyInput($(field).value);
        }
        await ensureAccount(true);
        // Preserve the last usable draft when a newly entered link is malformed.
        parseSpotifyInput($('#source').value);
        parseSpotifyInput($('#destination').value);
        const playlistScope = $('#playlistScope').value.trim();
        const playlistId = parsePlaylistScope(playlistScope);
        await ensureAccount(true);
        await previewStore.save(checkpointKey('draft'), {
            version: 1,
            source: $('#source').value.trim(),
            destination: $('#destination').value.trim(),
            ...(playlistScope && { playlistScope }),
            kind,
        });
        resumeAvailable = true;
        // Retain memory fallback in this tab, but never share it across accounts/apps.
        const scope = checkpointKey('');
        if (previewScope !== scope) {
            previewScope = scope;
            previewInspector = createPlaylistCheckpoints({
                load: loadCheckpoint,
                save: (id, value) => previewStore.save(`${scope}${id}`, value),
                onProgress: showProgress,
            });
        }
        message(playlistId ? 'Validating releases…' : 'Validating releases and Liked Songs…');
        const resolved = await resolveInputs();
        state.replacements = resolved.replacements;
        $('#sourceName').textContent = resolved.sourceLabel;
        $('#destinationName').textContent = resolved.destinationLabel;
        let playlists;
        if (playlistId) {
            const playlist = await api(`/playlists/${playlistId}?fields=name`);
            if (typeof playlist?.name !== 'string' || !playlist.name)
                throw new Error('Spotify did not return the selected playlist name.');
            playlists = [{ id: playlistId, name: playlist.name }];
        } else {
            playlists = await collectPages(`${API_BASE}/me/playlists?limit=50`, api);
        }
        const contents = new Map();
        progress = {
            total: playlists.length,
            checked: 0,
            pages: 0,
            unresolved: 0,
            reused: new Set(),
            resumed: new Set(),
            changed: new Set(),
        };
        showProgress();
        if (!playlistId) {
            const allUris = [
                ...new Set(resolved.replacements.flatMap((r) => [r.sourceUri, r.destinationUri])),
            ];
            state.libraryTarget = findLibraryTarget(
                resolved.replacements,
                await inspectLibrary(allUris),
            );
            previewEvidence.likedSongs = 'checked';
        }
        for (let i = 0; i < playlists.length; i++) {
            message(`Scanning playlist ${i + 1} of ${playlists.length}: ${playlists[i].name}`);
            try {
                contents.set(
                    playlists[i].id,
                    await previewInspector(playlists[i].id, api, () => {
                        message(
                            `Playlist changed; reading its new version once: ${playlists[i].name}`,
                        );
                    }),
                );
            } catch (error) {
                progress.unresolved++;
                if (error.status !== 403 && error.code !== 'PLAYLIST_CHANGED') throw error;
                state.skipped.push({
                    name: playlists[i].name,
                    status: error.status || null,
                    reason: error.message,
                    category: error.code === 'PLAYLIST_CHANGED' ? 'changing' : 'access denied',
                });
            } finally {
                progress.checked++;
                showProgress();
            }
        }
        if (stopRequested) throw new Error('Preview stopped. Saved pages are kept; resume when ready.');
        state.targets = findTargets(playlists, contents, state.replacements);
        previewReady = state.skipped.length === 0;
        render(resolved.replacements, playlistId ? playlists[0] : null);
        previewEvidence.outcome = previewReady ? 'complete' : 'unresolved';
    } catch (error) {
        previewEvidence.outcome = stopRequested ? 'stopped'
            : error.status === 429 ? 'rate-limited' : 'failed';
        previewEvidence.failureStatus = Number.isInteger(error.status) ? error.status : null;
        state.targets = [];
        state.libraryTarget = null;
        message(`Preview incomplete. ${error.message} Saved pages will be revalidated on resume.`, 'error');
    } finally {
        const finishedAt = Date.now();
        const wait = queueSpotifyRequest.cooldownState();
        Object.assign(previewEvidence, {
            finishedAt: new Date(finishedAt).toISOString(),
            elapsedMs: finishedAt - startedAt,
            writeAttempts: writeAttempts - writesBeforeScan,
            playlists: progress && {
                discovered: progress.total,
                attempted: progress.checked,
                unresolved: progress.unresolved,
                reused: progress.reused.size,
                resumed: progress.resumed.size,
                changed: progress.changed.size,
                pagesFetched: progress.pages,
                accessDenied: state.skipped.filter((entry) => entry.status === 403).length,
            },
            cooldown: wait.unknown ? { state: 'unknown' } : wait.paused
                ? { state: 'known', retryAt: new Date(wait.retryAt).toISOString() }
                : { state: 'none' },
        });
        scanning = false;
        $('#savePreviewEvidence').hidden = false;
        refreshPauseUI();
    }
}
async function checkAvailability() {
    if (checkingAvailability || scanning || executing || importingAlbums || !state.token) return;
    if (!queueSpotifyRequest.cooldownState().unknown) return;
    checkingAvailability = true;
    previewReady = false;
    $('#execute').disabled = true;
    $('#preview').hidden = true;
    refreshPauseUI();
    try {
        await api('/me/playlists?limit=1', {}, true);
        message(
            'Spotify accepted the availability check. Build a complete preview to continue.',
            'success',
        );
    } catch (error) {
        message(`Availability check stopped: ${error.message}`, 'error');
    } finally {
        checkingAvailability = false;
        refreshPauseUI();
    }
}
function render(replacements, selectedPlaylist) {
    $('#previewScope').hidden = !selectedPlaylist;
    $('#previewScope').textContent = selectedPlaylist ? `Only playlist: ${selectedPlaylist.name}` : '';
    const unresolved = $('#unresolvedList');
    unresolved.replaceChildren();
    for (const playlist of state.skipped) {
        const row = document.createElement('li');
        row.textContent = `${playlist.name} — ${playlist.reason}`;
        unresolved.append(row);
    }
    const mappings = $('#mappingList');
    mappings.replaceChildren();
    for (const r of replacements) {
        const li = document.createElement('li');
        li.textContent = `${r.position ? `${r.position} · ` : ''}${r.sourceName} → ${r.destinationName}`;
        mappings.append(li);
    }
    $('#mappingBox').hidden = replacements.length === 1;
    $('#mappingCount').textContent = replacements.length;
    const list = $('#playlistList');
    list.replaceChildren();
    if (state.libraryTarget?.affected) {
        const li = document.createElement('li');
        li.textContent = `Liked Songs — ${state.libraryTarget.occurrences} saved source track${state.libraryTarget.occurrences === 1 ? '' : 's'} to migrate`;
        list.append(li);
    }
    for (const p of state.targets) {
        const li = document.createElement('li');
        li.textContent = `${p.name} — ${p.occurrences} source occurrence${p.occurrences === 1 ? '' : 's'}, ${p.sourceUris.length} distinct track${p.sourceUris.length === 1 ? '' : 's'} to migrate`;
        list.append(li);
    }
    const forbidden = state.skipped.filter((x) => x.status === 403).length,
        failed = state.skipped.length - forbidden;
    $('#targetCount').textContent = state.targets.length;
    $('#skippedCount').textContent = state.skipped.length;
    $('#skippedDetail').textContent = state.skipped.length
        ? ` (${forbidden} access denied; ${failed} changing or otherwise unresolved)`
        : '';
    $('#likedStatus').textContent = 'Liked Songs excluded';
    if (!selectedPlaylist) {
        $('#likedStatus').textContent = state.libraryTarget.affected
            ? `${state.libraryTarget.occurrences} source track${state.libraryTarget.occurrences === 1 ? ' is' : 's are'} in Liked Songs`
            : 'source not found in Liked Songs';
    }
    $('#preview').hidden = false;
    const affected = state.targets.length + Number(Boolean(state.libraryTarget?.affected));
    $('#execute').disabled = !affected || !previewReady;
    if (!previewReady) {
        message(
            'Preview incomplete: some playlists remain unresolved. Other playlists were scanned and retained. Rebuild preview to retry; migration is unavailable until coverage is complete.',
            'error',
        );
        return;
    }
    if (selectedPlaylist) {
        message(
            affected
                ? 'Review the mapping and selected playlist before confirming.'
                : 'No source tracks were found in the selected playlist.',
            affected ? 'success' : '',
        );
        return;
    }
    message(
        affected
            ? 'Review the exact mapping, Liked Songs state, and affected playlists.'
            : 'No source tracks were found in Liked Songs or readable editable playlists.',
        affected ? 'success' : '',
    );
}
async function execute() {
    if (!previewReady || scanning || importingAlbums) return;
    if (!state.targets.length && !state.libraryTarget?.affected) return;
    previewReady = false;
    executing = true;
    const playlistOnly = state.libraryTarget === null;
    repairReceipt = {
        format: 'spotify-migrator-outcome-1',
        id: crypto.randomUUID(),
        account: state.accountId,
        legacy_account: state.legacyAccountId,
        started_at: new Date().toISOString(),
        phase: 'running',
        mappings: state.replacements.map((item) => ({
            source_uri: item.sourceUri, destination_uri: item.destinationUri,
        })),
        playlists: state.targets.map((target) => ({
            id: target.id,
            preflight_version: null, replacement_version: null, final_version: null,
            replacement_verified: false, final_verified: false,
        })),
        liked_songs: playlistOnly ? 'excluded' : 'unchecked',
        writes: [],
    };
    $('#saveRepairReceipt').hidden = true;
    persistRepair();
    refreshPauseUI();
    $('#execute').disabled = true;
    $('#scan').disabled = true;
    try {
        message(
            playlistOnly
                ? 'Re-checking the selected playlist before migration…'
                : 'Re-checking Liked Songs and target playlists before migration…',
        );
        let library;
        const outcome = await runSafeMigration(
                state.targets,
                state.replacements,
                api,
                (id) => inspectFreshPlaylist(id, api),
                async () => {
                    library = await prepareLibraryMigration(
                        state.libraryTarget, state.replacements, api, inspectLibrary,
                    );
                    if (!playlistOnly) repairReceipt.liked_songs = library.phase;
                    persistRepair();
                    if (!['prepared', 'not-affected'].includes(library.phase))
                        throw new Error(library.error || 'Liked Songs could not be verified.');
                },
                (results) => {
                    repairReceipt.playlists = results.map((row) => ({
                        id: row.id,
                        preflight_version: row.preflightVersion,
                        replacement_version: row.replacementVersion,
                        final_version: row.finalVersion,
                        replacement_verified: row.verified,
                        final_verified: row.removed,
                    }));
                    persistRepair();
                },
            ),
            list = $('#playlistList');
        repairReceipt.phase = outcome.phase;
        list.replaceChildren();
        for (const r of outcome.results) {
            const li = document.createElement('li');
            li.className = r.removed ? 'done' : 'warning';
            li.textContent = `${r.name} — ${r.removed ? 'migrated' : r.verified ? r.error || 'replacement verified; final migration incomplete' : r.added ? 'replacement added but verification failed; source kept' : r.error || 'migration stopped safely'}`;
            list.append(li);
        }
        if (outcome.phase === 'preflight-failed') {
            const blocked = outcome.results.find((result) => result.error);
            message(`Migration stopped before writes. ${blocked.name}: ${blocked.error}`, 'error');
            return;
        }
        if (playlistOnly) {
            message(
                outcome.phase === 'complete'
                    ? 'Migration complete. Replacement and source removal verified in the selected playlist.'
                    : 'Migration stopped. Review the selected playlist result.',
                outcome.phase === 'complete' ? 'success' : 'error',
            );
            return;
        }
        if (outcome.phase !== 'complete') {
            const li = document.createElement('li');
            li.className = 'warning';
            li.textContent =
                'Liked Songs — replacement secured if needed; old like kept because playlist migration did not complete';
            list.prepend(li);
            message(
                'Stopped safely: old Liked Songs membership was kept. Review the playlist result.',
                'error',
            );
            refreshPauseUI();
            return;
        }
        const liked = await finishLibraryMigration(library, api, inspectLibrary),
            likedRow = document.createElement('li');
        repairReceipt.liked_songs = liked.phase;
        if (!['complete', 'not-affected'].includes(liked.phase)) repairReceipt.phase = 'liked-incomplete';
        likedRow.className =
            liked.phase === 'complete' || liked.phase === 'not-affected' ? 'done' : 'warning';
        likedRow.textContent = `Liked Songs — ${liked.phase === 'complete' ? 'migrated and verified' : liked.phase === 'not-affected' ? 'source was not liked' : liked.error}`;
        list.prepend(likedRow);
        message(
            liked.phase === 'complete' || liked.phase === 'not-affected'
                ? 'Migration complete. Playlists and Liked Songs were verified before and after mutation.'
                : 'Playlists migrated, but final Liked Songs removal could not be verified.',
            'error',
        );
        if (liked.phase === 'complete' || liked.phase === 'not-affected')
            status.className = 'status success';
        refreshPauseUI();
    } catch (error) {
        repairReceipt.phase = 'stopped';
        message(`Migration stopped: ${error.message}`, 'error');
    } finally {
        repairReceipt.finished_at = new Date().toISOString();
        persistRepair();
        executing = false;
        $('#saveRepairReceipt').hidden = false;
        refreshRepairHistory();
        refreshPauseUI();
    }
}
function clearAlbumPreview() {
    albumPreview = undefined;
    $('#albumImportReport').replaceChildren();
    $('#albumImportTrackList').replaceChildren();
    $('#albumImportTracks').hidden = true;
    $('#albumImportDestination').hidden = true;
    $('#albumImportStatus').textContent = '';
    refreshPauseUI();
}

function albumDestination(id) {
    const link = $('#albumImportLink');
    link.href = `https://open.spotify.com/playlist/${id}`;
    $('#albumImportDestination').hidden = false;
}

function renderAlbumPreview(preview) {
    const report = $('#albumImportReport');
    for (const release of preview.releases) {
        const row = document.createElement('li');
        row.textContent = `${release.artist} — ${release.album}: `;
        if (!release.matches.length) row.append('unmatched');
        else if (release.matches.length === 1) row.append(`${release.tracks.length} tracks`);
        else {
            row.append('ambiguous. Review these Spotify releases: ');
            for (const [index, match] of release.matches.entries()) {
                if (index) row.append(' · ');
                const link = document.createElement('a');
                link.href = `https://open.spotify.com/album/${match.id}`;
                link.textContent = `${match.name} (${match.release_date || 'date unavailable'}, ${match.total_tracks ?? '?'} tracks)`;
                row.append(link);
            }
        }
        report.append(row);
    }
    for (const track of preview.additions) {
        const row = document.createElement('li');
        row.textContent = `${track.artists?.map((artist) => artist.name).join(', ') || 'Unknown artist'} — ${track.name}`;
        $('#albumImportTrackList').append(row);
    }
    if (preview.target) albumDestination(preview.target);
    $('#albumImportTracks').hidden = !preview.additions.length;
    const unmatched = preview.releases.filter((release) => !release.matches.length).length;
    const ambiguous = preview.releases.filter((release) => release.matches.length > 1).length;
    const duplicates = preview.total - preview.unavailable - preview.unique;
    $('#albumImportStatus').textContent =
        `Dry run: ${preview.total} release tracks, ${preview.additions.length} to add, ` +
        `${duplicates} duplicates, ${preview.unique - preview.additions.length} already in playlist, ` +
        `${preview.unavailable} unavailable, ${unmatched} unmatched releases, ${ambiguous} ambiguous releases.`;
    $('#applyAlbums').textContent = preview.target
        ? 'Confirm append' : `Create “${importPlaylistName}”`;
}

async function runAlbumImport(action) {
    if (!state.token || scanning || executing || checkingAvailability || importingAlbums ||
        queueSpotifyRequest.cooldownState().paused) return;
    importingAlbums = true;
    refreshPauseUI();
    try {
        await action();
    } catch (error) {
        $('#albumImportStatus').textContent = error.message;
    } finally {
        importingAlbums = false;
        refreshPauseUI();
    }
}

$('#albumList').addEventListener('input', clearAlbumPreview);
$('#albumTarget').addEventListener('input', clearAlbumPreview);

$('#albumFile').addEventListener('change', async () => {
    const file = $('#albumFile').files[0];
    if (!file) return;
    await runAlbumImport(async () => {
        clearAlbumPreview();
        $('#albumList').value = await file.text();
        $('#albumFile').value = '';
        $('#albumImportStatus').textContent = 'Text loaded. Build a preview to check matches.';
    });
});

$('#previewAlbums').addEventListener('click', () => runAlbumImport(async () => {
    clearAlbumPreview();
    $('#albumImportStatus').textContent = 'Searching Spotify and checking release tracks…';
    const target = parseImportPlaylist($('#albumTarget').value);
    albumPreview = await previewAlbumImport($('#albumList').value, target, api);
    renderAlbumPreview(albumPreview);
}));

$('#applyAlbums').addEventListener('click', () => runAlbumImport(async () => {
    const preview = albumPreview;
    if (!preview?.additions.length) return;
    albumPreview = undefined;
    $('#albumImportStatus').textContent = 'Adding tracks and verifying the Spotify playlist…';
    try {
        const count = await applyAlbumImport(preview, api, (id) => {
            $('#albumTarget').value = id;
            albumDestination(id);
        });
        $('#albumImportStatus').textContent = `Added and verified ${count} tracks in order.`;
    } catch (error) {
        const destination = $('#albumTarget').value.trim();
        const retry = destination
            ? 'Build a fresh preview for this playlist to resume.'
            : 'Check Spotify for the playlist before retrying.';
        throw new Error(`${error.message} ${retry}`);
    }
}));

async function init() {
    $('#redirectUri').textContent = redirectUri;
    $('#execute').disabled = true;
    $('#preview').hidden = true;
    $('#accountLabel').textContent = 'Spotify session saved; account not checked';
    $('#account').hidden = true;
    $('#clientId').value = localStorage.getItem('spotify_client_id') || '';
    const params = new URLSearchParams(location.search);
    if (!params.get('code') && localStorage.getItem('spotify_scope_version') !== scopeVersion) {
        sessionStorage.removeItem('access_token');
        sessionStorage.removeItem('expires_at');
        localStorage.removeItem('refresh_token');
    }
    try {
        if (params.get('error')) throw new Error(`Login cancelled: ${params.get('error')}`);
        state.token = params.get('code')
            ? await finish(params.get('code'), params.get('state'))
            : sessionStorage.getItem('access_token');
        if (!state.token || Date.now() >= Number(sessionStorage.getItem('expires_at') || 0) - 30000)
            state.token = await refresh();
    } catch (error) {
        message(error.message, 'error');
    }
    $('#setup').hidden = Boolean(state.token);
    $('#swapper').hidden = !state.token;
    $('#albumImporter').hidden = !state.token;
    refreshPauseUI();
    if (state.token && !queueSpotifyRequest.cooldownState().paused) {
        try {
            await ensureAccount(true);
            if (!resumeAvailable) message('Connected. Choose track or album mode.', 'success');
        } catch (error) {
            message(error.message, 'error');
        }
    }
}
$('#recordCooldown').addEventListener('click', () => {
    try {
        queueSpotifyRequest.recordCooldown(new Date($('#retryTime').value).getTime());
        previewReady = false;
        $('#execute').disabled = true;
        $('#preview').hidden = true;
        message(
            'Cooldown recorded. Build preview after that time; saved playlist pages will be revalidated.',
        );
    } catch (error) {
        message(error.message, 'error');
    }
});
$('#checkAvailability').addEventListener('click', checkAvailability);
function invalidatePreview() {
    previewReady = false;
    $('#execute').disabled = true;
    $('#preview').hidden = true;
}

for (const selector of ['#source', '#destination', '#playlistScope'])
    $(selector).addEventListener('input', invalidatePreview);
for (const kind of ['track', 'album'])
    $(`input[name=kind][value="${kind}"]`).addEventListener('change', invalidatePreview);

globalThis.addEventListener?.('storage', (event) => {
    refreshPauseUI();
    if (!event.key || event.key.startsWith('spotify_repair:')) refreshRepairHistory();
});
$('#connect').addEventListener('click', login);
$('#scan').addEventListener('click', scan);
$('#savePreviewEvidence').addEventListener('click', savePreviewEvidence);
$('#saveRepairReceipt').addEventListener('click', () => {
    if (repairReceipt?.finished_at && !executing)
        downloadJSON(repairReceipt, 'spotify-migration-outcome.json');
});
$('#savedRepair').addEventListener('change', showSavedRepair);
$('#downloadSavedRepair').addEventListener('click', () => {
    const receipt = savedRepairs.find((item) => item.id === $('#savedRepair').value);
    if (!receipt) return;
    if (receipt.finished_at) downloadJSON(receipt, 'spotify-migration-outcome.json');
    else downloadJSON({ ...receipt, format: 'spotify-migrator-progress-1' }, 'spotify-migration-progress.json');
});
$('#catalogHandoff').addEventListener('change', openCatalogHandoff);
$('#stopScan').addEventListener('click', () => {
    stopRequested = true;
    refreshPauseUI();
    message('Stopping after the current read. Successfully saved pages will be kept.');
});
$('#execute').addEventListener('click', execute);
$('#disconnect').addEventListener('click', async () => {
    if (scanning || executing || checkingAvailability || importingAlbums) return;
    let erased = true;
    try {
        await previewStore.clear(`spotify_preview:${localStorage.getItem('spotify_client_id')}:`);
    } catch {
        erased = false;
    }
    try {
        clearRepairs(localStorage, localStorage.getItem('spotify_client_id'));
    } catch {
        erased = false;
    }
    sessionStorage.clear();
    $('#catalogHandoff').value = '';
    $('#catalogReport').replaceChildren();
    $('#catalogReport').hidden = true;
    $('#catalogStatus').textContent = '';
    previewEvidence = null;
    $('#savePreviewEvidence').hidden = true;
    repairReceipt = null;
    $('#saveRepairReceipt').hidden = true;
    savedRepairs = [];
    $('#repairHistory').hidden = true;
    $('#repairStorageStatus').hidden = true;
    localStorage.removeItem('refresh_token');
    if (erased) location.reload();
    else {
        state.token = null;
        state.accountId = null;
        previewReady = false;
        $('#execute').disabled = true;
        $('#preview').hidden = true;
        $('#setup').hidden = false;
        $('#swapper').hidden = true;
        $('#albumImporter').hidden = true;
        message('Disconnected, but some local preview or repair data could not be erased. Clear this site’s browser data to remove it.', 'error');
    }
});
init();
