import { planes, needsStripFlag, type Host, type Layout, type Residence, type Cmd, type ServiceDef } from './platform.ts';

// The wizard — kernel `make config` re-aimed at this machine: a fixed
// sequence of questions, each with an explanation, a default and a
// validation, walked one at a time with :b (back) and :q (quit) live at
// every prompt. PURE by construction: the steps are DATA, the answers
// accumulate in a ctx, and the two composers at the bottom turn answers
// into the env file and the install plan — so the whole conversation is
// provable in tests with a scripted io, and the interactive driver in
// cmd/install.ts is a thin readline loop. Nothing is written while the
// wizard runs: the plan applies only after the summary is confirmed,
// which is what makes quit-at-any-step honest.
//
// TWO walks over one step list. The SIMPLE walk (the default) asks the
// one question the machine cannot invent — the API key — and decides
// everything else by probing the world (autoAnswers below): docker
// found means the real embedder, the postgres archive, accounts and
// the web app; docker absent means the lite machine that still works.
// The ADVANCED walk (--advanced) opens every step. Both end at the
// same summary and the same one keystroke.
export type Ctx = {
    host: Host;
    layout: Layout;
    residenceName: string;
    prior: Record<string, string>; // the existing env file, parsed ({} on a fresh host)
    priorRaw: string | null; // its raw text — unmanaged keys survive a rewrite verbatim
    inherited: Record<string, Found>; // credentials found around the repo (shell env, repo .env) — adoptable defaults
    reconfigure: boolean;
    advanced: boolean; // false = the simple walk (one question); true = every step opens
    appExists: boolean; // app/package.json is present — the web app can be built at all
    appReady: boolean; // app/node_modules is present — the build toolchain stands
    appDist: boolean; // app/dist is present — a PREBUILT window (the desktop bundle ships one)
    hasDocker: () => boolean; // probed once, lazily — only the steps that need docker ask
    // The world probes — injected, so the wizard can refuse a doomed
    // choice AT THE QUESTION instead of failing mid-apply (compose
    // dying on a bind long after the summary said yes).
    // 'alive' = the thing we would start is ALREADY there and speaks its
    // own protocol (reuse it, start nothing); 'busy' = the port is held
    // by something else (refuse, name the remedy); 'free' = start it.
    probe: {
        embedder(): Promise<ProbeState>; // TEI answering /info on :8600?
        postgres(): Promise<ProbeState>; // our compose's credentials on :5434?
        auth(): Promise<ProbeState>; // our identity service answering /api/auth/ok on :8788?
        // 'alive' only when /healthz answers WITH the expected signature
        // body ('ratchet' | 'ratchet-app') — a foreign dev server that
        // 200s every path must read busy, never ours.
        listen(host: string, port: string, expect: string): Promise<ProbeState>;
    };
    probed: Record<string, ProbeState>; // the latest probe verdicts — the plan reads them synchronously
    mint: () => string; // the token mint, injected (deterministic in tests)
    minted?: string; // memoized so the summary and the apply see ONE token
    mintedSecret?: string; // AUTH_SECRET's twin of the same rule
    answers: Record<string, string>;
};

export type ProbeState = 'alive' | 'busy' | 'free';
export type Option = { value: string; label: string; hint?: string };
export type Step = {
    key: string;
    title: string;
    info?: boolean; // no answer — a page the operator reads and passes
    advanced?: boolean; // asked only on the --advanced walk; the simple walk auto-answers it
    secret?: boolean; // the terminal must not echo (keys, passphrases)
    allowEmpty?: boolean; // '' is a legal answer, not "take the default"
    when?: (ctx: Ctx) => boolean; // conditional steps skip silently, both directions
    body?: (ctx: Ctx) => string[];
    options?: (ctx: Ctx) => Option[]; // present = a numbered choice
    preset: (ctx: Ctx) => string; // Enter takes this
    validate?: (value: string, ctx: Ctx) => string | null | Promise<string | null>; // error text re-asks; async so a validation may probe the world
};

// One digest of the model wiring both the steps and the composer read —
// which env var carries the credential is the WIRE's fact, named once.
const KEY_VAR: Record<string, string> = { openrouter: 'OPENROUTER_API_KEY', anthropic: 'ANTHROPIC_API_KEY', custom: 'MODEL_KEY' };
// Where a credential may already live, nearest-first: the installed env
// file, then the world around this
// repo — the shell environment and the repo's .env, gathered by
// cmd/install.ts into ctx.inherited WITH their provenance. A key the
// operator already holds is a default to adopt, never a thing to retype.
export type Found = { value: string; source: string };
// An EMPTY prior value is a fill-me-later placeholder (the seeded
// `OPENROUTER_API_KEY=` line), not a held credential — it must not
// shadow a real key found in the world. Truthiness is the test.
const known = (ctx: Ctx, name: string): Found | null =>
    ctx.prior[name] ? { value: ctx.prior[name]!, source: 'your installed env file' } : (ctx.inherited[name] ?? null);
const knownKey = (ctx: Ctx) => known(ctx, KEY_VAR[ctx.answers.wire ?? ''] ?? '');
const isUrl = (value: string) => {
    try {
        return ['http:', 'https:'].includes(new URL(value).protocol);
    } catch {
        return false;
    }
};

