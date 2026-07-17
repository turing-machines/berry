// The feed on screen: the FlatList over the hook's bubbles, and one row
// renderer that dispatches per bubble kind — the world's line, the
// machine's markdown, a glass line, a call card, media. Scroll behavior
// (follow, jump-to-present) binds to the refs the useChat hook owns.
//
// The scroll law, in three sentences. The reader is either AT THE
// BOTTOM (the feed follows the stream, landing at most once per frame
// — a landing storm, one per token batch, IS the jitter it replaces)
// or SOMEWHERE IN THE PAST (the feed never moves under them: no
// landings, and appends at the end of a non-inverted list cannot shift
// what is above). A rebuilt feed (first launch, a focus switch) stays
// invisible until its first landing settles — it OPENS at the present
// instead of visibly jumping there.
//
// The stability laws this file holds (each measured broken live):
//   - ROWS ARE MEMO. The stream flushes state many times a second; a
//     row's props change only when ITS bubble does. Without memo every
//     token re-painted every markdown body and re-split every shell
//     dump — the whole window shimmered ("the app keeps redrawing").
//   - FOLLOW HAS HYSTERESIS. One threshold made atBottom flicker at
//     the boundary (the ↓ button strobed, follow armed and died with
//     the platform's own sub-pixel scroll noise): following breaks
//     only past the WIDE line, reading re-arms only inside the NARROW.
//   - INTENT IS DIRECTIONAL. Content growth fires scroll events at the
//     OLD offset (suddenly far from the new bottom); killing follow on
//     distance alone let the stream bury its own follower. Only an
//     upward-moving offset — the reader's own pull — breaks follow.
import React, { memo, useCallback, useMemo, useRef, useState } from 'react';
import { FlatList, Pressable, Text, View } from 'react-native';
import Markdown from 'react-native-markdown-display';
import type { Theme } from '../theme';
import { shown, rowsOf, isGroup, type Bubble, type Detail, type Row, type ToolGroup } from './feed';
import { ToolCard } from './ToolCard';
import { ToolGroupCard } from './ToolGroupCard';
import { MediaItem, MediaGroup } from './MediaItem';
import { TypingIndicator } from './TypingIndicator';
import type { Chat } from './useChat';

type ClientProp = Chat['client'];

// The fold state the feed HOLDS for its rows — ChatFeed owns it, keyed by
// the crossing's OWN immutable key, never a row's React key (a fold
// reclassifies that: a lone card becomes a run, a run re-keys when an older
// page lands above). `cards` are the crossings opened to their result;
// `groups` are runs the reader expanded outright, with no member open.
type OpenState = { readonly cards: ReadonlySet<string>; readonly groups: ReadonlySet<string> };
// A run draws OPEN if it holds any opened member OR was expanded outright —
// a membership test over keys that never change, so folding or merging a
// run (and the remount a merge's row re-key forces) preserves what the
// reader had open instead of collapsing it under them.
const groupOpen = (group: ToolGroup, s: OpenState): boolean => group.tools.some(b => s.cards.has(b.key) || s.groups.has(b.key));

