// The residence contract — what "installed on a host" means, named
// once, platform-free. A platform is three answers: WHERE the machine's
// state lives (layout — the platform's own conventions, never invented
// ones), WHAT the supervisor reads (render — a unit, a plist, whatever
// the host's init speaks), and HOW the operator drives it (command sets
// — argv lists as DATA, so a --dry run prints exactly what a wet run
// executes and a test asserts them without a host). Everything here is
// pure: the host's facts arrive as an argument, never read ambiently —
// cmd/install.ts gathers them once and is the only impure half. A new
// platform is one more entry in PLATFORMS; nothing else learns its name.
//
// The composition is SERVICES, plural: the machine (cmd/serve.ts), the
// identity service (cmd/auth.ts) and the app window (cmd/app.ts) are
// three processes under one supervisor. The contract speaks in service
// ids; WHAT runs under an id (the argv) is the wizard's knowledge —
// this file only knows how a given host supervises a process.
export type Host = {
    platform: string; // process.platform verbatim — the registry key
    home: string;
    uid: number;
    user: string; // the login name — windows task principals speak names, not uids
    node: string; // the absolute node that runs the services
    nodeVersion: string; // process.versions.node — decides the strip-types flag
    repo: string; // the checkout the services run from
    env: Record<string, string | undefined>; // XDG overrides honored on linux
};

export type Layout = {
    data: string; // the archive and the operator planes — the ONE dir worth backing up
    config: string; // the env file's home
    envFile: string; // the operator's whole surface (env.example's native twin)
    logs: string | null; // null = the platform's own collector (journald)
};

// One process under the supervisor: an id (the contract's word), a
// description (the operator's eyes), an argv (the wizard's composition).
export type ServiceDef = { id: string; description: string; argv: string[] };

// A command is data: argv verbatim, plus whether its failure is the
// operation's failure. `optional` names the best-effort steps (a bootout
// before a bootstrap, a stop of what never ran) — the runner tolerates
// exactly what the platform tolerates, decided HERE, not in the runner.
export type Cmd = { argv: string[]; optional?: boolean };

export type Residence = {
    name: string; // the supervisor's name — for the operator's eyes
    layout(host: Host): Layout;
    servicePath(host: Host, id: string): string; // where the unit/plist for a service id lives
    render(host: Host, layout: Layout, service: ServiceDef): string;
    // The probe: one command whose failure means the supervisor itself
    // is unreachable — run before touching anything, so the refusal
    // names the remedy instead of half-installing.
    probe: { argv: string[]; broken: RegExp; remedy: string };
    install(host: Host, ids: string[]): Cmd[]; // after the files are written, in the given order
    uninstall(host: Host, ids: string[]): Cmd[]; // before the service files are removed
    start(host: Host, ids: string[]): Cmd[];
    stop(host: Host, ids: string[]): Cmd[];
    restart(host: Host, ids: string[]): Cmd[];
    status(host: Host, ids: string[]): Cmd[];
    logsHint(layout: Layout, id: string): string;
};

// Node < 23.6 strips types only behind the flag (README's own run
// note); the flag on a newer node is redundant, not wrong — but the
// unit should read clean where it can, so it rides only where needed.
export function needsStripFlag(version: string): boolean {
    const [major = 0, minor = 0] = version.split('.').map(Number);
    return major < 23 || (major === 23 && minor < 6);
}

// The layout-derived knobs — where the machine's state lands, aimed at
// the platform's data dir (the same set the deploy compose mounts).
// These ride the ENV FILE, never the service definition: the process
// environment a supervisor stamps outranks --env-file, so a
// knob in the unit would silently veto the operator's edit of the one
// surface they own. The wizard composes them into the env file; the
// unit stays a pure process definition.
export function planes(layout: Layout): [string, string][] {
    return [
        ['STORE', `${layout.data}/archive.jsonl`],
        ['SCHEDULE', `${layout.data}/intents.jsonl`],
        ['TASKS', `${layout.data}/tasks.jsonl`],
        ['JUDGE', `${layout.data}/verdicts.jsonl`],
        ['KEYRING', `${layout.data}/keyring`],
        ['LOG', 'json'],
    ];
}

// ── linux: systemd, the user manager ─────────────────────────────────
// A USER unit deliberately: the machine is the operator's, root owns
// nothing of it, and `systemctl --user` needs no privilege. The one
// systemd-ism worth knowing rides the install summary: without
// `loginctl enable-linger` a user manager dies with the last session.
// The machine keeps the short name 'ratchet';
// the siblings are ratchet-<id>.
const unitOf = (id: string) => (id === 'machine' ? 'ratchet' : `ratchet-${id}`);

