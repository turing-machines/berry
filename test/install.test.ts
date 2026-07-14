import test from 'node:test';
import assert from 'node:assert/strict';
import { PLATFORMS, residence, needsStripFlag, type Host, type ServiceDef } from '../cmd/platform.ts';

// The residence contract is pure by construction (cmd/platform.ts):
// every fact rides in as a Host, so BOTH platforms are provable from
// any CI box — no systemd, no launchd, no root. What the tests pin is
// the contract itself: the layouts honor the platform's conventions,
// the rendered definitions carry the process and nothing else, the
// command sets are data a --dry run prints verbatim.
const fakeHost = (platform: string, env: Record<string, string> = {}): Host => ({
    platform,
    home: platform === 'win32' ? 'C:\\Users\\op' : '/home/op',
    uid: 501,
    user: 'op',
    node: platform === 'win32' ? 'C:\\berry\\node.exe' : '/usr/bin/node',
    nodeVersion: '24.0.0',
    repo: platform === 'win32' ? 'C:\\berry\\src' : '/srv/ratchet-machine',
    env,
});

const machine: ServiceDef = {
    id: 'machine',
    description: 'ratchet machine (cmd/serve.ts)',
    argv: ['/usr/bin/node', '--env-file-if-exists=/home/op/.config/ratchet/env', '/srv/ratchet-machine/cmd/serve.ts'],
};

test('the registry: linux, darwin and win32 have residences, the rest refuse by name', () => {
    assert.equal(residence('linux')?.name, 'systemd');
    assert.equal(residence('darwin')?.name, 'launchd');
    assert.equal(residence('win32')?.name, 'schtasks');
    assert.equal(residence('freebsd'), null);
    // the registry IS the support list — a new platform lands as one entry
    assert.deepEqual(Object.keys(PLATFORMS).sort(), ['darwin', 'linux', 'win32']);
});

test('linux layout: XDG defaults, XDG overrides honored, unit paths per service', () => {
    const home = residence('linux')!;
    const bare = home.layout(fakeHost('linux'));
    assert.equal(bare.data, '/home/op/.local/share/ratchet');
    assert.equal(bare.envFile, '/home/op/.config/ratchet/env');
    assert.equal(bare.logs, null); // journald is the log plane

    assert.equal(home.servicePath(fakeHost('linux'), 'machine'), '/home/op/.config/systemd/user/ratchet.service');
    assert.equal(home.servicePath(fakeHost('linux'), 'auth'), '/home/op/.config/systemd/user/ratchet-auth.service');
    assert.equal(home.servicePath(fakeHost('linux'), 'app'), '/home/op/.config/systemd/user/ratchet-app.service');

    const xdgHost = fakeHost('linux', { XDG_DATA_HOME: '/data', XDG_CONFIG_HOME: '/conf' });
    const xdg = home.layout(xdgHost);
    assert.equal(xdg.data, '/data/ratchet');
    assert.equal(xdg.envFile, '/conf/ratchet/env');
    assert.equal(home.servicePath(xdgHost, 'machine'), '/conf/systemd/user/ratchet.service');
});

test('macos layout: the Library conventions, config beside the data, labels per service', () => {
    const home = residence('darwin')!;
    const layout = home.layout(fakeHost('darwin'));
    assert.equal(layout.data, '/home/op/Library/Application Support/ratchet');
    assert.equal(layout.envFile, '/home/op/Library/Application Support/ratchet/env');
    assert.equal(layout.logs, '/home/op/Library/Logs/ratchet');
    assert.equal(home.servicePath(fakeHost('darwin'), 'machine'), '/home/op/Library/LaunchAgents/com.ratchet.machine.plist');
    assert.equal(home.servicePath(fakeHost('darwin'), 'auth'), '/home/op/Library/LaunchAgents/com.ratchet.auth.plist');
});

test('both renders carry the process and NO knobs — the env file is the one surface', () => {
    for (const platform of ['linux', 'darwin']) {
        const host = fakeHost(platform);
        const home = residence(platform)!;
        const layout = home.layout(host);
        const body = home.render(host, layout, machine);
        assert.ok(body.includes('/usr/bin/node'), `${platform}: the installing node runs the service`);
        assert.ok(body.includes('--env-file-if-exists=') && body.includes('/home/op/.config/ratchet/env'), `${platform}: the env file is the operator surface`);
        assert.ok(body.includes('/srv/ratchet-machine/cmd/serve.ts'), `${platform}: serve is the entry`);
        // The knobs live in the env FILE alone: a knob stamped into the
        // unit outranks --env-file (process env wins) and would silently
        // veto the operator's edits — the definition stays a pure process.
        for (const plane of ['STORE', 'SCHEDULE', 'TASKS', 'JUDGE', 'KEYRING']) {
            assert.ok(!body.includes(plane), `${platform}: ${plane} must NOT ride the definition — it would outrank the env file`);
        }
    }
});

test('linux render: systemd quoting survives a path with spaces', () => {
    const host = { ...fakeHost('linux'), repo: '/srv/my machine' };
    const spaced: ServiceDef = { ...machine, argv: ['/usr/bin/node', '/srv/my machine/cmd/serve.ts'] };
    const body = residence('linux')!.render(host, residence('linux')!.layout(host), spaced);
    assert.ok(body.includes('"/srv/my machine/cmd/serve.ts"'), 'a spaced arg rides in quotes');
    assert.ok(body.includes('WorkingDirectory="/srv/my machine"'));
    assert.ok(body.includes('Restart=on-failure'));
});

