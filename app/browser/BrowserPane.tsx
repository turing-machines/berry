// The browser pane — the window's second eye: the chat on the left,
// the live page a standing service serves on the right. This is the
// USER's browser over the door's PUBLIC URL — the agent's own browser
// (a resident inside the jail) looks at the same socket from within
// and never through this pane. The wire renders, it never thinks
// (GOAL.md): the pane draws exactly the links the machine composed —
// the model never composes a link, and neither does the window.
//
// Three glasses, one pane. The DESKTOP SHELL draws the page in a
// native WebContentsView through the preload bridge (window.berry
// .pane) — a top-level browsing context, so a dashboard that forbids
// framing (X-Frame-Options: DENY / frame-ancestors 'none'; real
// adopted servers ship these) still renders: this component only
// keeps the view fed (url), placed (the body's rectangle) and honest
// (hidden while an overlay panel covers the workspace — the native
// view floats above the page and would poke through). The WEB app
// draws an inline frame — framing refusals are the web's own wall,
// and ⧉ opens the page outside. NATIVE has neither and offers the
// system browser. A machine parked behind its door answers 502 in
// words; every glass shows them honestly.
import React, { useEffect, useRef, useState } from 'react';
import { Linking, Platform, Pressable, Text, View } from 'react-native';
import type { Theme } from '../theme';
import type { Pane } from './usePane';

type PaneBridge = {
    open(url: string): void;
    bounds(rect: { x: number; y: number; width: number; height: number; innerHeight: number }): void;
    hide(): void;
    /** visibility alone — an overlay closing must not re-navigate (absent on older shells: open() falls back) */
    show?(): void;
    reload(): void;
    /** the view's navigations, told back — the address line follows the page (absent on older shells: the door's URL stands) */
    onNavigate?(handler: (url: string) => void): () => void;
};
const bridge: PaneBridge | null = (globalThis as any).berry?.pane ?? null;

const openOutside = (url: string): void => {
    if (Platform.OS === 'web') window.open(url, '_blank', 'noopener');
    else void Linking.openURL(url).catch(() => {});
};

