// Berry — the desktop shell. The machine is NOT in here: on first run
// this shell unpacks its payload (the backend source + a standalone
// Node runtime) beside the archive and hands the wheel to the SAME
// installer everything else uses (src/cmd/install.ts) — systemd user
// units, LaunchAgents or scheduled tasks, decided by the installer's
// own platform contract. The machine then lives under the OS
// supervisor, with or without this window: Berry is the glass, closing
// it stops nothing (GOAL.md: the wire renders, it never thinks).
const { app, BrowserWindow, Menu, WebContentsView, dialog, shell, ipcMain } = require('electron');
const { spawn } = require('node:child_process');
const { existsSync, mkdirSync, cpSync, copyFileSync, readFileSync, rmSync, chmodSync } = require('node:fs');
const { join, dirname } = require('node:path');
const os = require('node:os');

// ── where things live (mirrors cmd/platform.ts layouts) ──────────────
const HOME = os.homedir();
const ROOT =
    process.platform === 'win32'
        ? join(process.env.LOCALAPPDATA ?? join(HOME, 'AppData', 'Local'), 'ratchet')
        : process.platform === 'darwin'
          ? join(HOME, 'Library', 'Application Support', 'ratchet')
          : join(process.env.XDG_DATA_HOME ?? join(HOME, '.local', 'share'), 'ratchet');
const ENV_FILE =
    process.platform === 'linux' ? join(process.env.XDG_CONFIG_HOME ?? join(HOME, '.config'), 'ratchet', 'env') : join(ROOT, 'env');
const SRC = join(ROOT, 'src');
const RUNTIME = join(ROOT, 'runtime');
const NODE_BIN = join(RUNTIME, process.platform === 'win32' ? 'node.exe' : 'node');
const PAYLOAD = app.isPackaged ? join(process.resourcesPath, 'payload') : join(__dirname, 'payload');