// One bubble, one row — memoized: a bubble object is immutable (grow and
// settle replace it wholesale), so identity IS change and the default
// shallow compare is exact.
const BubbleRow = memo(function BubbleRow({
    item,
    client,
    T,
    open,
    onToggleCard,
}: {
    item: Bubble;
    client: ClientProp;
    T: Theme;
    open: boolean;
    onToggleCard: (key: string) => void;
}) {
    // The machine speaks its own words plainly — no costume to undress:
    // provenance rides a letter's tool_use input, never the visible text,
    // so a model has no envelope to mimic in its own answer.
    const spoken = item.text;
    // An undressed bubble with nothing left says nothing — no empty pill
    if (spoken.length === 0 && item.tool === undefined && (item.media?.length ?? 0) === 0) return null;
    // A MEMBER's letter is the room's dialogue — a person speaking, not
    // machine mail: it draws as a speech bubble under the sender's name.
    // The caller's OWN lines never reach this branch (useChat folds them
    // into 'you' bubbles off the /whoami mirror before the feed sees them).
    // A GUEST letter — a foreign worker's user turn, witnessed at the
    // harness socket — is that conversation's dialogue too: speech under
    // the 'user' label, never the operator's bare line (the provenance
    // still rides the record; only the drawing is speech).
    if (item.tool !== undefined && item.tool.name === 'letter' && (item.tool.via === 'member' || item.tool.via === 'guest')) {
        return (
            <View style={[T.styles.bubble, T.styles.main]}>
                <Text style={T.styles.glassText}>{item.tool.via === 'guest' ? 'user' : (item.tool.sender ?? 'member')}</Text>
                {item.tool.content.length > 0 && <Text style={T.styles.bubbleText}>{item.tool.content}</Text>}
                {item.media?.map(m => (
                    <MediaItem key={m.ref} client={client} media={m} T={T} />
                ))}
            </View>
        );
    }
    // A crossing card keeps its media inside the card, as before; its open
    // bit is the feed's (onToggleCard, keyed by this bubble's key), so a
    // card the reader opened survives its row folding into a run. The stable
    // onToggleCard rides straight through — the card carries its own key back.
    if (item.tool !== undefined) {
        return (
            <View style={[T.styles.bubble, T.styles.toolBubble]}>
                <ToolCard tool={item.tool} toolKey={item.key} T={T} open={open} onToggle={onToggleCard} />
                {item.media?.map(m => (
                    <MediaItem key={m.ref} client={client} media={m} T={T} />
                ))}
            </View>
        );
    }
    // A speech bubble WITH media splits in two: the attachments ride
    // their own tile group (MediaGroup — a grid when several, one large
    // tile when alone), the words their own pill beneath — and a
    // wordless attachment is just its tiles, no pill at all (the
    // placeholder that used to fill it was words the sender never said).
    if ((item.media?.length ?? 0) > 0 && (item.who === 'you' || item.who === 'main')) {
        return (
            <View style={[T.styles.mediaStack, item.who === 'you' ? T.styles.stackYou : T.styles.stackMain]}>
                <MediaGroup client={client} media={item.media!} T={T} />
                {spoken.length > 0 && (
                    <View style={[T.styles.bubble, item.who === 'you' ? T.styles.you : T.styles.main, T.styles.stackPill]}>
                        {item.who === 'main' && item.streaming !== true ? (
                            <Markdown style={T.md}>{spoken}</Markdown>
                        ) : (
                            <Text style={T.styles.bubbleText}>{spoken}</Text>
                        )}
                    </View>
                )}
            </View>
        );
    }
    return (
        <View
            style={[
                T.styles.bubble,
                item.who === 'you' && T.styles.you,
                item.who === 'main' && T.styles.main,
                // a dim protocol line ('glass' without a card) and the
                // app's own notes ride centered, undressed
                item.who === 'glass' && T.styles.meta,
                item.who === 'system' && T.styles.meta,
            ]}
        >
            {item.who === 'main' && spoken.length > 0 && item.streaming !== true ? (
                <Markdown style={T.md}>{spoken}</Markdown>
            ) : (
                spoken.length > 0 && (
                    <Text
                        style={[
                            T.styles.bubbleText,
                            item.who === 'system' && T.styles.systemText,
                            item.who === 'glass' && T.styles.glassText,
                        ]}
                    >
                        {spoken}
                    </Text>
                )
            )}
            {item.media?.map(m => (
                <MediaItem key={m.ref} client={client} media={m} T={T} />
            ))}
        </View>
    );
});

// Follow hysteresis, in feed pixels from the bottom edge: following
// breaks only when the reader pulls past WIDE; reading re-arms only when
// they return inside NARROW. The dead band between the two is what a
// single threshold could never give: the platform's own layout noise
// lands in it and changes nothing.
const NARROW = 60;
const WIDE = 160;

