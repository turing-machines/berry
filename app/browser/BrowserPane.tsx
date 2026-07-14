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
import React, { useEffect, useRef } from 'react';
import { Linking, Platform, Pressable, Text, View } from 'react-native';
import type { Theme } from '../theme';
import type { Pane } from './usePane';

type PaneBridge = {
    open(url: string): void;
    bounds(rect: { x: number; y: number; width: number; height: number; innerHeight: number }): void;
    hide(): void;
    reload(): void;
};
const bridge: PaneBridge | null = (globalThis as any).berry?.pane ?? null;

const openOutside = (url: string): void => {
    if (Platform.OS === 'web') window.open(url, '_blank', 'noopener');
    else void Linking.openURL(url).catch(() => {});
};

// The shell path: an empty placeholder View marks the page's rectangle;
// the effects keep the native view fed, placed and hidden in step.
function ShellView({ url, epoch, covered }: { url: string; epoch: number; covered: boolean }): React.ReactElement {
    const body = useRef<View>(null);

    useEffect(() => {
        if (covered) {
            bridge!.hide();
            return;
        }
        bridge!.open(url);
    }, [url, covered]);

    useEffect(() => {
        if (epoch > 0) bridge!.reload();
    }, [epoch]);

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
    return (
        <View style={T.styles.pane}>
            <View style={T.styles.paneBar}>
                {pane.doors.map(door => (
                    <Pressable key={door.name} style={[T.styles.paneChip, door.name === active?.name && T.styles.paneChipActive]} onPress={() => pane.show(door.name)}>
                        <Text style={[T.styles.paneChipText, door.name === active?.name && T.styles.paneChipTextActive]}>{door.name}</Text>
                    </Pressable>
                ))}
                <Text style={T.styles.paneUrl} numberOfLines={1} selectable>
                    {active?.url ?? ''}
                </Text>
                {active !== null && (
                    <Pressable onPress={pane.reload} accessibilityLabel="reload">
                        <Text style={T.styles.paneAct}>↻</Text>
                    </Pressable>
                )}
                {active !== null && (
                    <Pressable onPress={() => openOutside(active.url)} accessibilityLabel="open outside">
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
                    <ShellView url={active.url} epoch={pane.epoch} covered={covered} />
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
                        src: active.url,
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