const parseEnv = text => {
    const parsed = {};
    for (const line of text.split('\n')) {
        const cut = line.indexOf('=');
        if (line.trim().startsWith('#') || cut <= 0) continue;
        parsed[line.slice(0, cut).trim()] = line
            .slice(cut + 1)
            .trim()
            .replace(/^(["'])(.*)\1$/, '$2');
    }
    return parsed;
};
const readEnv = () => (existsSync(ENV_FILE) ? parseEnv(readFileSync(ENV_FILE, 'utf8')) : null);
const payloadVersion = () => {
    try {
        return readFileSync(join(PAYLOAD, 'VERSION'), 'utf8').trim();
    } catch {
        return 'dev';
    }
};
const installedVersion = () => {
    try {
        return readFileSync(join(SRC, 'VERSION'), 'utf8').trim();
    } catch {
        return null;
    }
};

// The payload lands where the services can run from — an AppImage or a
// .app is MOUNTED only while the shell runs, so services must never
// point into it. Copy, don't reference.
function syncPayload(log) {
    log(`unpacking the machine (${payloadVersion()})…`);
    mkdirSync(ROOT, { recursive: true });
    rmSync(SRC, { recursive: true, force: true });
    cpSync(join(PAYLOAD, 'src'), SRC, { recursive: true });
    mkdirSync(RUNTIME, { recursive: true });
    copyFileSync(join(PAYLOAD, process.platform === 'win32' ? 'node.exe' : 'node'), NODE_BIN);
    if (process.platform !== 'win32') chmodSync(NODE_BIN, 0o755);
}

// One door to the backend: the SAME installer the CLI uses, driven by
// the bundled runtime, output streamed into whoever is watching.
function runInstaller(args, key, log) {
    return new Promise(resolve => {
        const child = spawn(NODE_BIN, [join(SRC, 'cmd', 'install.ts'), ...args], {
            cwd: SRC,
            env: { ...process.env, ...(key ? { RATCHET_SETUP_KEY: key } : {}) },
        });
        const feed = chunk =>
            String(chunk)
                .split('\n')
                .filter(line => line.trim() !== '')
                .forEach(line => log(line));
        child.stdout.on('data', feed);
        child.stderr.on('data', feed);
        child.on('error', fault => {
            log(`installer failed to start: ${fault}`);
            resolve(false);
        });
        child.on('close', code => resolve(code === 0));
    });
}

const healthy = async port => {
    try {
        const answer = await fetch(`http://127.0.0.1:${port}/healthz`, { signal: AbortSignal.timeout(1500) });
        return answer.ok && (await answer.text()).trim() === 'ratchet';
    } catch {
        return false;
    }
};

// ── the browser pane's native half ────────────────────────────────────
// The app's browser pane (app/browser/BrowserPane) renders a door's
// page here as a WebContentsView — a TOP-LEVEL browsing context, so a
// dashboard that forbids framing (X-Frame-Options: DENY /
// frame-ancestors 'none' — real adopted servers ship these) still
// draws; a web iframe has no way around that wall. The renderer owns
// WHAT and WHERE (url + rectangle over the preload bridge), this side
// owns the view itself. One view per window, lazy; hidden, never
// destroyed, between opens.
function attachPane(window) {
    let view = null;
    // The renderer measures in PAGE viewport coordinates; the view is
    // placed in window CONTENT coordinates. On Linux/Windows the menu
    // bar lives at the top of the content area, so the page viewport
    // starts below it — the renderer ships its innerHeight and the
    // difference is the offset.
    let menuOffset = 0;
    const ensure = () => {
        if (view !== null) return view;
        view = new WebContentsView({ webPreferences: { sandbox: true, contextIsolation: true } });
        view.webContents.setWindowOpenHandler(({ url }) => {
            if (/^https?:/i.test(url)) shell.openExternal(url).catch(() => {});
            return { action: 'deny' };
        });
        // The address line follows the PAGE, not the door: every
        // navigation the reader makes inside the view — a link click's
        // full load, an in-page hop — is told to the renderer, which
        // draws the URL actually shown (app/browser/BrowserPane).
        const said = url => {
            if (!window.isDestroyed()) window.webContents.send('pane:navigated', String(url));
        };
        view.webContents.on('did-navigate', (_event, url) => said(url));
        view.webContents.on('did-navigate-in-page', (_event, url) => said(url));
        window.contentView.addChildView(view);
        return view;
    };
    const mine = handler => (event, payload) => {
        if (event.sender !== window.webContents) return; // another window's pane is not this view
        handler(payload);
    };
    const handlers = {
        'pane:open': mine(url => {
            const held = ensure();
            if (held.webContents.getURL() !== url) held.webContents.loadURL(url).catch(() => {});
            held.setVisible(true);
        }),
        'pane:bounds': mine(rect => {
            if (rect === null || typeof rect !== 'object') return;
            const { x, y, width, height, innerHeight } = rect;
            if (![x, y, width, height].every(Number.isFinite)) return;
            if (Number.isFinite(innerHeight)) {
                menuOffset = Math.max(0, window.getContentBounds().height - innerHeight);
            }
            ensure().setBounds({ x: Math.round(x), y: Math.round(y + menuOffset), width: Math.round(width), height: Math.round(height) });
        }),
        'pane:hide': mine(() => view?.setVisible(false)),
        // visibility WITHOUT navigation — an overlay closing must show
        // the page the reader was on, never re-drive it to the door's
        // root (pane:open compares against the current URL and would)
        'pane:show': mine(() => view?.setVisible(true)),
        'pane:reload': mine(() => view?.webContents.reload()),
    };
    for (const [channel, handler] of Object.entries(handlers)) ipcMain.on(channel, handler);
    // the app page reloading (a dev reload, a navigation) orphans the
    // renderer that placed the view — hide it, or it lingers over the
    // fresh page until a pane opens again
    window.webContents.on('did-start-loading', () => view?.setVisible(false));
    window.on('closed', () => {
        for (const [channel, handler] of Object.entries(handlers)) ipcMain.removeListener(channel, handler);
        view = null;
    });
}

// ── the windows ───────────────────────────────────────────────────────
function openMachineWindow() {
    const env = readEnv() ?? {};
    const appPort = env.APP_PORT ?? '8080';
    const machinePort = env.PORT ?? '9420';
    const token = (env.RATCHET_TOKENS ?? '').split(',')[0]?.split('=')[0] ?? '';
    const window = new BrowserWindow({
        width: 1280,
        height: 840,
        title: 'Berry',
        webPreferences: {
            preload: join(__dirname, 'preload.js'),
            // the credentials ride to the preload as an argument, never a global
            additionalArguments: [`--berry=${Buffer.from(JSON.stringify({ token, base: `http://localhost:${machinePort}` })).toString('base64')}`],
        },
    });
    // External pages never nest in the shell: a window.open — the
    // browser pane's "open outside", a link in chat — goes to the
    // system browser. The glass holds exactly one page, the app.
    window.webContents.setWindowOpenHandler(({ url }) => {
        if (/^https?:/i.test(url)) shell.openExternal(url).catch(() => {});
        return { action: 'deny' };
    });
    attachPane(window);
    window.loadURL(`http://localhost:${appPort}`).catch(() => {
        dialog.showErrorBox('Berry', `The app window did not answer on :${appPort}.\nCheck the backend: node cmd/install.ts status`);
    });
    return window;
}

function openSetupWindow() {
    const window = new BrowserWindow({
        width: 560,
        height: 480,
        resizable: false,
        title: 'Berry — setup',
        webPreferences: { preload: join(__dirname, 'setup-preload.js') },
    });
    window.loadFile(join(__dirname, 'setup.html'));
    return window;
}

// ── lifecycle ─────────────────────────────────────────────────────────
app.whenReady().then(async () => {
    Menu.setApplicationMenu(
        Menu.buildFromTemplate([
            ...(process.platform === 'darwin' ? [{ role: 'appMenu' }] : []),
            {
                label: 'Machine',
                submenu: [
                    {
                        label: 'Restart backend',
                        click: () => runInstaller(['restart'], null, () => {}),
                    },
                    {
                        label: 'Backend logs folder',
                        click: () => shell.openPath(process.platform === 'linux' ? ROOT : join(ROOT, 'logs')),
                    },
                    {
                        label: 'Operator env file',
                        click: () => shell.showItemInFolder(ENV_FILE),
                    },
                    { type: 'separator' },
                    {
                        label: 'Uninstall backend…',
                        click: async () => {
                            const { response } = await dialog.showMessageBox({
                                message: 'Remove the Berry services?',
                                detail: 'The archive (the machine’s life) stays on disk; only the services are removed.',
                                buttons: ['Cancel', 'Uninstall'],
                            });
                            if (response === 1) await runInstaller(['uninstall'], null, () => {});
                        },
                    },
                ],
            },
            { role: 'editMenu' },
            { role: 'windowMenu' },
        ]),
    );

    const env = readEnv();
    const fresh = env === null;
    const stale = payloadVersion() !== installedVersion();

    if (!fresh && !stale) {
        // installed and current: make sure it breathes, then open the glass
        if (!(await healthy(env.PORT ?? '9420'))) await runInstaller(['start'], null, () => {});
        openMachineWindow();
        return;
    }

    // first run (or an app update carrying a newer machine): the setup
    // window collects the ONE thing we cannot invent — the API key —
    // then streams the installer's own words while it works.
    const setup = openSetupWindow();
    setup.webContents.once('did-finish-load', () => {
        setup.webContents.send('setup:state', { fresh, version: payloadVersion() });
    });
    ipcMain.once('setup:go', async (_event, key) => {
        const log = line => {
            if (!setup.isDestroyed()) setup.webContents.send('setup:log', line);
        };
        try {
            syncPayload(log);
        } catch (fault) {
            log(`unpack failed: ${fault}`);
            return;
        }
        const ok = await runInstaller(['install', '--defaults'], typeof key === 'string' && key.trim() !== '' ? key.trim() : null, log);
        if (!ok) {
            log('');
            log('the install did not finish — the lines above name the fault.');
            log('fix it and reopen Berry; nothing is lost.');
            return;
        }
        if (!setup.isDestroyed()) setup.close();
        openMachineWindow();
    });
});

// Closing the glass never stops the machine — it lives under the OS
// supervisor. The shell itself quits with its last window.
app.on('window-all-closed', () => app.quit());