export const STEPS: Step[] = [
    {
        key: 'welcome',
        info: true,
        title: 'the ratchet machine takes residence',
        preset: () => '',
        body: ctx => [
            `platform   ${ctx.host.platform} → ${ctx.residenceName}`,
            `archive    ${ctx.layout.data}`,
            `operator   ${ctx.layout.envFile}`,
            '',
            ...(ctx.advanced
                ? [
                      ctx.reconfigure
                          ? 'An existing installation was found: your current choices are the defaults — Enter keeps each one.'
                          : 'A few questions, then a summary. NOTHING is written until you confirm the summary.',
                  ]
                : [
                      // The simple walk: autoAnswers already probed the world —
                      // this page SHOWS the decisions so nothing is silent.
                      `decided for you (docker ${ctx.hasDocker() ? 'found' : 'not found'}):`,
                      `  embedder   ${ctx.answers.embed === 'docker' ? 'the real one (TEI in docker)' : 'offline stub (no docker needed)'}`,
                      `  archive    ${ctx.answers.store === 'docker' ? 'postgres in docker' : 'a journal file'}`,
                      `  accounts   ${ctx.answers.auth === 'on' ? 'on — sign up in the app' : 'off — the bearer token is the login'}`,
                      `  web app    ${ctx.answers.app === 'on' ? `served at http://localhost:${ctx.answers.appPort ?? '8080'}` : 'not served'}`,
                      '',
                      'One question follows. NOTHING is written until you confirm the summary.',
                      'Every knob above is tunable later: npm run service -- --advanced.',
                  ]),
            'At any prompt: Enter takes the default · :b goes back · :q quits and touches nothing.',
        ],
    },
    {
        key: 'token',
        advanced: true,
        title: 'who may speak',
        body: () => [
            'The machine refuses to start open: bearer tokens name who may',
            'connect (the app, curl, harnesses — Authorization: Bearer <token>).',
        ],
        options: ctx => [
            { value: 'mint', label: 'mint a fresh token', hint: 'shown once, at the end' },
            ...(ctx.prior.RATCHET_TOKENS !== undefined ? [{ value: 'keep', label: 'keep the current token(s)' }] : []),
            { value: 'custom', label: 'type my own' },
        ],
        preset: ctx => (ctx.prior.RATCHET_TOKENS !== undefined ? 'keep' : 'mint'),
    },
    {
        key: 'tokenValue',
        advanced: true,
        title: 'your token',
        when: ctx => ctx.answers.token === 'custom',
        body: () => ['Comma-separate several: tok (admin), tok=alice (member), tok=bob:admin.'],
        preset: () => '',
        validate: value => (value === '' ? 'a token cannot be empty' : /\s/.test(value) ? 'no spaces inside tokens' : null),
    },
    {
        key: 'bind',
        advanced: true,
        title: 'the wire',
        body: () => ['Where the machine listens. TLS is a reverse proxy’s job, deliberately (SECURITY.md).'],
        options: () => [
            { value: 'local', label: 'this machine only', hint: '127.0.0.1:9420' },
            { value: 'lan', label: 'the whole network', hint: '0.0.0.0:9420 — put TLS in front before the internet sees it' },
            { value: 'custom', label: 'custom host and port' },
        ],
        preset: ctx =>
            ctx.prior.HOST === '0.0.0.0' && (ctx.prior.PORT ?? '9420') === '9420' ? 'lan' : ctx.prior.HOST !== undefined || ctx.prior.PORT !== undefined ? 'custom' : 'local',
        validate: async (value, ctx) => {
            if (value === 'custom') return null; // the port step probes with the real numbers
            const state = (ctx.probed.listen = await ctx.probe.listen('127.0.0.1', '9420', 'ratchet'));
            if (state === 'free' || (state === 'alive' && ctx.reconfigure)) return null; // alive = the installed machine itself — the install restarts it
            return state === 'alive'
                ? 'a machine already answers on :9420 (a dev instance? npm run dev holds it) — stop it, or pick a custom port'
                : 'port 9420 is taken by something else — free it (ss -ltnp | grep 9420), or pick a custom port';
        },
    },
    {
        key: 'bindHost',
        advanced: true,
        title: 'listen address',
        when: ctx => ctx.answers.bind === 'custom',
        preset: ctx => ctx.prior.HOST ?? '127.0.0.1',
        validate: value => (value === '' ? 'an address is required' : null),
    },
    {
        key: 'bindPort',
        advanced: true,
        title: 'listen port',
        when: ctx => ctx.answers.bind === 'custom',
        preset: ctx => ctx.prior.PORT ?? '9420',
        validate: async (value, ctx) => {
            if (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > 65535) return 'a port is 1..65535';
            const state = (ctx.probed.listen = await ctx.probe.listen(ctx.answers.bindHost ?? '127.0.0.1', value, 'ratchet'));
            if (state === 'free' || (state === 'alive' && ctx.reconfigure)) return null;
            return state === 'alive' ? `a machine already answers on :${value} — stop it, or pick another port` : `port ${value} is taken — free it, or pick another`;
        },
    },
    {
        key: 'wire',
        advanced: true,
        title: 'the model',
        body: () => [
            'The model that thinks. Ids with ‘/’ route via OpenRouter, plain ids',
            'via Anthropic native; MODEL_URL mounts any OpenAI-compatible wire.',
        ],
        options: () => [
            { value: 'openrouter', label: 'OpenRouter', hint: 'one key, any vendor/model id' },
            { value: 'anthropic', label: 'Anthropic native', hint: 'claude ids, ANTHROPIC_API_KEY' },
            { value: 'custom', label: 'custom OpenAI-compatible wire', hint: 'a gateway, vLLM, Ollama — any URL' },
            { value: 'stub', label: 'offline stub', hint: 'no key, no thinking — plumbing-only try-out' },
        ],
        preset: ctx =>
            ctx.prior.MODEL === 'stub'
                ? 'stub'
                : known(ctx, 'MODEL_URL') !== null
                  ? 'custom'
                  : ctx.prior.ANTHROPIC_API_KEY !== undefined
                    ? 'anthropic'
                    : ctx.prior.OPENROUTER_API_KEY === undefined && ctx.inherited.ANTHROPIC_API_KEY !== undefined && ctx.inherited.OPENROUTER_API_KEY === undefined
                      ? 'anthropic' // the one key the world holds decides the default wire
                      : 'openrouter',
    },
    {
        key: 'wireUrl',
        advanced: true,
        title: 'the wire URL',
        when: ctx => ctx.answers.wire === 'custom',
        preset: ctx => known(ctx, 'MODEL_URL')?.value ?? '',
        validate: value => (isUrl(value) ? null : 'an http(s):// URL is required'),
    },
    {
        key: 'wireKey',
        title: 'the API key',
        secret: true,
        allowEmpty: true,
        when: ctx => ctx.answers.wire !== 'stub',
        body: ctx => {
            const have = knownKey(ctx);
            return [
                `Stored as ${KEY_VAR[ctx.answers.wire ?? ''] ?? 'MODEL_KEY'} in the env file (mode 600), nowhere else.`,
                have !== null
                    ? `Found in ${have.source} (…${have.value.slice(-4)}) — Enter adopts it.`
                    : 'Enter leaves it blank: the machine runs, but cannot think until you fill it in and restart.',
            ];
        },
        preset: ctx => knownKey(ctx)?.value ?? '',
        // The simple walk never asked which wire — the key's own shape
        // answers (adoptKey below). An advanced walk chose the wire out
        // loud; a paste never overrides a said thing.
        validate: (value, ctx) => {
            if (!ctx.advanced) adoptKey(ctx, value);
            return null;
        },
    },
    {
        key: 'model',
        advanced: true,
        title: 'the model id',
        when: ctx => ctx.answers.wire !== 'stub',
        body: ctx => [
            ctx.answers.wire === 'custom'
                ? 'Rides your wire verbatim — whatever the gateway serves under this name.'
                : 'Swappable later with one MODEL line in the env file.',
        ],
        preset: ctx => {
            // A model id the world already names is adopted — but only when
            // it would ROUTE over the chosen wire (a preset the next
            // validation refuses would force a retype, worse than none).
            const found = ctx.prior.MODEL ?? ctx.inherited.MODEL?.value;
            if (found !== undefined && found !== 'stub') {
                if (ctx.answers.wire === 'custom') return found;
                if (found.includes('/') === (ctx.answers.wire === 'openrouter')) return found;
            }
            return ctx.answers.wire === 'anthropic' ? 'claude-sonnet-4-5' : 'minimax/minimax-m3';
        },
        validate: (value, ctx) =>
            value === ''
                ? 'a model id is required'
                : ctx.answers.wire === 'openrouter' && !value.includes('/')
                  ? 'OpenRouter ids are vendor/model — an id without ‘/’ would route to Anthropic native'
                  : ctx.answers.wire === 'anthropic' && value.includes('/')
                    ? 'Anthropic-native ids carry no ‘/’ — that id would route to OpenRouter'
                    : null,
    },
    {
        key: 'embed',
        advanced: true,
        title: 'the embedder (memory)',
        body: () => [
            'Recall addresses the past by meaning; the embedder maps text to that',
            'space. The offline stub works with nothing installed, but recalls worse.',
        ],
        options: () => [
            { value: 'stub', label: 'offline stub', hint: 'zero dependencies, weaker recall' },
            { value: 'docker', label: 'real embedder in docker', hint: 'TEI + Qwen3, ~1 GB pull on first start' },
            { value: 'url', label: 'an embedder I already run', hint: 'any TEI-compatible /embed URL' },
        ],
        preset: ctx =>
            ctx.prior.EMBED_URL === undefined || ctx.prior.EMBED_URL === 'stub' ? 'stub' : ctx.prior.EMBED_URL.includes('127.0.0.1:8600') ? 'docker' : 'url',
        validate: async (value, ctx) => {
            if (value !== 'docker') return null;
            if (!ctx.hasDocker()) return 'docker is unreachable — start Docker (Desktop/daemon), or pick another option';
            const state = (ctx.probed.embedder = await ctx.probe.embedder());
            return state === 'busy'
                ? 'port 8600 is taken by something that does not answer as an embedder — free it (docker ps; ss -ltnp | grep 8600), or point option 3 at the embedder you already run. One still warming up also reads busy: give it a minute, then re-pick.'
                : null; // 'alive' = an embedder already serves there — reused, nothing to start
        },
    },
    {
        key: 'embedUrl',
        advanced: true,
        title: 'the embedder URL',
        when: ctx => ctx.answers.embed === 'url',
        preset: ctx => (ctx.prior.EMBED_URL !== undefined && ctx.prior.EMBED_URL !== 'stub' ? ctx.prior.EMBED_URL : ''),
        validate: value => (isUrl(value) ? null : 'an http(s):// URL is required'),
    },
    {
        key: 'store',
        advanced: true,
        title: 'the archive',
        body: () => [
            'The journal that IS the machine’s life: everything replays from it.',
            'A file needs nothing and moves later without loss (cmd/move.ts).',
        ],
        options: () => [
            { value: 'file', label: 'a journal file', hint: 'in the data dir — the right default' },
            { value: 'docker', label: 'postgres in docker', hint: 'the bundled compose, dev-grade credentials on 127.0.0.1:5434' },
            { value: 'url', label: 'my own postgres', hint: 'a postgres:// URL' },
        ],
        preset: ctx =>
            ctx.prior.STORE === undefined || !ctx.prior.STORE.startsWith('postgres') ? 'file' : ctx.prior.STORE.includes('localhost:5434') ? 'docker' : 'url',
        validate: async (value, ctx) => {
            if (value !== 'docker') return null;
            if (!ctx.hasDocker()) return 'docker is unreachable — start Docker (Desktop/daemon), or pick another option';
            const state = (ctx.probed.postgres = await ctx.probe.postgres());
            return state === 'busy'
                ? 'port 5434 is taken by something that does not accept the bundled compose’s credentials — free it (docker ps; ss -ltnp | grep 5434), or pick “my own postgres” with its URL'
                : null; // 'alive' = the bundled postgres already runs — reused, nothing to start
        },
    },
    {
        key: 'storeUrl',
        advanced: true,
        title: 'the postgres URL',
        when: ctx => ctx.answers.store === 'url',
        secret: true, // the URL carries a password
        preset: ctx => (ctx.prior.STORE?.startsWith('postgres') === true ? ctx.prior.STORE : ''),
        validate: value => (/^postgres(ql)?:\/\/.+/.test(value) ? null : 'a postgres:// URL is required'),
    },
    {
        key: 'auth',
        advanced: true,
        title: 'accounts (sign-in)',
        body: () => [
            'The identity service (Better Auth, its own process on :8788): the app',
            'gets email+password sign-up; bearer tokens keep working regardless.',
            'Accounts live in the bundled postgres, so this needs docker.',
        ],
        options: () => [
            { value: 'on', label: 'accounts on', hint: 'sign up / sign in from the app' },
            { value: 'off', label: 'bearer tokens only', hint: 'the token IS the login' },
        ],
        preset: ctx => (ctx.prior.AUTH_URL !== undefined || ctx.hasDocker() ? 'on' : 'off'),
        validate: async (value, ctx) => {
            if (value !== 'on') return null;
            if (!ctx.hasDocker()) return 'accounts keep their users in the bundled postgres — docker is unreachable, so tokens-only is the honest choice here';
            const pg = (ctx.probed.postgres = await ctx.probe.postgres());
            if (pg === 'busy') return 'port 5434 is taken by a postgres that is not the bundled one — free it, or pick tokens-only';
            const state = (ctx.probed.auth = await ctx.probe.auth());
            return state === 'busy' ? 'port 8788 is taken by something that is not our identity service — free it, or pick tokens-only' : null;
        },
    },
    {
        key: 'app',
        advanced: true,
        title: 'the web app',
        when: ctx => ctx.appExists,
        body: () => [
            'The chat window: exported once as a static web build and served beside',
            'the machine. Sign in with an account, or paste the bearer token.',
        ],
        options: () => [
            { value: 'on', label: 'serve the app', hint: 'a browser window on this machine' },
            { value: 'off', label: 'no app', hint: 'the machine still answers on its HTTP door (sdk/client.ts)' },
        ],
        preset: () => 'on',
    },
    {
        key: 'appPort',
        advanced: true,
        title: 'the app’s port',
        when: ctx => ctx.answers.app === 'on',
        preset: ctx => ctx.prior.APP_PORT ?? '8080',
        validate: async (value, ctx) => {
            if (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > 65535) return 'a port is 1..65535';
            const state = (ctx.probed.app = await ctx.probe.listen('127.0.0.1', value, 'ratchet-app'));
            if (state === 'free' || (state === 'alive' && ctx.reconfigure)) return null;
            return `port ${value} is taken — free it, or pick another`;
        },
    },
    {
        key: 'computer',
        advanced: true,
        title: 'the computer',
        body: ctx => [
            'The second, deterministic executor: call() runs shell lines and recorded',
            'tools. On the host it is a REAL boundary but NOT a jail — model-authored',
            'code runs on this machine as you (SECURITY.md names the trade).',
            ...(ctx.host.platform === 'win32' ? ['On Windows the host executor needs a POSIX shell it does not have —', 'the jail (Docker Desktop) is the way to execute here.'] : []),
        ],
        // The host executor dispatches bodies by #! — a POSIX fact; on
        // windows the honest options are the jail or nothing.
        options: ctx => [
            ...(ctx.host.platform === 'win32' ? [] : [{ value: 'host', label: 'host subprocess', hint: 'full power, named risk — the default' }]),
            { value: 'docker', label: 'docker jail', hint: 'resource walls; the container is the boundary' },
            { value: 'off', label: 'no computer', hint: 'the machine can think but not execute' },
        ],
        preset: ctx =>
            ctx.prior.COMPUTER === 'docker' || ctx.prior.COMPUTER === 'off'
                ? ctx.prior.COMPUTER
                : ctx.host.platform === 'win32'
                  ? ctx.hasDocker()
                      ? 'docker'
                      : 'off'
                  : 'host',
        validate: (value, ctx) => (value === 'docker' && !ctx.hasDocker() ? 'docker is unreachable — start Docker (Desktop/daemon), or pick another option' : null),
    },
    {
        key: 'computerImage',
        advanced: true,
        title: 'the jail’s world',
        when: ctx => ctx.answers.computer === 'docker',
        preset: ctx => ctx.prior.COMPUTER_IMAGE ?? 'debian:stable-slim',
        validate: value => (value === '' ? 'an image is required' : null),
    },
    {
        key: 'keyring',
        advanced: true,
        title: 'the keyring',
        body: () => [
            'A passphrase arms encrypted vaults: secrets pasted into chat are sealed',
            'and ride tool calls by NAME — never the journal. Optional; add later with',
            'KEYRING_KEY in the env file.',
        ],
        options: ctx => [
            ...(ctx.prior.KEYRING_KEY !== undefined
                ? [
                      { value: 'keep', label: 'keep the current passphrase' },
                      { value: 'set', label: 'change it' },
                      { value: 'off', label: 'remove it (vaults stay sealed on disk)' },
                  ]
                : [
                      { value: 'skip', label: 'not now' },
                      { value: 'set', label: 'set a passphrase' },
                  ]),
        ],
        preset: ctx => (ctx.prior.KEYRING_KEY !== undefined ? 'keep' : 'skip'),
    },
    {
        key: 'keyringKey',
        advanced: true,
        title: 'the passphrase',
        secret: true,
        when: ctx => ctx.answers.keyring === 'set',
        preset: () => '',
        validate: value => (value === '' ? 'a passphrase cannot be empty' : null),
    },
    {
        key: 'notify',
        advanced: true,
        title: 'notifications',
        allowEmpty: true,
        body: () => ['A webhook that hears task completions and fired intents (the machine’s', 'nights aimed at your mornings). Enter for none.'],
        preset: ctx => ctx.prior.NOTIFY_URL ?? '',
        validate: value => (value === '' || isUrl(value) ? null : 'an http(s):// URL, or empty for none'),
    },
];

