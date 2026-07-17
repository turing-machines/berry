// The ratchet app (the reference stack's RFC-0032 shape): one chat
// screen over sdk/, built for web and native from one codebase. This
// file is the COMPOSITION ROOT and nothing more: it holds the settings
// (url, token, theme), builds the client, and wires the screens
// together. The chat machine lives in chat/useChat, the drawing in
// chat/*, the door card in auth/ — a new surface plugs in beside them,
// not into them.
import { StatusBar } from 'expo-status-bar';
import * as SecureStore from 'expo-secure-store';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Dimensions, PanResponder, Platform, Pressable, Text, TextInput, View } from 'react-native';
import { AuthCard } from './auth/AuthCard';
import { useAuthClient } from './auth/client';
import { BrowserPane } from './browser/BrowserPane';
import { useBrowserPane } from './browser/usePane';
import { RosterRail } from './chat/RosterRail';
import { ChatFeed } from './chat/ChatFeed';
import { Composer } from './chat/Composer';
import { DETAIL_DEFAULT, type Detail } from './chat/feed';
import { useChat } from './chat/useChat';
import { recall, remember } from './lib/storage';
import { THEMES, type ThemeName } from './theme';
import { TasksPanel } from './Tasks';
import { ArtifactsPanel } from './Artifacts';
import { VaultPanel } from './Vault';
import { AccountPanel, fetchAccount } from './Account';
import { MachinesMenu, fetchMachines, type MachineEntry } from './Machines';

// The window's canonical origin, baked by the harness that serves it
// (EXPO_PUBLIC_WINDOW_ORIGIN). A web window that wakes anywhere else —
// a stale tab reloaded by the dev server, an auto-opened localhost —
// replaces itself THERE before rendering: door pages authenticate
// with SameSite cookies, and those survive the browser pane's iframe
// only when the window shares the doors' SITE (docs/INGRESS.md, the
// web glass's cookie wall) — a banner cannot beat a reloaded old tab,
// a redirect does. Unset (native, installed builds, harnesses without
// doors), this is a no-op.
const WINDOW_ORIGIN = process.env.EXPO_PUBLIC_WINDOW_ORIGIN;
if (Platform.OS === 'web' && typeof window !== 'undefined' && WINDOW_ORIGIN !== undefined && WINDOW_ORIGIN !== '' && window.location.origin !== WINDOW_ORIGIN) {
    window.location.replace(WINDOW_ORIGIN + window.location.pathname + window.location.search + window.location.hash);
}

// The private door's bounce (docs/INGRESS.md, the share dial): a
// private door sends a strange browser HERE with ?door=&back=. The
// window holds the session, so it alone can buy the door a pass — it
// asks the fleet for a grant and sends the browser back to the door's
// own /__door/grant, which sets the door's cookie and returns to
// `back`. A visitor without a session lands on the sign-in card first
// (no token, no grant), then this same code runs post-login. The whole
// exchange is the fleet's own address, discovered like everything else.
const DOOR_BOUNCE =
    Platform.OS === 'web' && typeof window !== 'undefined'
        ? (() => {
              const query = new URLSearchParams(window.location.search);
              const door = query.get('door');
              return door !== null && /^[a-z0-9.-]+$/.test(door) ? { door, back: query.get('back') ?? '/' } : null;
          })()
        : null;