export function ChatFeed({ chat, T, glass, detail }: { chat: Chat; T: Theme; glass: boolean; detail: Detail }) {
    const [atBottom, setAtBottom] = useState(true);
    // The rebuild state machine, deterministic by construction:
    //   1. the feed empties (a connect cleared it) -> a FRESH list
    //      mounts (generation key) — no stale offsets, no stale
    //      virtualizer measurements — painted transparent;
    //   2. content arrives (the look back; at minimum the connected
    //      note) -> land EVERY frame until the layout stops growing
    //      for two consecutive frames (markdown and media measure
    //      late; a single landing loses to them — measured live);
    //   3. reveal, already standing at the present, and only NOW do
    //      scroll events start speaking for the reader.
    // A failsafe reveals at ~60 frames no matter what — a feed must
    // never stay invisible.
    const [settled, setSettled] = useState(false);
    // The scroll controller — one bag of refs, no state: none of this
    // may cause a render, it only steers the platform's scroller.
    const S = useRef({
        settled: false,
        pending: false,
        populated: false,
        grew: false,
        stable: 0,
        ticks: 0,
        digging: false,
        anchor: null as number | null,
        lastOffset: 0,
        contentH: 0,
    }).current;
    const generation = useRef(0);
    const client = chat.client;

    // The reader's fold state, lifted out of the rows (see OpenState above):
    // a card the reader opened must not fold shut when its row is
    // reclassified under a fold — a lone card the next crossing turns into a
    // run, a run an older page merges and re-keys. Keyed by immutable
    // crossing keys, so the truth outlives any row's identity. The toggles
    // are stable (empty deps, functional updates), so a row's memo sees an
    // unchanged callback and repaints only on its own open bit.
    const [openState, setOpenState] = useState<OpenState>(() => ({ cards: new Set(), groups: new Set() }));
    const toggleCard = useCallback((key: string): void => {
        setOpenState(prev => {
            const cards = new Set(prev.cards);
            if (cards.has(key)) cards.delete(key);
            else cards.add(key);
            return { cards, groups: prev.groups };
        });
    }, []);
    const toggleGroup = useCallback((group: ToolGroup): void => {
        setOpenState(prev => {
            const cards = new Set(prev.cards);
            const groups = new Set(prev.groups);
            if (groupOpen(group, prev)) {
                // collapse the whole run — its outright expansion AND every
                // member it had opened, so one tap folds it clean
                for (const b of group.tools) {
                    cards.delete(b.key);
                    groups.delete(b.key);
                }
            } else {
                groups.add(group.tools[0]!.key);
            }
            return { cards, groups };
        });
    }, []);

    // The landing must be EXACT or follow dies (the reference's own note):
    // an absurd offset lets the platform clamp to the REAL end, so every
    // landing confirms follow rather than killing it.
    const land = useCallback(
        (animated: boolean): void => {
            chat.list.current?.scrollToOffset({ offset: 1e9, animated });
        },
        [chat.list],
    );
    const loop = useCallback((): void => {
        if (S.pending) return;
        S.pending = true;
        requestAnimationFrame(() => {
            S.pending = false;
            if (!S.populated) return;
            if (S.settled) {
                // steady state: at most one landing per frame, and only
                // while the reader is at the bottom
                if (chat.follow.current) land(false);
                return;
            }
            land(false);
            if (S.grew) {
                S.grew = false;
                S.stable = 0;
            } else {
                S.stable += 1;
            }
            S.ticks += 1;
            if (S.stable >= 2 || S.ticks > 60) {
                S.settled = true;
                setSettled(true);
                return;
            }
            loop();
        });
    }, [S, chat.follow, land]);
    const toPresent = useCallback((): void => {
        chat.follow.current = true;
        setAtBottom(true);
        land(true);
    }, [chat.follow, land]);

    // The reader's lens over the held bubbles: the detail dial decides
    // which crossing cards draw (feed.ts shown — messages / + tools /
    // + letters), the glass toggle adds the machine's physics lines —
    // two orthogonal dials, both re-reading the same state (nothing is
    // lost by turning one). Memoized: a fresh array identity on every
    // render forced the virtualizer to rediff the whole window per frame.
    // ...then a fold: consecutive crossings the model made with nothing
    // spoken between them coalesce into ONE row (rowsOf), so a burst of
    // parallel tools — or an agentic call-after-call stretch — reads as a
    // single quiet "the agent did N things", the individual cards one tap
    // away. A pure lens too, folded over the same held bubbles after the
    // dials have chosen what shows.
    const data = useMemo(
        () => rowsOf(chat.bubbles.filter(b => (b.who === 'glass' && b.tool === undefined ? glass : shown(b, detail)))),
        [chat.bubbles, glass, detail],
    );
    // The typing indicator rides as the list's FOOTER — real content to
    // the landing loop (its mount fires onContentSizeChange, follow
    // lands it), never a fake bubble in the data. Hidden while the live
    // bubble streams: visible words are the stronger signal, two
    // "working" affordances at once read as noise — EXCEPT when a door
    // crossing is forming or running (chat.calls): the words have
    // stopped even though the bubble still wears streaming (a tool_use
    // block emits no text tokens), and the indicator NAMING the tool is
    // the one signal that the machine is mid-call, not frozen.
    const lastRow = data[data.length - 1];
    const streamingNow = lastRow !== undefined && !isGroup(lastRow) && lastRow.streaming === true;
    const calling = chat.calls.length > 0;
    // The label speaks whatever the machine knows about the quiet: the
    // doors mid-crossing, the reasoning counter (a thinking model's
    // long silence drawn as visible work), and the elapsed wall — so a
    // two-minute first burst reads as "thinking 5.2k · 1:43", never as
    // a dead window.
    const footer = useMemo(() => {
        if (!(chat.working && (calling || !streamingNow))) return null;
        const clock =
            chat.pulse !== null && chat.pulse.ms >= 5000
                ? `${Math.floor(chat.pulse.ms / 60000)}:${String(Math.floor((chat.pulse.ms % 60000) / 1000)).padStart(2, '0')}`
                : null;
        const thinking = chat.pulse !== null && chat.pulse.thinking > 0 ? `thinking ${(chat.pulse.thinking / 1000).toFixed(1)}k` : null;
        const label = [chat.calls.join(' · ') || null, thinking, clock].filter(Boolean).join(' · ');
        return <TypingIndicator T={T} label={label || undefined} />;
    }, [chat.working, calling, chat.calls, chat.pulse, streamingNow, T]);
    S.populated = data.length > 0;
    if (data.length === 0 && settled) {
        // the rebuild begins: fresh generation, invisible, following —
        // set during render (the derived-state pattern): the cleared
        // feed must never paint one frame of the stale one
        generation.current += 1;
        S.settled = false;
        S.stable = 0;
        S.ticks = 0;
        S.grew = false;
        setSettled(false);
        setAtBottom(true);
    }

    const onScroll = useCallback(
        (event: { nativeEvent: { contentOffset: { y: number }; contentSize: { height: number }; layoutMeasurement: { height: number } } }) => {
            const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
            const previous = S.lastOffset;
            S.lastOffset = contentOffset.y;
            // Until the rebuild settles — and while a landing is in
            // flight — scroll events are the platform's own (clamps,
            // layout shifts), never the reader's intent: they must not
            // kill follow.
            if (!S.settled || S.pending) return;
            const distance = contentSize.height - (contentOffset.y + layoutMeasurement.height);
            if (chat.follow.current) {
                // Following breaks ONLY on the reader's own upward pull:
                // wide distance + the offset moving UP. Growth below
                // (new content) widens the distance at a non-moving
                // offset and is the landing loop's business, not a
                // reason to strand the follower.
                if (distance > WIDE && contentOffset.y < previous - 1) {
                    chat.follow.current = false;
                    setAtBottom(false);
                }
            } else if (distance < NARROW) {
                chat.follow.current = true;
                setAtBottom(true);
            }
        },
        [S, chat.follow],
    );

    // The infinite scroll: the reader nears the top of what is drawn,
    // and one older page rides in off the journal. Guarded until the
    // rebuild settles — a mounting list stands at offset 0 and would
    // pull for no reader.
    const onStartReached = useCallback(() => {
        if (!S.settled || S.digging) return;
        S.digging = true;
        void chat.older().then(prepended => {
            if (prepended) S.anchor = S.lastOffset;
            S.digging = false;
        });
    }, [S, chat]);

    const onContentSizeChange = useCallback(
        (_w: number, h: number) => {
            // An anchored change is the prepended page landing: the feed
            // grew ABOVE the reader, so the growth is handed back to the
            // offset — the words under their eyes stay put (web has no
            // maintainVisibleContentPosition; the anchoring is ours).
            // Growth above is not growth below: no landing loop for it.
            if (S.anchor !== null) {
                const delta = h - S.contentH;
                S.contentH = h;
                if (delta > 0 && !chat.follow.current) {
                    chat.list.current?.scrollToOffset({ offset: S.anchor + delta, animated: false });
                }
                S.anchor = null;
                if (!chat.follow.current) return;
            }
            S.contentH = h;
            S.grew = true;
            loop();
        },
        [S, chat.follow, chat.list, loop],
    );

    // The row renderer is stable across stream flushes — with memoized
    // rows this makes a token flush repaint exactly ONE bubble.
    const renderItem = useCallback(
        ({ item }: { item: Row }) =>
            isGroup(item) ? (
                <ToolGroupCard group={item} open={groupOpen(item, openState)} openCards={openState.cards} onToggle={toggleGroup} onToggleCard={toggleCard} T={T} />
            ) : (
                <BubbleRow item={item} client={client} T={T} open={openState.cards.has(item.key)} onToggleCard={toggleCard} />
            ),
        [client, T, openState, toggleGroup, toggleCard],
    );

    return (
        <View style={T.styles.chat}>
            <FlatList
                key={`feed-${generation.current}`}
                ref={chat.list}
                style={[T.styles.chat, !settled && { opacity: 0 }]}
                contentContainerStyle={[T.styles.chatContent, T.styles.measure]}
                data={data}
                keyExtractor={b => b.key}
                // the fold state lives outside `data` (it is keyed by
                // crossing, not by row), so the list must be told to re-read
                // its rows when a card or a run opens or closes
                extraData={openState}
                // The whole look back renders at once — a virtualized
                // hole above a huge landed offset paints BLANK on web
                // until a scroll recomputes it; measured rows cannot.
                initialNumToRender={60}
                maxToRenderPerBatch={60}
                windowSize={21}
                onScroll={onScroll}
                onStartReached={onStartReached}
                // a quarter of a viewport from the drawn top — the old
                // full-viewport threshold pulled pages the reader never
                // asked for and each prepend risked an anchor hop
                onStartReachedThreshold={0.25}
                // Unthrottled intent: a reader wheeling up must kill
                // follow BEFORE the next landing fires, or the feed
                // yanks them back down.
                scrollEventThrottle={16}
                onLayout={loop}
                onContentSizeChange={onContentSizeChange}
                renderItem={renderItem}
                ListFooterComponent={footer}
            />
            {!atBottom && (
                <Pressable style={T.styles.toPresent} onPress={toPresent}>
                    <Text style={T.styles.toPresentText}>↓</Text>
                </Pressable>
            )}
        </View>
    );
}