// ── the driver ────────────────────────────────────────────────────────
// One loop, one input protocol: Enter = default, :b = back (to the last
// ANSWERED step — skipped ones stay invisible both ways), :q = quit
// (returns null; the caller wrote nothing, so quitting IS clean). After
// the last step the review callback prints the plan and the same
// protocol confirms it — back from the summary reopens the last step.
export type Io = {
    say(line: string): void;
    ask(prompt: string, secret?: boolean): Promise<string>;
};

export async function runWizard(ctx: Ctx, io: Io, review: () => string[]): Promise<Record<string, string> | null> {
    const trail: number[] = [];
    let at = 0;
    for (;;) {
        if (at >= STEPS.length) {
            io.say('');
            for (const line of review()) io.say(line);
            const raw = (await io.ask('\ninstall now? [Y = install · :b back · :q quit] ')).trim().toLowerCase();
            if (raw === ':q' || raw === 'q' || raw === 'n' || raw === 'no') return null;
            if (raw === ':b' || raw === 'b') {
                at = trail.pop() ?? 0;
                continue;
            }
            if (raw === '' || raw === 'y' || raw === 'yes' || raw === 'install') return ctx.answers;
            io.say('  Enter installs, :b goes back, :q quits.');
            continue;
        }
        const step = STEPS[at]!;
        if ((step.advanced === true && !ctx.advanced) || (step.when !== undefined && !step.when(ctx))) {
            at++;
            continue;
        }
        // The odometer: position over the steps VISIBLE right now — the
        // total honestly shrinks when a choice removes questions (the
        // stub wire drops two) and grows when one adds them.
        const visible = STEPS.filter(candidate => (candidate.advanced !== true || ctx.advanced) && (candidate.when === undefined || candidate.when(ctx)));
        const label = `step ${visible.indexOf(step) + 1}/${visible.length} · ${step.title}`;
        io.say('');
        io.say(`── ${label} ${'─'.repeat(Math.max(2, 58 - label.length))}`);
        for (const line of step.body?.(ctx) ?? []) io.say(`   ${line}`);
        const options = step.options?.(ctx);
        // The preset prefers what you answered before a :b — a revisited
        // step shows your own choice, not the factory's.
        const preset = ctx.answers[step.key] ?? step.preset(ctx);
        let prompt: string;
        if (options !== undefined) {
            const presetAt = Math.max(0, options.findIndex(option => option.value === preset)) + 1;
            options.forEach((option, index) => io.say(`   ${index + 1}) ${option.label}${option.hint !== undefined ? `  — ${option.hint}` : ''}`));
            prompt = `choice [${presetAt}] `;
        } else if (step.info === true) {
            prompt = 'Enter to continue ';
        } else if (step.secret === true) {
            prompt = `value [${preset !== '' ? 'Enter keeps the current one' : 'Enter for none yet'}] `;
        } else {
            prompt = `value [${preset === '' ? 'empty' : preset}] `;
        }
        let answered: string | null = null;
        let wentBack = false;
        for (;;) {
            const raw = (await io.ask(`   ${prompt}`, step.secret)).trim();
            if (raw === ':q') return null;
            if (raw === ':b') {
                const back = trail.pop();
                if (back !== undefined) {
                    at = back;
                    wentBack = true;
                } // at the first step :b stays put
                break;
            }
            if (step.info === true) break;
            let value: string;
            if (options !== undefined) {
                if (raw === '') value = preset;
                else if (/^\d+$/.test(raw) && options[Number(raw) - 1] !== undefined) value = options[Number(raw) - 1]!.value;
                else if (options.some(option => option.value === raw)) value = raw;
                else {
                    io.say(`   pick 1..${options.length}`);
                    continue;
                }
            } else {
                value = raw === '' && !(step.allowEmpty === true && preset === '') ? preset : raw;
            }
            const complaint = (await step.validate?.(value, ctx)) ?? null;
            if (complaint !== null) {
                io.say(`   ✗ ${complaint}`);
                continue;
            }
            answered = value;
            break;
        }
        if (wentBack) continue;
        if (answered !== null || step.info === true) {
            if (answered !== null) ctx.answers[step.key] = answered;
            trail.push(at);
            at++;
        }
    }
}

