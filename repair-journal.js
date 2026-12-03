const prefix = 'spotify_repair:';
const appPrefix = (app) => `${prefix}${encodeURIComponent(app)}:`;
const accountPrefix = (app, account) => `${appPrefix(app)}${encodeURIComponent(account)}:`;

function keys(storage, scope) {
    return Array.from({ length: storage.length }, (_, index) => storage.key(index))
        .filter((key) => key?.startsWith(scope));
}

export function saveRepair(storage, app, receipt) {
    storage.setItem(accountPrefix(app, receipt.account) + receipt.id, JSON.stringify(receipt));
}

export function readRepairs(storage, app, account) {
    const scope = accountPrefix(app, account);
    const receipts = [];
    for (const key of keys(storage, scope)) {
        try {
            const receipt = JSON.parse(storage.getItem(key));
            if (receipt?.format === 'spotify-migrator-outcome-1' && receipt.account === account
                && receipt.id === key.slice(scope.length) && Number.isFinite(Date.parse(receipt.started_at))
                && Array.isArray(receipt.writes) && Array.isArray(receipt.playlists))
                receipts.push(receipt);
        } catch (error) {
            if (!(error instanceof SyntaxError)) throw error;
        }
    }
    return receipts.sort((a, b) => Date.parse(b.started_at) - Date.parse(a.started_at));
}

export function clearRepairs(storage, app) {
    keys(storage, appPrefix(app)).forEach((key) => storage.removeItem(key));
}