// The shell path: an empty placeholder View marks the page's rectangle;
// the effects keep the native view fed, placed and hidden in step.
function ShellView({ url, epoch, covered, onUrl }: { url: string; epoch: number; covered: boolean; onUrl: (shown: string) => void }): React.ReactElement {
    const body = useRef<View>(null);

    // navigation and visibility are two effects, deliberately: a URL
    // change (a door switch, a fresh bind) drives the view there; an
    // overlay closing only SHOWS it again — re-driving on uncover
    // snapped the reader back to the door's root from wherever the
    // page's own links had taken them
    useEffect(() => {
        bridge!.open(url);
    }, [url]);

    useEffect(() => {
        if (covered) {
            bridge!.hide();
            return;
        }
        if (bridge!.show !== undefined) bridge!.show();
        else bridge!.open(url); // an older shell: visibility rides open() and may re-root — honest degradation
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [covered]);

    useEffect(() => {
        if (epoch > 0) bridge!.reload();
    }, [epoch]);

    // the address line follows the page: every navigation the reader
    // makes inside the native view lands here and re-draws the bar
    useEffect(() => bridge!.onNavigate?.(onUrl), [onUrl]);

    // the rectangle: measured off the DOM node (the shell runs the web
    // build — refs are elements), re-shipped on any resize; the
    // innerHeight rides along so main.js can subtract the menu bar
    useEffect(() => {
        const element = body.current as unknown as HTMLElement | null;
        if (element === null || typeof element.getBoundingClientRect !== 'function') return;
        const ship = (): void => {
            const rect = element.getBoundingClientRect();
            bridge!.bounds({ x: rect.x, y: rect.y, width: rect.width, height: rect.height, innerHeight: window.innerHeight });
        };
        ship();
        const watcher = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(ship) : null;
        watcher?.observe(element);
        window.addEventListener('resize', ship);
        return () => {
            watcher?.disconnect();
            window.removeEventListener('resize', ship);
        };
    }, []);

    // unmount (the pane collapsed, the door died) hides the view — it
    // floats above the page and would otherwise linger over the chat
    useEffect(() => () => bridge!.hide(), []);

    return <View ref={body} style={{ flex: 1 }} />;
}

export function BrowserPane({ pane, T, covered }: { pane: Pane; T: Theme; covered: boolean }): React.ReactElement {
    const active = pane.active;
    // WHERE the reader actually is: the native view's own navigations
    // (links clicked inside the page) land here; a door switch or a
    // fresh bind resets to the door's URL until the view says
    // otherwise. The web iframe cannot be read across origins — its
    // address line honestly stays the door's.
    const [shown, setShown] = useState<string | null>(null);
    useEffect(() => setShown(null), [active?.url]);
    const address = shown ?? active?.url ?? '';
    // the web glass hears the pane script a door's HTML carries (the
    // edge appends it — cloud/ingress.ts paneScript): the page posts
    // its address at every navigation, and PROVENANCE is the trust
    // check — only a message from the ACTIVE door's own origin moves
    // the bar, and it can only name paths within that origin
    const activeUrl = active?.url;
    useEffect(() => {
        if (bridge !== null || Platform.OS !== 'web' || activeUrl === undefined) return;
        let origin: string;
        try {
            origin = new URL(activeUrl).origin;
        } catch {
            return;
        }
        const hear = (event: MessageEvent): void => {
            const data = event.data as { berry?: unknown; url?: unknown } | null;
            if (event.origin !== origin || data?.berry !== 'pane:navigated' || typeof data?.url !== 'string') return;
            setShown(data.url);
        };
        window.addEventListener('message', hear);
        return () => window.removeEventListener('message', hear);
    }, [activeUrl]);
    // WHERE a remount lands: the re-read law bumps the epoch to show a
    // changed world — it must re-read the page the reader is ON, not
    // drag them back to the door's root. Memoed so an in-page
    // navigation (setShown) never touches a live frame's src; the ref
    // resets IN RENDER on a door switch, before the memo reads it (the
    // state's own reset lands an effect later).
    const shownRef = useRef<string | null>(shown);
    const heldUrl = useRef(activeUrl);
    if (heldUrl.current !== activeUrl) {
        heldUrl.current = activeUrl;
        shownRef.current = null;
    } else {
        shownRef.current = shown;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
    const frameSrc = React.useMemo(() => shownRef.current ?? activeUrl ?? '', [pane.epoch, activeUrl]);
    return (
        <View style={T.styles.pane}>
            <View style={T.styles.paneBar}>
                {pane.doors.map(door => (
                    <Pressable key={door.name} style={[T.styles.paneChip, door.name === active?.name && T.styles.paneChipActive]} onPress={() => pane.show(door.name)}>
                        <Text style={[T.styles.paneChipText, door.name === active?.name && T.styles.paneChipTextActive]}>{door.name}</Text>
                    </Pressable>
                ))}
                <Text style={T.styles.paneUrl} numberOfLines={1} selectable>
                    {address}
                </Text>
                {active !== null && (
                    <Pressable onPress={pane.reload} accessibilityLabel="reload">
                        <Text style={T.styles.paneAct}>↻</Text>
                    </Pressable>
                )}
                {active !== null && (
                    <Pressable onPress={() => openOutside(address)} accessibilityLabel="open outside">
                        <Text style={T.styles.paneAct}>⧉</Text>
                    </Pressable>
                )}
                <Pressable onPress={pane.hide} accessibilityLabel="hide the pane">
                    <Text style={T.styles.paneAct}>✕</Text>
                </Pressable>
            </View>
            <View style={T.styles.paneBody}>
                {active === null ? (
                    <Text style={T.styles.paneEmpty}>no public door stands — a service that binds $PORT opens here</Text>
                ) : bridge !== null ? (
                    <ShellView url={active.url} epoch={pane.epoch} covered={covered} onUrl={setShown} />
                ) : Platform.OS === 'web' ? (
                    // the frame remounts on reload() and on a changed URL —
                    // key carries both; the page inside is the service's
                    // own, cookies and websockets riding the door verbatim.
                    // A page that FORBIDS framing draws the browser's own
                    // refusal here — the web has no way around that wall;
                    // ⧉ opens it outside (the desktop shell renders it
                    // natively and has no such wall).
                    React.createElement('iframe', {
                        key: `${pane.epoch}:${active.url}`,
                        src: frameSrc,
                        style: { border: 0, width: '100%', height: '100%', flex: 1, backgroundColor: 'transparent' },
                    })
                ) : (
                    // native has no inline frame — the system browser is
                    // the platform's own glass over the same public door
                    <Pressable style={T.styles.paneNativeCard} onPress={() => openOutside(active.url)}>
                        <Text style={T.styles.paneChipTextActive}>{active.name}</Text>
                        <Text style={T.styles.paneUrl} numberOfLines={2}>
                            {active.url}
                        </Text>
                        <Text style={T.styles.paneAct}>open in the browser ⧉</Text>
                    </Pressable>
                )}
            </View>
        </View>
    );
}