// One key, fully adopted: the wire follows the key's shape (sk-ant-* is
// Anthropic, sk-or-* is OpenRouter), the model follows the wire — a
// flipped wire must not keep an id that would route somewhere else.
// Shared by the wizard's key step and the desktop shell's key dialog
// (cmd/install.ts adopts RATCHET_SETUP_KEY through this same door).
export function adoptKey(ctx: Ctx, value: string): void {
    if (ctx.answers.wire === 'custom') {
        if (value !== '') ctx.answers.wireKey = value;
        return;
    }
    if (value.startsWith('sk-ant-')) ctx.answers.wire = 'anthropic';
    else if (value.startsWith('sk-or-')) ctx.answers.wire = 'openrouter';
    const model = ctx.answers.model;
    if (model === undefined || model === '' || model.includes('/') !== (ctx.answers.wire === 'openrouter')) {
        ctx.answers.model = ctx.answers.wire === 'anthropic' ? 'claude-sonnet-4-5' : 'minimax/minimax-m3';
    }
    if (value !== '') ctx.answers.wireKey = value;
}

// The automatic half — what the simple walk decides so it never has to
// ask. Every step's preset lands first (prior-aware: a reconfigure
// keeps its choices), then the world upgrades what a fresh install left
// at "safe": docker present turns the stub embedder and the file
// journal into the real embedder and postgres, arms accounts, serves
// the app; anything busy degrades GRACEFULLY with the probe recorded,
// never a refusal — the simple walk must always reach a working
// machine. `--defaults` and a non-TTY stdin run exactly this and stop.
export async function autoAnswers(ctx: Ctx): Promise<Record<string, string>> {
    for (const step of STEPS) {
        if (step.info === true) continue;
        if (step.when !== undefined && !step.when(ctx)) continue;
        ctx.answers[step.key] ??= step.preset(ctx);
    }
    const docker = ctx.hasDocker();
    // the embedder: fresh installs upgrade to the real one when docker serves
    if (ctx.prior.EMBED_URL === undefined && docker) {
        ctx.probed.embedder = await ctx.probe.embedder();
        ctx.answers.embed = ctx.probed.embedder === 'busy' ? 'stub' : 'docker';
    } else if (ctx.answers.embed === 'docker') {
        ctx.probed.embedder = await ctx.probe.embedder(); // refresh the reuse verdict
        if (ctx.probed.embedder === 'busy') ctx.answers.embed = 'stub';
    }
    // the archive: same upgrade, same graceful retreat
    if (ctx.prior.STORE === undefined && docker) {
        ctx.probed.postgres = await ctx.probe.postgres();
        ctx.answers.store = ctx.probed.postgres === 'busy' ? 'file' : 'docker';
    } else if (ctx.answers.store === 'docker') {
        ctx.probed.postgres = await ctx.probe.postgres();
        if (ctx.probed.postgres === 'busy') ctx.answers.store = 'file';
    }
    // accounts: on wherever the bundled postgres can stand and :8788 is ours or free
    if (ctx.answers.auth === 'on') {
        ctx.probed.postgres ??= docker ? await ctx.probe.postgres() : 'busy';
        ctx.probed.auth = docker && ctx.probed.postgres !== 'busy' ? await ctx.probe.auth() : 'busy';
        if (!docker || ctx.probed.postgres === 'busy' || ctx.probed.auth === 'busy') ctx.answers.auth = 'off';
    }
    // the app: a port is found, never fought over
    if (ctx.answers.app === 'on') {
        let port = Number(ctx.answers.appPort ?? 8080);
        for (let hop = 0; hop < 20; hop++, port++) {
            const state = (ctx.probed.app = await ctx.probe.listen('127.0.0.1', String(port), 'ratchet-app'));
            if (state === 'free' || (state === 'alive' && ctx.reconfigure)) break;
        }
        ctx.answers.appPort = String(port);
    }
    // the machine's own port: the same scan, from wherever prior left it
    {
        const bind = resolveBind(ctx);
        let port = Number(bind.port);
        for (let hop = 0; hop < 20; hop++, port++) {
            const state = (ctx.probed.listen = await ctx.probe.listen(bind.host, String(port), 'ratchet'));
            if (state === 'free' || (state === 'alive' && ctx.reconfigure)) break;
        }
        if (String(port) !== bind.port) {
            ctx.answers.bind = 'custom';
            ctx.answers.bindHost = bind.host;
            ctx.answers.bindPort = String(port);
        }
    }
    return ctx.answers;
}