export default function App(): React.ReactElement {
    // The theme is a remembered choice (localStorage / SecureStore), dark by default.
    const [themeName, setThemeName] = useState<ThemeName>(() =>
        recall('ratchet.theme', 'dark') === 'light' ? 'light' : 'dark',
    );
    const T = THEMES[themeName];

    // The chat's detail dial — a remembered choice like the theme:
    // 1 messages only, 2 + tool cards (the default), 3 + letters.
    // A lens over held bubbles (feed.ts shown), so turning it re-draws
    // the same history — nothing is refetched, nothing is lost.
    const [detail, setDetailState] = useState<Detail>(() => {
        const held = recall('ratchet.detail', String(DETAIL_DEFAULT));
        return held === '1' ? 1 : held === '3' ? 3 : 2;
    });
    const setDetail = useCallback((level: Detail) => {
        setDetailState(level);
        remember('ratchet.detail', String(level));
    }, []);

    // The split seam: the reader drags the divider between the chat and
    // the browser pane and the pane keeps the WIDTH they set (a
    // remembered choice, the theme precedent); untouched, the two
    // columns share the row evenly as before. The pane's live width is
    // read off its own layout — the drag anchors there, so a grab never
    // jumps. The desktop shell's native page follows by physics:
    // ShellView re-ships its rectangle on every layout.
    const [paneWidth, setPaneWidth] = useState<number | null>(() => {
        const held = Number(recall('ratchet.paneWidth', ''));
        return Number.isFinite(held) && held >= 320 ? held : null;
    });
    const paneLive = useRef(0);
    // the clamp keeps both columns usable: the pane never thinner
    // than a readable page, never past 80% of the window
    const clampPane = useCallback(
        (width: number): number => Math.max(320, Math.min(Math.round(width), Math.round(Dimensions.get('window').width * 0.8))),
        [],
    );
    // WEB drags through the window's own pointer stream: the seam is
    // 8px and the mouse leaves it on the first fast move — only window
    // listeners hold the gesture to the pointer's real end.
    // PanResponder's mouse emulation loses the release and ratchets
    // one way (observed live: the seam stuck to the cursor and only
    // moved left). Selection and the cursor are pinned for the
    // gesture's duration, or the sweep highlights the whole feed.
    const dragPane = useCallback(
        (startX: number): void => {
            const anchor = paneLive.current;
            document.body.style.userSelect = 'none';
            document.body.style.cursor = 'col-resize';
            // an iframe EATS the pointer the moment the cursor crosses
            // it — the gesture would die at the pane's edge (observed
            // live: a rightward drag stopped after 25px); its pointer
            // events sleep for the gesture's own duration
            const frames = Array.from(document.querySelectorAll('iframe'));
            for (const held of frames) held.style.pointerEvents = 'none';
            const move = (event: PointerEvent): void => setPaneWidth(clampPane(anchor - (event.clientX - startX)));
            const done = (event: PointerEvent): void => {
                window.removeEventListener('pointermove', move);
                window.removeEventListener('pointerup', done);
                window.removeEventListener('pointercancel', done);
                document.body.style.userSelect = '';
                document.body.style.cursor = '';
                for (const held of frames) held.style.pointerEvents = '';
                remember('ratchet.paneWidth', String(clampPane(anchor - (event.clientX - startX))));
            };
            window.addEventListener('pointermove', move);
            window.addEventListener('pointerup', done);
            window.addEventListener('pointercancel', done);
        },
        [clampPane],
    );
    // NATIVE keeps PanResponder — a touch never leaves the responder
    // system, so the gesture ends with the finger honestly.
    const paneDrag = useMemo(() => {
        if (Platform.OS === 'web') return null;
        let anchor = 0;
        return PanResponder.create({
            onStartShouldSetPanResponder: () => true,
            onMoveShouldSetPanResponder: () => true,
            onPanResponderGrant: () => {
                anchor = paneLive.current;
            },
            onPanResponderMove: (_event, gesture) => setPaneWidth(clampPane(anchor - gesture.dx)),
            onPanResponderRelease: (_event, gesture) => remember('ratchet.paneWidth', String(clampPane(anchor - gesture.dx))),
        });
    }, [clampPane]);
    const toggleTheme = useCallback(() => {
        setThemeName(current => {
            const next = current === 'dark' ? 'light' : 'dark';
            remember('ratchet.theme', next);
            return next;
        });
    }, []);

    // The default machine address: an installed build carries it baked
    // in (the installer exports with EXPO_PUBLIC_RATCHET_URL aimed at
    // the port it actually chose), dev falls back to :9420.
    // :8420 → :9420 (the machine's port moved off Cursor's squatted
    // forward): a remembered DEFAULT follows the default — only a url
    // someone typed by hand is theirs to keep.
    const [baseUrl, setBaseUrl] = useState(() => {
        const bakedIn = process.env.EXPO_PUBLIC_RATCHET_URL ?? 'http://localhost:9420';
        const held = recall('ratchet.baseUrl', bakedIn);
        return held === 'http://localhost:8420' ? bakedIn : held;
    });
    const [token, setToken] = useState(() => recall('ratchet.token', ''));
    const [view, setView] = useState<'chat' | 'tasks' | 'artifacts' | 'vault' | 'account'>('chat');
    const [glass, setGlass] = useState(false);

    // The NAMED machine (cloud/SHARING.md): /m/<address> in the window's
    // own path selects a machine the caller was invited into; null is
    // the caller's own — the standing shape. The path is the selection's
    // one home (never stored): an invite link opens the room it names,
    // a plain visit opens your own machine.
    const [machine, setMachine] = useState<string | null>(() => {
        if (Platform.OS !== 'web' || typeof window === 'undefined') return null;
        return /^\/m\/([a-z0-9-]{1,64})$/.exec(window.location.pathname)?.[1] ?? null;
    });
    // the wire the window actually speaks: the edge, or the edge with
    // the named machine's prefix — the fleet strips it and routes
    const machineUrl = useMemo(
        () => (machine === null ? baseUrl : `${baseUrl.replace(/\/+$/, '')}/m/${machine}`),
        [baseUrl, machine],
    );

    // The browser pane rides the chat's stream: its tap reads the
    // machine-level events (resident-bind opens it live), and the
    // /doors seed below re-arms it after a reload. The roster and the
    // watched foreign lane live INSIDE the chat hook — one wire, one
    // state machine, one renderer.
    const pane = useBrowserPane();
    const chat = useChat(machineUrl, token, frame => pane.onEvent(frame));

    // The server list — discovered like the account (a bare machine
    // 404s /machines and the switcher never exists); refreshed when the
    // wire comes up and after a rename, so labels never go stale.
    const [machines, setMachines] = useState<MachineEntry[]>([]);
    const refreshMachines = useCallback(() => {
        if (token.length === 0) return void setMachines([]);
        void fetchMachines(baseUrl, token).then(found => setMachines(found ?? []));
    }, [baseUrl, token]);
    useEffect(() => {
        refreshMachines();
    }, [refreshMachines, chat.online]);

    const switchMachine = useCallback(
        (address: string | null) => {
            setMachine(address);
            if (Platform.OS === 'web' && typeof window !== 'undefined') {
                window.history.replaceState(null, '', address === null ? '/' : `/m/${address}`);
            }
            setView('chat');
            pane.reset();
            void chat.connect(address === null ? baseUrl : `${baseUrl.replace(/\/+$/, '')}/m/${address}`);
        },
        [baseUrl, chat, pane],
    );

    // The caller's seat on the CURRENT machine (/whoami through the
    // chat's own wire): the window draws by it — a viewer loses the
    // composer, the operator panels follow the role. null (no mirror)
    // fails open: nothing is hidden on what cannot be known.
    const role = chat.who?.role ?? null;

    // The pane's seed: a reloaded window must not lose a dashboard
    // that still serves — the glass events are ephemeral, the /doors
    // read is the standing truth.
    useEffect(() => {
        if (chat.online !== 'on' || chat.client === null) return;
        let stale = false;
        void chat.client
            .doors()
            .then((listed: { name: string; links: string[] }[]) => {
                if (!stale) pane.seed(listed);
            })
            .catch(() => {});
        return () => {
            stale = true;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [chat.online, chat.client]);

    useEffect(() => {
        if (token.length > 0) void chat.connect();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // Native boot: restore the settings SecureStore kept, then connect —
    // the web path restored synchronously via recall() above.
    useEffect(() => {
        if (Platform.OS === 'web') return;
        void (async () => {
            try {
                const storedTheme = await SecureStore.getItemAsync('ratchet.theme');
                if (storedTheme === 'light' || storedTheme === 'dark') setThemeName(storedTheme);
                const storedDetail = await SecureStore.getItemAsync('ratchet.detail');
                if (storedDetail === '1' || storedDetail === '3') setDetailState(Number(storedDetail) as Detail);
                const storedUrl = await SecureStore.getItemAsync('ratchet.baseUrl');
                const storedToken = await SecureStore.getItemAsync('ratchet.token');
                if (storedUrl !== null && storedUrl.length > 0) setBaseUrl(storedUrl);
                if (storedToken !== null && storedToken.length > 0) {
                    setToken(storedToken);
                    void chat.connect(storedUrl ?? undefined, storedToken);
                }
            } catch {
                /* keychain unavailable; the door card still works */
            }
        })();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const onConnect = useCallback(
        (url: string, bearer: string) => {
            setBaseUrl(url);
            setToken(bearer);
            void chat.connect(url, bearer);
        },
        [chat],
    );

    // The bounce's second half: with a session in hand the window buys
    // the grant and sends the browser to the door's own pass desk. A
    // refusal (a stranger's session, a lapsed token, a fleet without
    // the key) drops the query instead — the visitor lands in their
    // own window, never a loop. A wire failure keeps the query, so a
    // reload retries.
    const bounced = useRef(false);
    useEffect(() => {
        if (DOOR_BOUNCE === null || token.length === 0 || bounced.current) return;
        bounced.current = true;
        void (async () => {
            try {
                const answer = await fetch(`${baseUrl.replace(/\/+$/, '')}/door-pass`, {
                    method: 'POST',
                    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
                    body: JSON.stringify({ door: DOOR_BOUNCE.door, back: DOOR_BOUNCE.back }),
                });
                if (answer.ok) {
                    const grant = String((await answer.json())?.grant ?? '');
                    if (grant.startsWith('http')) return void window.location.replace(grant);
                }
                window.history.replaceState(null, '', window.location.pathname);
            } catch {
                /* the fleet did not answer — the query stays for a reload */
            }
        })();
    }, [token, baseUrl]);

    // The account surface is DISCOVERED (the /auth-config pattern): a
    // metered deployment answers /account, a local machine 404s and the
    // account button simply never exists.
    const [metered, setMetered] = useState(false);
    useEffect(() => {
        if (chat.online !== 'on' || token.length === 0) return void setMetered(false);
        let stale = false;
        void fetchAccount(baseUrl, token).then(found => {
            if (!stale) setMetered(found !== null);
        });
        return () => {
            stale = true;
        };
    }, [chat.online, baseUrl, token]);

    // Best effort against the identity service (a pasted operator token
    // has no session there — the call just answers 401 and that is fine);
    // the local half of the exit never waits on the wire.
    const { client: authClient } = useAuthClient(baseUrl);
    // The machine is erased (the fleet's own door); the identity record
    // follows best-effort, then the session leaves. Order matters: the
    // token must still be alive for deleteUser.
    const onAccountDeleted = useCallback(() => {
        void authClient
            ?.deleteUser({ fetchOptions: { headers: { authorization: `Bearer ${token}` } } })
            .catch(() => {});
        setToken('');
        remember('ratchet.token', '');
        setView('chat');
        chat.reset();
        pane.reset();
    }, [authClient, token, chat, pane]);

    const signOut = useCallback(() => {
        void authClient
            ?.signOut({ fetchOptions: { headers: { authorization: `Bearer ${token}` } } })
            .catch(() => {});
        setToken('');
        remember('ratchet.token', '');
        chat.reset();
        pane.reset();
    }, [authClient, token, chat, pane]);

    return (
        <View style={T.styles.screen}>
            <StatusBar style={themeName === 'dark' ? 'light' : 'dark'} />
            <View style={T.styles.topbar}>
                <Text style={T.styles.title}>ratchet</Text>
                {machines.length > 0 && <MachinesMenu machines={machines} current={machine} onPick={switchMachine} T={T} />}
                <TextInput
                    style={T.styles.setting}
                    value={baseUrl}
                    onChangeText={setBaseUrl}
                    placeholder="http://localhost:9420"
                    placeholderTextColor={T.c.dim}
                    autoCapitalize="none"
                />
                <Pressable style={T.styles.connect} onPress={() => void chat.connect()}>
                    {chat.online === 'checking' ? (
                        <ActivityIndicator color={T.c.text} size="small" />
                    ) : (
                        <Text style={T.styles.connectText}>{chat.online === 'on' ? '● online' : 'connect'}</Text>
                    )}
                </Pressable>
                <Pressable style={T.styles.connect} onPress={toggleTheme}>
                    <Text style={T.styles.connectText}>{themeName === 'dark' ? '☀️' : '🌙'}</Text>
                </Pressable>
                {chat.online === 'on' && (
                    <Pressable style={T.styles.connect} onPress={() => setGlass(current => !current)}>
                        <Text style={[T.styles.connectText, !glass && { color: T.c.dim }]}>👁 glass</Text>
                    </Pressable>
                )}
                {chat.online === 'on' && (pane.doors.length > 0 || pane.open) && (
                    <Pressable style={T.styles.connect} onPress={() => (pane.open ? pane.hide() : pane.show())}>
                        <Text style={[T.styles.connectText, !pane.open && { color: T.c.dim }]}>🌐 door</Text>
                        {pane.badge && <View style={T.styles.paneBadge} />}
                    </Pressable>
                )}
                {chat.online === 'on' && role !== 'member' && role !== 'viewer' && (
                    <Pressable style={T.styles.connect} onPress={() => setView(current => (current === 'tasks' ? 'chat' : 'tasks'))}>
                        <Text style={T.styles.connectText}>{view === 'tasks' ? '💬 chat' : '☑ tasks'}</Text>
                    </Pressable>
                )}
                {chat.online === 'on' && (
                    <Pressable style={T.styles.connect} onPress={() => setView(current => (current === 'artifacts' ? 'chat' : 'artifacts'))}>
                        <Text style={T.styles.connectText}>{view === 'artifacts' ? '💬 chat' : '▣ artifacts'}</Text>
                    </Pressable>
                )}
                {chat.online === 'on' && role !== 'viewer' && (
                    <Pressable style={T.styles.connect} onPress={() => setView(current => (current === 'vault' ? 'chat' : 'vault'))}>
                        <Text style={T.styles.connectText}>{view === 'vault' ? '💬 chat' : '🔑 vault'}</Text>
                    </Pressable>
                )}
                {chat.online === 'on' && metered && (
                    <Pressable style={T.styles.connect} onPress={() => setView(current => (current === 'account' ? 'chat' : 'account'))}>
                        <Text style={T.styles.connectText}>{view === 'account' ? '💬 chat' : '◐ account'}</Text>
                    </Pressable>
                )}
                {token.length > 0 && (
                    <Pressable style={T.styles.connect} onPress={signOut}>
                        <Text style={T.styles.exitText}>exit</Text>
                    </Pressable>
                )}
            </View>

            {token.length === 0 && <AuthCard T={T} baseUrl={baseUrl} onConnect={onConnect} />}

            {/* The workspace layers: the chat is the BASE and stays mounted
                and laid out for the app's whole life — on web display:none
                collapses the scroller and burns its offset, so a visit to a
                panel used to teleport the feed to a random place (measured
                live). Panels draw OVER it as an opaque overlay instead. */}
            <View style={T.styles.workspace}>
                <View style={T.styles.split}>
                    <View style={T.styles.chatColumn}>
                        <View style={T.styles.body}>
                            {chat.online === 'on' && (chat.agents.length > 1 || chat.roster.some(entry => entry.agent === undefined)) && (
                                <RosterRail
                                    roster={chat.roster}
                                    watching={chat.watching}
                                    onFocus={agent => {
                                        // a tap on a native agent returns the window to the
                                        // machine's own chat — watching a lane is a lens,
                                        // never a focus move
                                        chat.unwatch();
                                        void chat.focusAgent(agent);
                                    }}
                                    onWatch={chat.watch}
                                    T={T}
                                />
                            )}
                            {/* ONE renderer over one feed surface — the lens
                                (chat.watching) decides which journal lane the
                                hook reads; the key remounts the scroller so
                                each lane settles its own scroll machine */}
                            <ChatFeed
                                key={chat.watching === null ? 'native' : `lane${chat.watching.plane}.${chat.watching.visit}`}
                                chat={chat}
                                T={T}
                                glass={glass}
                                detail={detail}
                            />
                        </View>
                        {chat.watching !== null && chat.watched?.ear !== true ? (
                            <View style={T.styles.bubble}>
                                <Text style={T.styles.panelMeta}>
                                    read-only — this lane has no open ear; its trail was witnessed at the model wire
                                </Text>
                            </View>
                        ) : role === 'viewer' ? (
                            <View style={T.styles.bubble}>
                                <Text style={T.styles.panelMeta}>a viewer's seat is read-only — you watch this machine, its people speak</Text>
                            </View>
                        ) : (
                            <Composer chat={chat} T={T} />
                        )}
                    </View>
                    {pane.open && (
                        <>
                            <View
                                style={T.styles.paneSplit}
                                {...(paneDrag !== null
                                    ? paneDrag.panHandlers
                                    : { onPointerDown: (event: { nativeEvent: { clientX: number } }) => dragPane(event.nativeEvent.clientX) })}
                            />
                            <View
                                style={paneWidth === null ? T.styles.paneFlex : { width: paneWidth, maxWidth: '80%' }}
                                onLayout={event => {
                                    paneLive.current = event.nativeEvent.layout.width;
                                }}
                            >
                                <BrowserPane pane={pane} T={T} covered={view !== 'chat'} />
                            </View>
                        </>
                    )}
                </View>
                {view !== 'chat' && chat.client !== null && (
                    <View style={T.styles.overlay}>
                        {view === 'tasks' && <TasksPanel client={chat.client} T={T} />}
                        {view === 'artifacts' && <ArtifactsPanel client={chat.client} T={T} />}
                        {view === 'vault' && <VaultPanel client={chat.client} T={T} />}
                        {view === 'account' && (
                            <AccountPanel
                                baseUrl={baseUrl}
                                token={token}
                                T={T}
                                onDeleted={onAccountDeleted}
                                detail={detail}
                                onDetail={setDetail}
                                machines={machines}
                                machine={machine}
                                onOpen={switchMachine}
                                onMoved={refreshMachines}
                            />
                        )}
                    </View>
                )}
            </View>
        </View>
    );
}