test('macos render: a well-formed plist, xml entities escaped, per-service logs, restart-on-failure', () => {
    const host = { ...fakeHost('darwin'), repo: '/srv/a<b>&c' };
    const home = residence('darwin')!;
    const body = home.render(host, home.layout(host), { ...machine, id: 'auth' });
    assert.ok(body.startsWith('<?xml'));
    assert.ok(body.includes('WorkingDirectory') && body.includes('/srv/a&lt;b&gt;&amp;c'), 'xml entities escape');
    assert.ok(body.includes('<string>com.ratchet.auth</string>'), 'the label follows the service id');
    assert.ok(body.includes('auth.out.log') && body.includes('auth.err.log'), 'each service owns its log files');
    assert.ok(body.includes('<key>KeepAlive</key>'));
    assert.ok(body.includes('<key>SuccessfulExit</key>'), 'restart on failure, not on clean exit');
    assert.ok(!body.includes('<string></string>'), 'no empty strings leak into the plist');
});

test('win32 layout: LOCALAPPDATA conventions, task xml per service, logs are files', () => {
    const home = residence('win32')!;
    const layout = home.layout(fakeHost('win32'));
    assert.equal(layout.data, 'C:\\Users\\op\\AppData\\Local\\ratchet');
    assert.equal(layout.envFile, 'C:\\Users\\op\\AppData\\Local\\ratchet\\env');
    assert.equal(layout.logs, 'C:\\Users\\op\\AppData\\Local\\ratchet\\logs', 'the task scheduler has no journald — files are the log plane');
    assert.equal(home.servicePath(fakeHost('win32'), 'machine'), 'C:\\Users\\op\\AppData\\Local\\ratchet\\tasks\\ratchet.xml');
    assert.equal(home.servicePath(fakeHost('win32'), 'auth'), 'C:\\Users\\op\\AppData\\Local\\ratchet\\tasks\\ratchet-auth.xml');
});

test('win32 render: an S4U task (no console window), restart-on-failure, output into the log file', () => {
    const home = residence('win32')!;
    const host = fakeHost('win32');
    const service: ServiceDef = {
        id: 'machine',
        description: 'ratchet machine (cmd/serve.ts)',
        argv: ['C:\\berry\\node.exe', '--env-file-if-exists=C:\\Users\\op\\AppData\\Local\\ratchet\\env', 'C:\\berry\\src\\cmd\\serve.ts'],
    };
    const body = home.render(host, home.layout(host), service);
    assert.ok(body.includes('<LogonType>S4U</LogonType>'), 'S4U runs non-interactively — no console flashes at the user');
    assert.ok(body.includes('<UserId>op</UserId>'), 'the principal is the login name');
    assert.ok(body.includes('<RestartOnFailure>'), 'the supervisor restarts a fallen service');
    assert.ok(body.includes('<ExecutionTimeLimit>PT0S</ExecutionTimeLimit>'), 'a resident has no time limit');
    assert.ok(body.includes('machine.log'), 'stdout/stderr land in the per-service log');
    assert.ok(body.includes('"C:\\berry\\node.exe"') && body.includes('serve.ts'), 'the argv rides quoted through cmd /c');
    for (const plane of ['STORE', 'SCHEDULE', 'TASKS', 'KEYRING']) {
        assert.ok(!body.includes(`${plane}=`), `${plane} must NOT ride the task — the env file is the one surface`);
    }
});

test('win32 command sets: create-from-xml, run/end verbs, absence tolerated', () => {
    const home = residence('win32')!;
    const host = fakeHost('win32');
    const flat = home.install(host, ['machine']).map(({ argv }) => argv.join(' ')).join('\n');
    assert.ok(flat.includes('/Create /TN ratchet /XML C:\\Users\\op\\AppData\\Local\\ratchet\\tasks\\ratchet.xml /F'));
    assert.ok(flat.includes('/Run /TN ratchet'), 'a logon trigger alone would wait for the next logon — install starts NOW');
    assert.ok(home.uninstall(host, ['machine', 'app']).every(({ optional }) => optional === true), 'uninstall tolerates what never was');
});

test('the strip-types flag is a fact of the node version', () => {
    assert.equal(needsStripFlag('22.11.0'), true);
    assert.equal(needsStripFlag('23.5.0'), true);
    assert.equal(needsStripFlag('23.6.0'), false);
    assert.equal(needsStripFlag('24.1.0'), false);
});

test('command sets are data over service ids, and the destructive tolerances are named', () => {
    const ids = ['auth', 'machine', 'app'];
    for (const platform of ['linux', 'darwin']) {
        const home = residence(platform)!;
        const host = fakeHost(platform);
        for (const verb of ['install', 'uninstall', 'start', 'stop', 'restart', 'status'] as const) {
            const commands = home[verb](host, ids);
            assert.ok(commands.length >= ids.length, `${platform}: ${verb} touches every service`);
            for (const { argv } of commands) {
                assert.ok(argv.length > 0 && argv.every(part => typeof part === 'string'), `${platform}: ${verb} is argv data`);
            }
        }
        // uninstalling what was never installed must not fail the verb
        assert.ok(home.uninstall(host, ids).every(({ argv, optional }) => optional === true || !argv.includes('bootout')), `${platform}: uninstall tolerates absence`);
    }
});

test('launchd drives the gui domain of the host uid, and the plists it wrote', () => {
    const home = residence('darwin')!;
    const host = fakeHost('darwin');
    const flat = home.install(host, ['machine', 'app']).map(({ argv }) => argv.join(' ')).join('\n');
    assert.ok(flat.includes('gui/501'), 'the uid is the domain, never hardcoded');
    assert.ok(flat.includes(home.servicePath(host, 'machine')) && flat.includes(home.servicePath(host, 'app')), 'bootstrap loads the plists the installer wrote');
});