// ── the composers: answers -> the env file, answers -> the plan ──────
export function parseEnv(text: string): Record<string, string> {
    const parsed: Record<string, string> = {};
    for (const line of text.split('\n')) {
        const cut = line.indexOf('=');
        if (line.trim().startsWith('#') || cut <= 0) continue;
        parsed[line.slice(0, cut).trim()] = line
            .slice(cut + 1)
            .trim()
            .replace(/^(["'])(.*)\1$/, '$2');
    }
    return parsed;
}

const quote = (value: string) => (/[\s#"']/.test(value) ? JSON.stringify(value) : value);
const line = (key: string, value: string) => `${key}=${quote(value)}`;

export function resolveToken(ctx: Ctx): string {
    const how = ctx.answers.token ?? 'mint';
    if (how === 'keep') return ctx.prior.RATCHET_TOKENS ?? '';
    if (how === 'custom') return ctx.answers.tokenValue ?? '';
    return (ctx.minted ??= ctx.mint());
}

export function resolveStore(ctx: Ctx): string {
    if (ctx.answers.store === 'docker') return 'postgres://ratchet:ratchet_dev@localhost:5434/ratchet';
    if (ctx.answers.store === 'url') return ctx.answers.storeUrl ?? '';
    return `${ctx.layout.data}/archive.jsonl`;
}

export function resolveBind(ctx: Ctx): { host: string; port: string } {
    if (ctx.answers.bind === 'lan') return { host: '0.0.0.0', port: '9420' };
    if (ctx.answers.bind === 'custom') return { host: ctx.answers.bindHost ?? '127.0.0.1', port: ctx.answers.bindPort ?? '9420' };
    return { host: '127.0.0.1', port: '9420' };
}

// The identity service's own knobs, derived once. AUTH_SECRET follows
// the token's rule: minted at first install, kept forever after.
export const AUTH_DB = 'postgres://ratchet:ratchet_dev@localhost:5434/ratchet_auth';
export const AUTH_PORT = '8788';
export function resolveAuthSecret(ctx: Ctx): string {
    return ctx.prior.AUTH_SECRET ?? (ctx.mintedSecret ??= ctx.mint());
}

// Every key this file owns; anything else in a pre-existing env file is
// the operator's own hand and survives the rewrite verbatim, at the end.
const MANAGED = new Set([
    'RATCHET_TOKENS', 'HOST', 'PORT',
    'MODEL', 'MODEL_URL', 'MODEL_KEY', 'OPENROUTER_API_KEY', 'ANTHROPIC_API_KEY',
    'EMBED_URL', 'STORE', 'SCHEDULE', 'TASKS', 'JUDGE', 'KEYRING', 'LOG',
    'COMPUTER', 'COMPUTER_IMAGE', 'KEYRING_KEY', 'NOTIFY_URL',
    'AUTH_DB', 'AUTH_SECRET', 'AUTH_URL', 'AUTH_PORT', 'AUTH_ORIGINS', 'CORS_ORIGINS',
    'APP_PORT', 'APP_DIST', 'APP_HOST',
]);

export function composeEnv(ctx: Ctx): string {
    const { answers, layout } = ctx;
    const bind = resolveBind(ctx);
    const out: string[] = [
        '# ratchet — the operator surface of the installed service, loaded on',
        '# every start (node --env-file-if-exists). Rewritten by the installer',
        '# (npm run service); your own keys below are kept. docs/CONFIG.md is',
        '# the full knob reference. Credentials live here: keep it mode 600.',
        '',
        '# who may speak',
        line('RATCHET_TOKENS', resolveToken(ctx)),
    ];
    if (bind.host !== '127.0.0.1' || bind.port !== '9420') {
        out.push(line('HOST', bind.host), line('PORT', bind.port));
    }
    out.push('', '# the model');
    if (answers.wire === 'stub') {
        out.push('MODEL=stub');
    } else {
        if (answers.wire === 'custom') out.push(line('MODEL_URL', answers.wireUrl ?? ''));
        out.push(line(KEY_VAR[answers.wire ?? 'openrouter'] ?? 'MODEL_KEY', answers.wireKey ?? ''));
        out.push(line('MODEL', answers.model ?? 'minimax/minimax-m3'));
    }
    out.push('', '# the embedder');
    out.push(line('EMBED_URL', answers.embed === 'docker' ? 'http://127.0.0.1:8600/embed' : answers.embed === 'url' ? (answers.embedUrl ?? '') : 'stub'));
    out.push(
        '',
        '# the archive and the planes (layout-derived — move them together)',
        line('STORE', resolveStore(ctx)),
        ...planes(layout)
            .filter(([key]) => key !== 'STORE')
            .map(([key, value]) => line(key, value)),
    );
    if (answers.computer === 'docker' || answers.computer === 'off') {
        out.push('', '# the computer');
        out.push(line('COMPUTER', answers.computer));
        if (answers.computer === 'docker') out.push(line('COMPUTER_IMAGE', answers.computerImage ?? 'debian:stable-slim'));
    }
    const keyringKey = answers.keyring === 'set' ? (answers.keyringKey ?? '') : answers.keyring === 'keep' ? (ctx.prior.KEYRING_KEY ?? '') : '';
    if (keyringKey !== '') out.push('', '# the keyring', line('KEYRING_KEY', keyringKey));
    if ((answers.notify ?? '') !== '') out.push('', '# notifications', line('NOTIFY_URL', answers.notify!));
    if (answers.auth === 'on') {
        out.push(
            '',
            '# accounts — the identity service (cmd/auth.ts); the machine honors',
            '# its sessions via AUTH_URL. The wall is the session/token, so the',
            '# browser origins stay open — name them here to close the list.',
            line('AUTH_DB', AUTH_DB),
            line('AUTH_SECRET', resolveAuthSecret(ctx)),
            line('AUTH_URL', `http://127.0.0.1:${AUTH_PORT}`),
            line('AUTH_PORT', AUTH_PORT),
            line('AUTH_ORIGINS', '*'),
        );
    }
    if (answers.auth === 'on' || answers.app === 'on') out.push(line('CORS_ORIGINS', '*'));
    if (answers.app === 'on') {
        out.push(
            '',
            '# the app window — a static web build served by cmd/app.ts',
            line('APP_PORT', answers.appPort ?? '8080'),
            line('APP_DIST', `${ctx.host.repo}/app/dist`),
            ...(bind.host === '0.0.0.0' ? [line('APP_HOST', '0.0.0.0')] : []),
        );
    }
    // The operator's own keys, carried verbatim — a rewrite that ate a
    // hand-set BURST_BUDGET would teach people not to trust the wizard.
    const kept = (ctx.priorRaw ?? '')
        .split('\n')
        .filter(raw => {
            const cut = raw.indexOf('=');
            return cut > 0 && !raw.trim().startsWith('#') && !MANAGED.has(raw.slice(0, cut).trim());
        });
    if (kept.length > 0) out.push('', '# kept from your previous configuration', ...kept);
    out.push('');
    return out.join('\n');
}

// The plan — everything the apply will do, as data: reviewable before,
// replayable in tests, printable under --dry. Infra (containers, the
// app's build) runs BEFORE the services so their first boot finds the
// world ready.
export type Plan = {
    dirs: string[];
    files: { path: string; body: string; mode?: number }[];
    infra: { argv: string[]; why: string; cwd?: string; env?: Record<string, string> }[];
    services: ServiceDef[]; // in start order
    commands: Cmd[];
    health: { name: string; url: string }[]; // polled in order until each answers
    appUrl: string | null;
    token: string;
    tokenMinted: boolean;
};

// The composition's service ids, in start order — the ONE list the
// verbs (start/stop/status/uninstall) sweep over.
export const SERVICE_IDS = ['auth', 'machine', 'app'];

export function buildPlan(ctx: Ctx, residence: Residence): Plan {
    const bind = resolveBind(ctx);
    const auth = ctx.answers.auth === 'on';
    const app = ctx.answers.app === 'on';
    const appPort = ctx.answers.appPort ?? '8080';
    const compose = (name: string, why: string) => ({
        argv: ['docker', 'compose', '-f', `${ctx.host.repo}/infra/${name}/compose.yaml`, 'up', '-d', '--wait'],
        why,
    });
    // One argv shape for every service: the installing node, the env
    // file as the shared operator surface, the entry.
    const nodeArgv = (script: string) => [
        ctx.host.node,
        ...(needsStripFlag(ctx.host.nodeVersion) ? ['--experimental-strip-types'] : []),
        `--env-file-if-exists=${ctx.layout.envFile}`,
        `${ctx.host.repo}/cmd/${script}`,
    ];
    const services: ServiceDef[] = [
        ...(auth ? [{ id: 'auth', description: 'ratchet identity (cmd/auth.ts)', argv: nodeArgv('auth.ts') }] : []),
        { id: 'machine', description: 'ratchet machine (cmd/serve.ts)', argv: nodeArgv('serve.ts') },
        ...(app ? [{ id: 'app', description: 'ratchet app window (cmd/app.ts)', argv: nodeArgv('app.ts') }] : []),
    ];
    return {
        dirs: [ctx.layout.data, ...(ctx.layout.logs !== null ? [ctx.layout.logs] : [])],
        files: [
            { path: ctx.layout.envFile, body: composeEnv(ctx), mode: 0o600 },
            ...services.map(service => ({ path: residence.servicePath(ctx.host, service.id), body: residence.render(ctx.host, ctx.layout, service) })),
        ],
        // 'alive' means the thing we would start is already there and
        // answering — starting it again is at best a no-op and at worst
        // the port-bind failure the probes exist to prevent. Reuse it.
        // The bundled postgres serves the archive AND the accounts, so
        // either need raises it.
        infra: [
            ...(ctx.answers.embed === 'docker' && ctx.probed.embedder !== 'alive' ? [compose('embed', 'the embedder (first start pulls the model — be patient)')] : []),
            ...((ctx.answers.store === 'docker' || auth) && ctx.probed.postgres !== 'alive' ? [compose('pg', 'the postgres for the archive and the accounts')] : []),
            // The window's build: a toolchain present (dev checkout) always
            // rebuilds — the machine's ACTUAL address is baked in, and the
            // window must not knock at :9420 when the scan chose :9421. No
            // toolchain and no dist means a fresh clone: install and build
            // once. No toolchain but a dist means the desktop bundle
            // shipped a PREBUILT window — reused as-is, nothing to run.
            ...(app && !ctx.appReady && !ctx.appDist
                ? [{ argv: ['npm', 'install', '--no-audit', '--no-fund'], why: 'the app’s dependencies (first time only)', cwd: `${ctx.host.repo}/app` }]
                : []),
            ...(app && (ctx.appReady || !ctx.appDist)
                ? [
                      {
                          argv: ['npx', 'expo', 'export', '--platform', 'web', '--output-dir', 'dist'],
                          why: 'the app’s web build',
                          cwd: `${ctx.host.repo}/app`,
                          env: { EXPO_PUBLIC_RATCHET_URL: `http://localhost:${bind.port}` },
                      },
                  ]
                : []),
        ],
        services,
        commands: residence.install(ctx.host, services.map(service => service.id)),
        health: [
            ...(auth ? [{ name: 'accounts', url: `http://127.0.0.1:${AUTH_PORT}/api/auth/ok` }] : []),
            { name: 'the machine', url: `http://${bind.host === '0.0.0.0' ? '127.0.0.1' : bind.host}:${bind.port}/healthz` },
            ...(app ? [{ name: 'the app', url: `http://127.0.0.1:${appPort}/healthz` }] : []),
        ],
        appUrl: app ? `http://localhost:${appPort}` : null,
        token: resolveToken(ctx),
        tokenMinted: (ctx.answers.token ?? 'mint') === 'mint',
    };
}

// The summary the wizard shows before asking for the one irreversible
// keystroke — choices first, then the exact writes and commands, with
// every secret masked (the token by design shows: it is the operator's
// to carry away).
export function review(ctx: Ctx, plan: Plan): string[] {
    const { answers } = ctx;
    const bind = resolveBind(ctx);
    const said: string[] = ['── the plan ─────────────────────────────────────────────────'];
    said.push(`   listen     ${bind.host}:${bind.port}`);
    said.push(`   tokens     ${plan.tokenMinted ? 'minted fresh (shown after install)' : answers.token === 'keep' ? 'kept' : 'yours'}`);
    said.push(
        `   model  ${answers.wire === 'stub' ? 'offline stub' : `${answers.model} via ${answers.wire}${answers.wire === 'custom' ? ` (${answers.wireUrl})` : ''}${(answers.wireKey ?? '') === '' ? ' — KEY NOT SET YET' : ''}`}`,
    );
    said.push(
        `   embedder   ${answers.embed === 'docker' ? `TEI in docker (127.0.0.1:8600)${ctx.probed.embedder === 'alive' ? ' — already answering, reused' : ''}` : answers.embed === 'url' ? answers.embedUrl : 'offline stub'}`,
    );
    said.push(
        `   archive    ${answers.store === 'file' ? `${ctx.layout.data}/archive.jsonl` : answers.store === 'docker' ? `postgres in docker (127.0.0.1:5434)${ctx.probed.postgres === 'alive' ? ' — already running, reused' : ''}` : 'your postgres (URL masked)'}`,
    );
    said.push(`   accounts   ${answers.auth === 'on' ? `on — sign up in the app (Better Auth on :${AUTH_PORT})` : 'off — the bearer token is the login'}`);
    said.push(`   web app    ${plan.appUrl ?? 'not served'}`);
    said.push(`   computer   ${answers.computer === 'docker' ? `docker jail (${answers.computerImage})` : answers.computer === 'off' ? 'off' : 'host subprocess'}`);
    said.push(`   keyring    ${answers.keyring === 'set' ? 'passphrase set (masked)' : answers.keyring === 'keep' ? 'kept' : 'not armed'}`);
    said.push(`   notify     ${(answers.notify ?? '') === '' ? 'none' : answers.notify}`);
    said.push('');
    said.push('   it will:');
    for (const dir of plan.dirs) said.push(`     mkdir  ${dir}`);
    for (const file of plan.files) said.push(`     write  ${file.path}${file.mode !== undefined ? '  (mode 600)' : ''}`);
    for (const { argv, why } of plan.infra) said.push(`     $ ${argv.join(' ')}   # ${why}`);
    for (const { argv } of plan.commands) said.push(`     $ ${argv.join(' ')}`);
    for (const { name, url } of plan.health) said.push(`     wait for ${name} at ${url}`);
    return said;
}