// systemd's own quoting: a value with spaces rides in double quotes;
// backslashes and quotes escape. Applied to every ExecStart arg
// uniformly — a repo path with a space must not be the day this breaks.
function sdQuote(text: string): string {
    return /[\s"\\]/.test(text) ? `"${text.replace(/[\\"]/g, ch => `\\${ch}`)}"` : text;
}

const linux: Residence = {
    name: 'systemd',
    layout(host) {
        const dataHome = host.env.XDG_DATA_HOME ?? `${host.home}/.local/share`;
        const configHome = host.env.XDG_CONFIG_HOME ?? `${host.home}/.config`;
        const config = `${configHome}/ratchet`;
        return {
            data: `${dataHome}/ratchet`,
            config,
            envFile: `${config}/env`,
            logs: null, // journald IS the log plane here
        };
    },
    servicePath(host, id) {
        const configHome = host.env.XDG_CONFIG_HOME ?? `${host.home}/.config`;
        return `${configHome}/systemd/user/${unitOf(id)}.service`;
    },
    render(host, layout, service) {
        return [
            '# ratchet machine — written by cmd/install.ts; edits are honored',
            '# until the next install rewrites this file. The operator surface',
            `# is the env file (${layout.envFile}), not this unit.`,
            '[Unit]',
            `Description=${service.description}`,
            'After=network-online.target',
            '',
            '[Service]',
            `ExecStart=${service.argv.map(sdQuote).join(' ')}`,
            `WorkingDirectory=${sdQuote(host.repo)}`,
            'Restart=on-failure',
            'RestartSec=2',
            '',
            '[Install]',
            'WantedBy=default.target',
            '',
        ].join('\n');
    },
    probe: {
        argv: ['systemctl', '--user', 'is-system-running'],
        broken: /Failed to connect|has not been booted|command not found|No such file/i,
        remedy:
            'the systemd user manager is unreachable — on WSL enable systemd in /etc/wsl.conf ([boot] systemd=true) and restart the distro; elsewhere log in as the user (not bare sudo) so `systemctl --user` has a bus',
    },
    install: (_host, ids) => [
        { argv: ['systemctl', '--user', 'daemon-reload'] },
        ...ids.flatMap(id => [
            { argv: ['systemctl', '--user', 'enable', unitOf(id)] },
            { argv: ['systemctl', '--user', 'restart', unitOf(id)] }, // starts fresh, bounces a reinstall — one verb for both
        ]),
    ],
    uninstall: (_host, ids) => [
        ...ids.map(id => ({ argv: ['systemctl', '--user', 'disable', '--now', unitOf(id)], optional: true })),
        { argv: ['systemctl', '--user', 'daemon-reload'] },
    ],
    start: (_host, ids) => ids.map(id => ({ argv: ['systemctl', '--user', 'start', unitOf(id)] })),
    stop: (_host, ids) => ids.map(id => ({ argv: ['systemctl', '--user', 'stop', unitOf(id)] })),
    restart: (_host, ids) => ids.map(id => ({ argv: ['systemctl', '--user', 'restart', unitOf(id)] })),
    status: (_host, ids) => ids.map(id => ({ argv: ['systemctl', '--user', 'status', '--no-pager', unitOf(id)], optional: true })), // a stopped unit answers exit 3 — an answer, not a failure
    logsHint: (_layout, id) => `journalctl --user -u ${unitOf(id)} -f`,
};

// ── macos: launchd, the gui domain ───────────────────────────────────
// A LaunchAgent in the user's gui domain — the operator's machine, the
// operator's session; a LaunchDaemon would put root between the user
// and their own archive. launchd has no start/stop under KeepAlive:
// loaded IS running, so stop bootouts and start bootstraps — honest
// verbs for what actually happens.
const labelOf = (id: string) => `com.ratchet.${id}`;

function plistEscape(text: string): string {
    return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

const macos: Residence = {
    name: 'launchd',
    layout(host) {
        const data = `${host.home}/Library/Application Support/ratchet`;
        return {
            data,
            config: data, // macOS keeps an app's config beside its state — no XDG split to honor
            envFile: `${data}/env`,
            logs: `${host.home}/Library/Logs/ratchet`,
        };
    },
    servicePath(host, id) {
        return `${host.home}/Library/LaunchAgents/${labelOf(id)}.plist`;
    },
    render(host, layout, service) {
        const strings = (items: string[], pad: string) => items.map(item => `${pad}<string>${plistEscape(item)}</string>`).join('\n');
        return [
            '<?xml version="1.0" encoding="UTF-8"?>',
            '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
            `<!-- ${plistEscape(service.description)}: written by cmd/install.ts; the operator`,
            `     surface is the env file (${plistEscape(layout.envFile)}), not this plist. -->`,
            '<plist version="1.0">',
            '<dict>',
            '\t<key>Label</key>',
            `\t<string>${labelOf(service.id)}</string>`,
            '\t<key>ProgramArguments</key>',
            '\t<array>',
            strings(service.argv, '\t\t'),
            '\t</array>',
            '\t<key>WorkingDirectory</key>',
            `\t<string>${plistEscape(host.repo)}</string>`,
            // launchd's default PATH misses homebrew — exactly where an
            // operator's interpreters live; the computer inherits this.
            '\t<key>EnvironmentVariables</key>',
            '\t<dict>',
            '\t\t<key>PATH</key>',
            '\t\t<string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>',
            '\t</dict>',
            '\t<key>RunAtLoad</key>',
            '\t<true/>',
            '\t<key>KeepAlive</key>',
            '\t<dict>',
            '\t\t<key>SuccessfulExit</key>',
            '\t\t<false/>',
            '\t</dict>',
            '\t<key>StandardOutPath</key>',
            `\t<string>${plistEscape(`${layout.logs}/${service.id}.out.log`)}</string>`,
            '\t<key>StandardErrorPath</key>',
            `\t<string>${plistEscape(`${layout.logs}/${service.id}.err.log`)}</string>`,
            '</dict>',
            '</plist>',
            '',
        ].join('\n');
    },
    probe: {
        argv: ['launchctl', 'managername'],
        broken: /command not found|No such file/i,
        remedy: 'launchctl is unreachable — this does not look like a macOS session',
    },
    install: (host, ids) =>
        ids.flatMap(id => [
            { argv: ['launchctl', 'bootout', `gui/${host.uid}/${labelOf(id)}`], optional: true }, // a reinstall unloads the old body first; a fresh install has nothing to unload
            { argv: ['launchctl', 'bootstrap', `gui/${host.uid}`, macos.servicePath(host, id)] },
        ]),
    uninstall: (host, ids) => ids.map(id => ({ argv: ['launchctl', 'bootout', `gui/${host.uid}/${labelOf(id)}`], optional: true })),
    start: (host, ids) =>
        ids.flatMap(id => [
            { argv: ['launchctl', 'bootout', `gui/${host.uid}/${labelOf(id)}`], optional: true },
            { argv: ['launchctl', 'bootstrap', `gui/${host.uid}`, macos.servicePath(host, id)] },
        ]),
    stop: (host, ids) => ids.map(id => ({ argv: ['launchctl', 'bootout', `gui/${host.uid}/${labelOf(id)}`] })),
    restart: (host, ids) => ids.map(id => ({ argv: ['launchctl', 'kickstart', '-k', `gui/${host.uid}/${labelOf(id)}`] })),
    status: (host, ids) => ids.map(id => ({ argv: ['launchctl', 'print', `gui/${host.uid}/${labelOf(id)}`], optional: true })), // an unloaded service answers with an error text — still the answer
    logsHint: (layout, id) => `tail -f ${layout.logs}/${id}.err.log`,
};

// ── windows: the task scheduler, per-user ────────────────────────────
// schtasks with XML task definitions — the same shape as the other two
// residences: a rendered file per service, argv command sets over it.
// Chosen over a real Windows Service deliberately: services need admin
// and an SCM-speaking wrapper; a per-user scheduled task needs neither.
// The principal is S4U (run whether the user is logged on or not, no
// stored password) — S4U tasks run NON-interactively, so a node console
// never flashes a window. stdout/stderr would vanish under the task
// scheduler (it has no journald), so the action is cmd.exe redirecting
// both into a per-service log file — the layout's logs dir IS the log
// plane here.
function xmlEscape(text: string): string {
    return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

const windows: Residence = {
    name: 'schtasks',
    layout(host) {
        const local = host.env.LOCALAPPDATA ?? `${host.home}\\AppData\\Local`;
        const data = `${local}\\ratchet`;
        return {
            data,
            config: data,
            envFile: `${data}\\env`,
            logs: `${data}\\logs`,
        };
    },
    servicePath(host, id) {
        const local = host.env.LOCALAPPDATA ?? `${host.home}\\AppData\\Local`;
        return `${local}\\ratchet\\tasks\\${unitOf(id)}.xml`;
    },
    render(host, layout, service) {
        // cmd /c "<argv, each quoted> >> <log> 2>&1" — the doubled outer
        // quote is cmd.exe's own rule for a quoted command line that
        // itself begins with a quote.
        const line = `${service.argv.map(arg => `"${arg}"`).join(' ')} >> "${layout.logs}\\${service.id}.log" 2>&1`;
        return [
            '<?xml version="1.0" encoding="UTF-8"?>',
            `<!-- ${xmlEscape(service.description)}: written by cmd/install.ts; the operator`,
            `     surface is the env file (${xmlEscape(layout.envFile)}), not this task. -->`,
            '<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">',
            '\t<RegistrationInfo>',
            `\t\t<Description>${xmlEscape(service.description)}</Description>`,
            '\t</RegistrationInfo>',
            '\t<Triggers>',
            '\t\t<LogonTrigger>',
            '\t\t\t<Enabled>true</Enabled>',
            `\t\t\t<UserId>${xmlEscape(host.user)}</UserId>`,
            '\t\t</LogonTrigger>',
            '\t</Triggers>',
            '\t<Principals>',
            '\t\t<Principal id="Author">',
            `\t\t\t<UserId>${xmlEscape(host.user)}</UserId>`,
            '\t\t\t<LogonType>S4U</LogonType>',
            '\t\t\t<RunLevel>LeastPrivilege</RunLevel>',
            '\t\t</Principal>',
            '\t</Principals>',
            '\t<Settings>',
            '\t\t<MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>',
            '\t\t<DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>',
            '\t\t<StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>',
            '\t\t<StartWhenAvailable>true</StartWhenAvailable>',
            '\t\t<ExecutionTimeLimit>PT0S</ExecutionTimeLimit>', // a resident has no time limit
            '\t\t<RestartOnFailure>',
            '\t\t\t<Interval>PT1M</Interval>',
            '\t\t\t<Count>999</Count>',
            '\t\t</RestartOnFailure>',
            '\t</Settings>',
            '\t<Actions Context="Author">',
            '\t\t<Exec>',
            '\t\t\t<Command>C:\\Windows\\System32\\cmd.exe</Command>',
            `\t\t\t<Arguments>/c "${xmlEscape(line)}"</Arguments>`,
            '\t\t</Exec>',
            '\t</Actions>',
            '</Task>',
            '',
        ].join('\n');
    },
    probe: {
        argv: ['schtasks', '/Query', '/FO', 'LIST'],
        broken: /is not recognized|No such file|ENOENT/i,
        remedy: 'the task scheduler is unreachable — schtasks.exe did not answer; this does not look like a Windows session',
    },
    install: (host, ids) =>
        ids.flatMap(id => [
            { argv: ['schtasks', '/End', '/TN', unitOf(id)], optional: true }, // a reinstall stops the old body first
            { argv: ['schtasks', '/Create', '/TN', unitOf(id), '/XML', windows.servicePath(host, id), '/F'] },
            { argv: ['schtasks', '/Run', '/TN', unitOf(id)] },
        ]),
    uninstall: (_host, ids) =>
        ids.flatMap(id => [
            { argv: ['schtasks', '/End', '/TN', unitOf(id)], optional: true },
            { argv: ['schtasks', '/Delete', '/TN', unitOf(id), '/F'], optional: true },
        ]),
    start: (_host, ids) => ids.map(id => ({ argv: ['schtasks', '/Run', '/TN', unitOf(id)] })),
    stop: (_host, ids) => ids.map(id => ({ argv: ['schtasks', '/End', '/TN', unitOf(id)] })),
    restart: (_host, ids) =>
        ids.flatMap(id => [
            { argv: ['schtasks', '/End', '/TN', unitOf(id)], optional: true },
            { argv: ['schtasks', '/Run', '/TN', unitOf(id)] },
        ]),
    status: (_host, ids) => ids.map(id => ({ argv: ['schtasks', '/Query', '/TN', unitOf(id), '/V', '/FO', 'LIST'], optional: true })),
    logsHint: (layout, id) => `Get-Content -Wait "${layout.logs}\\${id}.log"`,
};

// The registry — keyed by process.platform verbatim. Extending the
// machine to a new host OS is one entry here plus its Residence above;
// cmd/install.ts and the tests learn it for free.
export const PLATFORMS: Record<string, Residence> = {
    linux,
    darwin: macos,
    win32: windows,
};

export function residence(platform: string): Residence | null {
    return PLATFORMS[platform] ?? null;
}
