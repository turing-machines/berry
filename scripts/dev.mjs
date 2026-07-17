// npm run dev — the machine and the app together (the reference stack's
// dev script, re-aimed at this wire). Stable by construction: stale
// listeners on our ports are killed BEFORE starting (yesterday's metro
// must not veto today), children run in their own process groups and the
// WHOLE group dies with us (npx wrappers spawn grandchildren — killing
// the wrapper alone breeds zombies). Dev defaults are filled only when
// absent: a real .env (loaded by the children themselves) always wins.
import { execSync, spawn } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import net from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

// The children read .env themselves (node --env-file-if-exists); dev
// parses it ONLY to know which endpoints to probe — never to override.
function dotenv() {
    try {
        const parsed = {};
        for (const line of readFileSync(join(ROOT, '.env'), 'utf8').split('\n')) {
            const cut = line.indexOf('=');
            if (line.trim().startsWith('#') || cut <= 0) continue;
            parsed[line.slice(0, cut).trim()] = line
                .slice(cut + 1)
                .trim()
                .replace(/^["']|["']$/g, '');
        }
        return parsed;
    } catch {
        return {};
    }
}

const DEV_TOKEN = 'dev';
const API_PORT = process.env.PORT ?? '9420';
const WEB_PORT = process.env.RATCHET_WEB_PORT ?? '8081';
const AUTH_PORT = process.env.AUTH_PORT ?? dotenv().AUTH_PORT ?? '8788';
// Identity runs BY DEFAULT in dev (the reference stack's dev canon):
// the auth child mounts over the dev compose's postgres (:5434,
// started below when down), filled only when .env left it absent —
// production stays opt-in, dev is the dogfood of the whole furniture.
const AUTH_DB = process.env.AUTH_DB ?? dotenv().AUTH_DB ?? 'postgres://ratchet:ratchet_dev@localhost:5434/ratchet_auth';
const env = {
    ...process.env,
    PORT: API_PORT,
    // The dev machine is the dogfood machine: a bare token (the
    // operator), the repo's own archive, the operator planes mounted —
    // each filled only when .env left it absent.
    RATCHET_TOKENS: process.env.RATCHET_TOKENS ?? DEV_TOKEN,
    // The journal lives in the dev compose's postgres (the enterprise
    // store) — the same base identity uses, one server for the whole
    // app; a file journal stays one STORE=path away.
    STORE: process.env.STORE ?? 'postgres://ratchet:ratchet_dev@localhost:5434/ratchet',
    SCHEDULE: process.env.SCHEDULE ?? join(ROOT, 'intents.jsonl'),
    TASKS: process.env.TASKS ?? join(ROOT, 'tasks.jsonl'),
    // The keyring mounts BY DEFAULT in dev (the identity precedent):
    // without a passphrase there are no per-principal vaults, so a key
    // pasted into chat would ride the journal instead of the intake —
    // the dev machine must dogfood the whole wall. The dev passphrase
    // is honest about being one; production sets its own in .env.
    KEYRING: process.env.KEYRING ?? dotenv().KEYRING ?? join(ROOT, 'keyring'),
    KEYRING_KEY: process.env.KEYRING_KEY ?? dotenv().KEYRING_KEY ?? 'ratchet-dev-keyring-not-for-production',
    LOG: process.env.LOG ?? 'json', // structured exhaust — prettified below
    // Identity's own defaults: the machine's second link points at the
    // auth child, the dev secret is honest about being one, and the
    // expo web origin may speak to the auth service from the browser.
    AUTH_DB,
    AUTH_URL: process.env.AUTH_URL ?? `http://localhost:${AUTH_PORT}`,
    AUTH_SECRET: process.env.AUTH_SECRET ?? 'ratchet-dev-secret-not-for-production',
    // '*' for dev — the reference stack's own default: a browser may
    // open the app as localhost, 127.0.0.1 or a LAN address, and a dev
    // pinned to one literal origin CORS-blocks every other spelling
    // (observed live: a 127.0.0.1 tab knocked forever at a healthy
    // machine — even /healthz was blocked). The wall is the bearer
    // token; production names its origins in .env.
    AUTH_ORIGINS: process.env.AUTH_ORIGINS ?? '*',
    CORS_ORIGINS: process.env.CORS_ORIGINS ?? '*',
    // The model self-wire, armed BY DEFAULT in dev (the keyring
    // precedent — the dev machine dogfoods the whole surface): a
    // program a resident authors calls the machine's own model socket
    // straight from its env; the key is the machine's own bearer. The
    // loopback reach fits the host computer dev runs on — a docker
    // jail (COMPUTER=docker in .env) aims COMPUTER_SELF_WIRE at
    // host.docker.internal in .env instead; production stays opt-in.
    COMPUTER_SELF_WIRE: process.env.COMPUTER_SELF_WIRE ?? dotenv().COMPUTER_SELF_WIRE ?? `http://127.0.0.1:${API_PORT}`,
    COMPUTER_SELF_WIRE_KEY:
        process.env.COMPUTER_SELF_WIRE_KEY ??
        dotenv().COMPUTER_SELF_WIRE_KEY ??
        (process.env.RATCHET_TOKENS ?? dotenv().RATCHET_TOKENS ?? DEV_TOKEN).split(',')[0].trim(),
    // The seam cache: without it every door-knock with a session token
    // pays a get-session round-trip (the auth log drowns in them). A
    // minute of revocation lag is dev's honest trade.
    AUTH_CACHE_MS: process.env.AUTH_CACHE_MS ?? '60000',
    // Crash forensics: on a V8 fatal error or an uncaught exception the
    // child writes a diagnostic report (JS + native stacks) into
    // ./reports before it dies.
    NODE_OPTIONS: [
        process.env.NODE_OPTIONS ?? '',
        '--report-on-fatalerror',
        '--report-uncaught-exception',
        `--report-directory=${join(ROOT, 'reports')}`,
    ]
        .join(' ')
        .trim(),
};
mkdirSync(join(ROOT, 'reports'), { recursive: true });

// ── pretty logs: a json line becomes data, not structure ──────────────────
// The machine's exhaust is ConsoleLog lines — one JSON object per line,
// {ts, level, event, ...fields}. A developer reads data, not braces:
// the clock, a colored level, the bold event, then key=value pairs.
// Any line that is not such an object (expo, stack traces, npm) passes
// through untouched.
const LEVEL_COLOR = { debug: '90', info: '32', warn: '33', error: '31' };
const dim = text => `\x1b[2m${text}\x1b[0m`;

function fieldValue(value) {
    if (typeof value === 'string') return /[\s"=]/.test(value) ? JSON.stringify(value) : value;
    return typeof value === 'object' && value !== null ? JSON.stringify(value) : String(value);
}

function prettyLog(line) {
    if (!line.startsWith('{')) return line;
    let entry;
    try {
        entry = JSON.parse(line);
    } catch {
        return line;
    }
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) return line;
    const { ts, level, event, ...fields } = entry;
    if (typeof event !== 'string' || LEVEL_COLOR[level] === undefined) return line;
    const parts = [];
    if (typeof ts === 'string') parts.push(dim(ts.slice(11, 23)));
    parts.push(`\x1b[${LEVEL_COLOR[level]}m${level.toUpperCase().padEnd(5)}\x1b[0m`, `\x1b[1m${event}\x1b[0m`);
    const ms = fields.ms;
    if (typeof ms === 'number') delete fields.ms;
    for (const [key, value] of Object.entries(fields)) {
        parts.push(`${dim(`${key}=`)}${fieldValue(value)}`);
    }
    if (typeof ms === 'number') parts.push(ms >= 10_000 ? `${(ms / 1000).toFixed(1)}s` : `${ms}ms`);
    return parts.join(' ');
}

// ── zombie control: whoever holds our port loses it ───────────────────────
function pidsOnPort(port) {
    const probes = [
        `lsof -ti tcp:${port}`,
        `fuser ${port}/tcp 2>/dev/null`,
        `ss -lptn "sport = :${port}" | grep -oP 'pid=\\K[0-9]+'`,
    ];
    for (const probe of probes) {
        try {
            const out = execSync(probe, { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
            if (out.length > 0) return [...new Set(out.split(/\s+/).map(Number).filter(Number.isFinite))];
            return [];
        } catch {
            // tool missing or nothing listening — try the next probe
        }
    }
    return [];
}

// A pid under a SUPERVISOR must be stopped through it — a bare kill is
// a 2-second nap (observed live: dev killed the installed ratchet-app
// service on :8081, systemd's Restart=on-failure stood it back up, and
// Metro lost the port it had just been promised). The unit is read off
// the pid's own cgroup, so ANY supervised squatter is handled, not
// just ours.
function unitOf(pid) {
    try {
        const cgroup = readFileSync(`/proc/${pid}/cgroup`, 'utf8');
        const units = [...cgroup.matchAll(/\/([^/\n]+\.service)/g)].map(([, unit]) => unit).filter(unit => !unit.startsWith('user@'));
        return units.at(-1) ?? null;
    } catch {
        return null; // no /proc (macOS) or the pid died — the kill path stands
    }
}

async function freePort(port) {
    for (let attempt = 0; attempt < 5; attempt++) {
        const pids = pidsOnPort(port).filter(pid => pid !== process.pid);
        if (pids.length === 0) return;
        for (const pid of pids) {
            const unit = unitOf(pid);
            if (unit !== null) {
                console.log(`freeing :${port} — stopping supervised ${unit} (pid ${pid}); a bare kill would only respawn it`);
                try {
                    execSync(`systemctl --user stop ${unit}`, { stdio: 'ignore' });
                    continue;
                } catch {
                    /* a system unit or no user bus — the kill below still lands, and the retry loop catches the respawn */
                }
            }
            console.log(`freeing :${port} — killing stale pid ${pid}`);
            try {
                process.kill(-pid, 'SIGKILL'); // the whole group, if it leads one
            } catch {
                try {
                    process.kill(pid, 'SIGKILL');
                } catch {
                    /* already gone */
                }
            }
        }
        // the socket releases a beat after the kill, and a supervisor's
        // respawn shows up here too — re-probe before trusting the port
        await new Promise(tick => setTimeout(tick, 400));
    }
    const holders = pidsOnPort(port).filter(pid => pid !== process.pid);
    if (holders.length > 0) {
        console.error(
            `:${port} is still held by pid(s) ${holders.join(', ')} after five attempts — something keeps respawning it. ` +
                'Stop the service that owns it (systemctl --user stop <unit> · sudo systemctl stop <unit> · launchctl bootout gui/$UID/<label>), then npm run dev.',
        );
        process.exit(1);
    }
}

// ── children: own process groups, killed as groups ────────────────────────
// And killed WITH the parent, whatever kills it: shutdown() covers every
// exit that runs handlers, but a SIGKILLed dev (a closed terminal, the
// OOM killer, a wsl shutdown) runs none — and the orphaned machine kept
// ANSWERING the port as a zombie nobody drove. Observed live as the
// window's "no machine" against a listener that accepted TCP and never
// spoke; the next dev had to SIGKILL the stale pid. The kernel's
// parent-death signal covers the path no handler can — setpriv arms it
// where util-linux offers one, and freePort stays the second wall.
const reaper = (() => {
    try {
        execSync('setpriv --pdeathsig SIGKILL true', { stdio: 'ignore' });
        return ['setpriv', '--pdeathsig', 'SIGKILL'];
    } catch {
        return []; // no setpriv — freePort alone stands, as before
    }
})();

const children = [];
let dying = false;

function killGroup(child, signal) {
    try {
        process.kill(-child.pid, signal); // negative pid = the group (detached below)
    } catch {
        try {
            child.kill(signal);
        } catch {
            /* already gone */
        }
    }
}

function run(name, color, command, args, cwd) {
    const [head, ...lead] = reaper.length > 0 ? reaper : [command];
    const child = spawn(head, reaper.length > 0 ? [...lead, command, ...args] : args, {
        cwd,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: true, // its own process group: npx wrappers' grandchildren die with it
    });
    const prefix = `\x1b[${color}m[${name}]\x1b[0m `;
    const pipe = stream => {
        let buffer = '';
        stream.on('data', chunk => {
            buffer += String(chunk);
            for (;;) {
                const cut = buffer.indexOf('\n');
                if (cut < 0) break;
                process.stdout.write(`${prefix}${prettyLog(buffer.slice(0, cut))}\n`);
                buffer = buffer.slice(cut + 1);
            }
        });
    };
    pipe(child.stdout);
    pipe(child.stderr);
    child.on('exit', (code, signal) => {
        if (dying) return;
        // Name the killer: "signal" alone hides SIGSEGV vs SIGKILL vs OOM —
        // the difference IS the diagnosis.
        console.log(`${prefix}exited (${signal !== null ? signal : `code ${code}`}) — stopping the other`);
        if (signal === 'SIGSEGV' || signal === 'SIGBUS' || signal === 'SIGILL' || signal === 'SIGABRT') {
            console.log(
                `${prefix}native crash — no JS stack exists; check \`dmesg | tail\` and the kernel core dump. ` +
                    'V8 fatal errors land in ./reports.',
            );
        }
        shutdown(code ?? 1);
    });
    children.push(child);
    return child;
}

function shutdown(code) {
    if (dying) return;
    dying = true;
    for (const child of children) killGroup(child, 'SIGTERM');
    // Escalate: whatever ignored SIGTERM gets the axe, then we leave.
    setTimeout(() => {
        for (const child of children) killGroup(child, 'SIGKILL');
        setTimeout(() => process.exit(code), 200).unref();
    }, 1500).unref();
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));
process.on('exit', () => {
    for (const child of children) killGroup(child, 'SIGKILL');
});

// ── infra: the dev stack's one external dependency ────────────────────────
// The embedder serves :8600 when EMBED_URL points there (the adapter's
// own default); 'stub' mounts the offline embedder and needs nothing. A
// down dependency must not greet the developer with a stack trace:
// probe, start the dev compose when it is OURS to start, and name the
// remedy when it is not.
function portOpen(host, port, timeoutMs = 700) {
    return new Promise(resolveOpen => {
        const socket = net.connect({ host, port });
        const done = answer => {
            socket.destroy();
            resolveOpen(answer);
        };
        socket.once('connect', () => done(true));
        socket.once('error', () => done(false));
        socket.setTimeout(timeoutMs, () => done(false));
    });
}

async function ensureInfra() {
    const fromEnvFile = dotenv();
    const embedUrl = process.env.EMBED_URL ?? fromEnvFile.EMBED_URL ?? 'http://127.0.0.1:8600/embed';
    if (embedUrl === 'stub') return;
    let endpoint;
    try {
        const url = new URL(embedUrl);
        endpoint = { host: url.hostname, port: Number(url.port.length > 0 ? url.port : url.protocol === 'https:' ? 443 : 80) };
    } catch {
        return; // a malformed url is the embedder's own refusal to explain
    }
    if (await portOpen(endpoint.host, endpoint.port)) return;
    const ours = (endpoint.host === 'localhost' || endpoint.host === '127.0.0.1') && endpoint.port === 8600;
    if (!ours) {
        console.error(`embedder at ${endpoint.host}:${endpoint.port} is unreachable — start it, then npm run dev`);
        process.exit(1);
    }
    console.log('embedder :8600 is down — starting the dev compose (npm run embed:up)… (the first run pulls the model — be patient)');
    try {
        execSync('docker compose -f infra/embed/compose.yaml up -d --wait', { cwd: ROOT, stdio: 'inherit' });
    } catch {
        console.error('could not start the embedder — is docker running? Then: npm run embed:up, and npm run dev again');
        process.exit(1);
    }
    for (let i = 0; i < 50 && !(await portOpen(endpoint.host, endpoint.port)); i++) {
        await new Promise(tick => setTimeout(tick, 200));
    }
    if (!(await portOpen(endpoint.host, endpoint.port))) {
        console.error('the embedder did not come up on :8600 — npm run embed:up, then npm run dev again');
        process.exit(1);
    }
}

// The identity service's database (cmd/auth.ts): the dev compose
// serves :5434 and is OURS to start; a database elsewhere is the
// deployment's own — probe it and name the remedy, never start it.
async function ensurePg() {
    let endpoint;
    try {
        const url = new URL(AUTH_DB);
        endpoint = { host: url.hostname, port: Number(url.port.length > 0 ? url.port : 5432) };
    } catch {
        return; // a malformed url is the auth service's own refusal to explain
    }
    if (await portOpen(endpoint.host, endpoint.port)) return;
    const ours = (endpoint.host === 'localhost' || endpoint.host === '127.0.0.1') && endpoint.port === 5434;
    if (!ours) {
        console.error(`postgres at ${endpoint.host}:${endpoint.port} is unreachable — start it, then npm run dev`);
        process.exit(1);
    }
    console.log('postgres :5434 is down — starting the dev compose (npm run pg:up)…');
    try {
        execSync('docker compose -f infra/pg/compose.yaml up -d --wait', { cwd: ROOT, stdio: 'inherit' });
    } catch {
        console.error('could not start postgres — is docker running? Then: npm run pg:up, and npm run dev again');
        process.exit(1);
    }
}

// ── go ─────────────────────────────────────────────────────────────────────
await ensureInfra();
await ensurePg();
await freePort(API_PORT);
await freePort(WEB_PORT);
await freePort(AUTH_PORT);

console.log(`ratchet dev — machine :${API_PORT}, app :${WEB_PORT}, auth :${AUTH_PORT}`);
if (process.env.RATCHET_TOKENS === undefined) {
    console.log(`token for the app: "${DEV_TOKEN}" (the operator — dev default, set RATCHET_TOKENS to override)`);
}

run('machine', '36', process.execPath, ['--env-file-if-exists=.env', 'cmd/serve.ts'], ROOT);
run('auth', '33', process.execPath, ['--env-file-if-exists=.env', 'cmd/auth.ts'], ROOT);
run('app', '35', 'npx', ['expo', 'start', '--web', '--port', WEB_PORT], join(ROOT, 'app'));
