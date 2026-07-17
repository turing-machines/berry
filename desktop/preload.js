// The main window's preload: hand the app its credentials ONCE. The
// web build reads localStorage on boot (App.tsx recall) — this runs
// before any page script, so on the very first open the token and the
// machine's real address are already there and the app connects
// without asking. Anything the user later types by hand wins: we only
// fill what is absent.
const { contextBridge, ipcRenderer } = require('electron');

const held = process.argv.find(arg => arg.startsWith('--berry='));
if (held !== undefined) {
    try {
        const { token, base } = JSON.parse(Buffer.from(held.slice('--berry='.length), 'base64').toString());
        if (typeof token === 'string' && token !== '' && (localStorage.getItem('ratchet.token') ?? '') === '') {
            localStorage.setItem('ratchet.token', token);
        }
        if (typeof base === 'string' && base !== '' && localStorage.getItem('ratchet.baseUrl') === null) {
            localStorage.setItem('ratchet.baseUrl', base);
        }
    } catch {
        /* a malformed handoff leaves the app to ask, as it always could */
    }
}

// The browser pane's shell half (app/browser/BrowserPane): in this
// window a door's page renders in a NATIVE WebContentsView — a
// top-level browsing context, so a dashboard that forbids framing
// (X-Frame-Options / frame-ancestors — the web iframe's hard wall)
// still draws. The app detects the bridge by its presence and sends
// the pane's rectangle; main.js owns the view.
contextBridge.exposeInMainWorld('berry', {
    pane: {
        open: url => ipcRenderer.send('pane:open', String(url)),
        bounds: rect => ipcRenderer.send('pane:bounds', rect),
        hide: () => ipcRenderer.send('pane:hide'),
        show: () => ipcRenderer.send('pane:show'),
        reload: () => ipcRenderer.send('pane:reload'),
        // the view's navigations, told back — the pane's address line
        // follows the page the reader is actually on; returns the
        // unsubscribe (the pane unmounts, the listener goes with it)
        onNavigate: handler => {
            const listener = (_event, url) => handler(String(url));
            ipcRenderer.on('pane:navigated', listener);
            return () => ipcRenderer.removeListener('pane:navigated', listener);
        },
    },
});
