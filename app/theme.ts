// Themes (the reference stack's RFC-0032): palettes are data; both
// stylesheets are built once per palette. Every component paints with the
// Theme it is handed — no component owns colors of its own, so a new
// surface inherits the whole look for free.
import { Platform, StyleSheet } from 'react-native';

export const MONO = Platform.OS === 'web' ? 'monospace' : Platform.OS === 'ios' ? 'Menlo' : 'monospace';

const DARK = {
    name: 'dark' as const,
    bg: '#0b0d10',
    surface: '#12161c',
    border: '#1a1f26',
    surfaceAlt: '#1d2733',
    text: '#dce3ec',
    dim: '#5c6470',
    accent: '#9fd49f',
    onAccent: '#0b0d10',
    chip: '#9fb4d0',
    blue: '#2b4a78',
    onBlue: '#dce3ec',
    bubbleMain: '#171c23',
    code: '#c8e0c8',
    codeBg: '#0b0d10',
    tableBorder: '#2a3340',
    link: '#8ab4f8',
    error: '#d08080',
    exit: '#d0a0a0',
};
const LIGHT: Palette = {
    name: 'light',
    bg: '#f4f6f9',
    surface: '#ffffff',
    border: '#e1e6ee',
    surfaceAlt: '#e7ecf3',
    text: '#1c2430',
    dim: '#7a8494',
    accent: '#2f7d43',
    onAccent: '#ffffff',
    chip: '#46607e',
    blue: '#cfe0f7',
    onBlue: '#16283e',
    bubbleMain: '#eef1f5',
    code: '#1e5b2e',
    codeBg: '#eef1f5',
    tableBorder: '#d4dae3',
    link: '#1a63d8',
    error: '#b04a4a',
    exit: '#a85454',
};
export type Palette = Omit<typeof DARK, 'name'> & { name: 'dark' | 'light' };

// The full markdown surface (tables included) in the app's palette — the
// library owns the parsing; we only paint it.
const buildMd = (c: Palette) =>
    StyleSheet.create({
        body: { color: c.text, fontSize: 15, lineHeight: 21 },
        paragraph: { marginTop: 0, marginBottom: 6 },
        heading1: { fontSize: 20, fontWeight: '700', marginTop: 6, marginBottom: 4 },
        heading2: { fontSize: 18, fontWeight: '700', marginTop: 6, marginBottom: 4 },
        heading3: { fontSize: 16, fontWeight: '700', marginTop: 4, marginBottom: 2 },
        strong: { fontWeight: '700' },
        em: { fontStyle: 'italic' },
        link: { color: c.link, textDecorationLine: 'underline' },
        blockquote: {
            backgroundColor: 'transparent',
            borderLeftWidth: 3,
            borderLeftColor: c.blue,
            paddingLeft: 10,
            marginLeft: 0,
            opacity: 0.9,
        },
        // The library's defaults give inline code padding:10 + a border —
        // taller than the body's 21px line, so neighbouring lines overlap.
        // Flatten it to fit INSIDE the line box.
        code_inline: {
            backgroundColor: c.codeBg,
            color: c.code,
            fontFamily: MONO,
            fontSize: 13,
            lineHeight: 18,
            borderWidth: 0,
            borderRadius: 4,
            paddingVertical: 1,
            paddingHorizontal: 4,
        },
        code_block: {
            backgroundColor: c.codeBg,
            color: c.code,
            fontFamily: MONO,
            fontSize: 13,
            borderRadius: 8,
            borderWidth: 0,
            padding: 10,
        },
        fence: {
            backgroundColor: c.codeBg,
            color: c.code,
            fontFamily: MONO,
            fontSize: 13,
            borderRadius: 8,
            borderWidth: 0,
            padding: 10,
        },
        table: { borderWidth: 1, borderColor: c.tableBorder, borderRadius: 6, marginVertical: 4 },
        thead: { backgroundColor: c.surface },
        th: { padding: 6, fontWeight: '700' },
        tr: { borderBottomWidth: 1, borderColor: c.tableBorder },
        td: { padding: 6 },
        hr: { backgroundColor: c.tableBorder, height: 1, marginVertical: 8 },
        bullet_list: { marginBottom: 6 },
        ordered_list: { marginBottom: 6 },
    });

const buildStyles = (c: Palette) =>
    StyleSheet.create({
        screen: { flex: 1, backgroundColor: c.bg },
        topbar: {
            flexDirection: 'row',
            alignItems: 'center',
            gap: 8,
            paddingHorizontal: 12,
            paddingTop: Platform.OS === 'web' ? 12 : 48,
            paddingBottom: 10,
            borderBottomWidth: 1,
            borderBottomColor: c.border,
            // the bar stacks ABOVE the workspace (which follows it in
            // the tree and would otherwise paint over anything the bar
            // drops down — the machines menu): above the overlay's 10
            // and the pane seam's 10
            zIndex: 30,
        },
        title: { color: c.text, fontSize: 18, fontWeight: '700', marginRight: 4 },
        setting: {
            flex: 1,
            backgroundColor: c.surface,
            color: c.text,
            borderRadius: 8,
            paddingHorizontal: 10,
            paddingVertical: 6,
            fontSize: 13,
        },
        connect: {
            backgroundColor: c.surfaceAlt,
            borderRadius: 8,
            paddingHorizontal: 12,
            paddingVertical: 8,
            minWidth: 44,
            alignItems: 'center',
        },
        connectText: { color: c.accent, fontSize: 13, fontWeight: '600' },
        exitText: { color: c.exit, fontSize: 13, fontWeight: '600' },
        authCard: {
            alignSelf: 'center',
            width: '100%',
            maxWidth: 380,
            marginTop: 28,
            padding: 20,
            gap: 10,
            backgroundColor: c.surface,
            borderRadius: 14,
            borderWidth: 1,
            borderColor: c.border,
        },
        authTitle: { color: c.text, fontSize: 16, fontWeight: '700', marginBottom: 4 },
        authInput: {
            backgroundColor: c.bg,
            color: c.text,
            borderRadius: 8,
            paddingHorizontal: 12,
            paddingVertical: 9,
            fontSize: 14,
            borderWidth: 1,
            borderColor: c.border,
        },
        authError: { color: c.error, fontSize: 12 },
        authRow: { flexDirection: 'row', gap: 8, marginTop: 4 },
        authButton: {
            flex: 1,
            backgroundColor: c.surfaceAlt,
            borderRadius: 8,
            paddingVertical: 10,
            alignItems: 'center',
        },
        authPrimary: { backgroundColor: c.accent },
        authPrimaryText: { color: c.bg, fontSize: 14, fontWeight: '700' },
        authButtonText: { color: c.text, fontSize: 14, fontWeight: '600' },
        authHint: { color: c.dim, fontSize: 11, textAlign: 'center', marginTop: 2 },
        body: { flex: 1, flexDirection: 'row' },
        // THE MEASURE — the one reading column every content surface
        // sits in (the chat feed, the composer, the panels): capped and
        // centered, so a wide window widens the MARGINS, never the line
        // length — full-bleed text is unreadable and unworkable. The
        // embedded browser pane is the deliberate exception: a page
        // owns its own layout.
        measure: { width: '100%', maxWidth: 860, alignSelf: 'center' },
        // The workspace layers: the chat (feed + composer) is the BASE and
        // is never unmounted or display:none'd — on web display:none
        // collapses the scroller and burns its offset, so a panel visit
        // used to teleport the feed (measured live). Panels draw OVER it.
        workspace: { flex: 1 },
        overlay: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: c.bg, zIndex: 10 },
        rail: {
            width: 150,
            borderRightWidth: 1,
            borderRightColor: c.border,
            paddingVertical: 10,
            paddingHorizontal: 8,
            gap: 6,
        },
        railTitle: { color: c.dim, fontSize: 11, marginBottom: 2, paddingHorizontal: 8 },
        railItem: { borderRadius: 8, paddingVertical: 6, paddingHorizontal: 8 },
        railItemActive: { backgroundColor: c.surfaceAlt },
        railText: { color: c.dim, fontSize: 13, fontWeight: '600' },
        railTextActive: { color: c.text },
        railMeta: { color: c.dim, fontSize: 10, marginTop: 1 },
        chat: { flex: 1 },
        chatContent: { padding: 12, gap: 8 },
        // The jump-to-present button: floats over the feed while the reader
        // is up in the scrollback; a tap returns to the stream's end.
        toPresent: {
            position: 'absolute',
            right: 14,
            bottom: 14,
            width: 40,
            height: 40,
            borderRadius: 20,
            backgroundColor: c.surfaceAlt,
            borderWidth: 1,
            borderColor: c.border,
            alignItems: 'center',
            justifyContent: 'center',
        },
        toPresentText: { color: c.accent, fontSize: 18, fontWeight: '700' },
        bubble: { maxWidth: '82%', borderRadius: 12, paddingHorizontal: 12, paddingVertical: 8 },
        you: { alignSelf: 'flex-end', backgroundColor: c.blue },
        main: { alignSelf: 'flex-start', backgroundColor: c.bubbleMain },
        // A letter — the world reaching into the context — is NOT the
        // operator and wears no bubble of its own: it is a crossing,
        // drawn by the one crossing card below, on the machine's side
        // beside the model's own door crossings. The operator ALONE
        // rides flex-end (the bare 'you' bubble).
        meta: { alignSelf: 'center', backgroundColor: 'transparent', paddingVertical: 2 },
        bubbleText: { color: c.text, fontSize: 15, lineHeight: 21 },
        // The typing indicator (chat/TypingIndicator): the machine-side
        // bubble holding the three-dot wave — sized to the height a
        // one-line answer will take, so the settle swaps content, not
        // layout.
        typingBubble: { paddingVertical: 11 },
        typingDots: { flexDirection: 'row', alignItems: 'center', gap: 5, height: 15 },
        typingDot: { width: 7, height: 7, borderRadius: 3.5, backgroundColor: c.dim },
        systemText: { color: c.dim, fontSize: 12 },
        // The glass: the machine's protocol events, one dim line each —
        // compactions, binds, spawns, recalls narrated between the bubbles.
        glassText: { color: c.dim, fontSize: 11, fontFamily: MONO },
        // Crossing cards: the ONE render of a crossing, model or world —
        // a quiet card on the machine's side. Three parameters, the same
        // for any crossing: its NAME, its INPUT (arguments or
        // provenance), the CONTENT. No per-door parsing, no letter
        // branch.
        toolBubble: {
            alignSelf: 'flex-start',
            backgroundColor: c.surface,
            borderWidth: 1,
            borderColor: c.border,
            minWidth: 220,
        },
        toolBody: { gap: 6 },
        // folded cards share ONE width — a ledger reads as a column,
        // not as bubbles sized by whatever their dumps happened to be;
        // the row ellipsizes inside. An OPEN card sizes to its content.
        toolBodyFolded: { width: 440, maxWidth: '100%' },
        toolHeader: { flexDirection: 'row', alignItems: 'center', gap: 8 },
        toolIcon: { fontSize: 13 },
        toolName: { color: c.text, fontSize: 12, fontWeight: '700', fontFamily: MONO },
        // the untrusted-input marker: a letter whose trust is 'external'
        // (a daemon relayed raw outside bytes) wears this caution pill in
        // the header, so injection-surface content reads AS external
        toolExternal: { color: c.error, fontSize: 10, fontWeight: '700', fontFamily: MONO },
        // the input rides one line, monospace and dim — the arguments a
        // model gave, or the provenance the world stamped, said as plain
        // key: value words on the folded card's one row
        toolInput: { color: c.dim, fontSize: 12, fontFamily: MONO, flex: 1 },
        // the fold marker at the row's end — the card rests folded, a
        // tap opens the pair
        toolChevron: { color: c.accent, fontSize: 12, fontFamily: MONO },
        // the opened card's input, one key: value per line, whole
        toolParams: { gap: 2 },
        toolParam: { color: c.text, fontSize: 12, fontFamily: MONO },
        toolParamKey: { color: c.dim },
        // the result content, verbatim — the same for a shell dump or a
        // daemon's words
        toolContent: { color: c.text, fontSize: 14, lineHeight: 20 },
        // the expand/collapse toggle under a long result — one tap folds a
        // firehose or opens it whole
        toolMore: { color: c.accent, fontSize: 12, fontFamily: MONO, marginTop: 2 },
        // an opened run of crossings (ToolGroupCard): its member cards
        // stacked with a little air and a hair of indent, so they read as
        // belonging to the fold above
        groupCards: { gap: 10, marginTop: 6, paddingLeft: 2 },
        mediaImage: { width: 260, height: 195, borderRadius: 10, backgroundColor: c.bg },
        mediaChip: { color: c.chip, fontSize: 12, marginTop: 6 },
        // The attachment layout (MediaGroup + ChatFeed's split bubble):
        // the stack holds the tile group and the words' own pill, aligned
        // by the speaker; tiles wrap two-up when several, one large when
        // alone; audio rows and document cards take full-width lines.
        mediaStack: { maxWidth: '82%', gap: 6 },
        stackYou: { alignSelf: 'flex-end', alignItems: 'flex-end' },
        stackMain: { alignSelf: 'flex-start', alignItems: 'flex-start' },
        stackPill: { maxWidth: '100%' },
        mediaGroup: { gap: 6, minWidth: 220 },
        mediaGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
        mediaTile: { width: 148, height: 148, borderRadius: 10, backgroundColor: c.bg },
        mediaRow: { gap: 2, width: 260, maxWidth: '100%' },
        mediaName: { color: c.text, fontSize: 12, fontWeight: '600' },
        // a document (or a not-yet-loaded player): the NAMED card — the
        // filename leads, type as quiet provenance
        docCard: {
            flexDirection: 'row',
            alignItems: 'center',
            gap: 8,
            backgroundColor: c.surface,
            borderWidth: 1,
            borderColor: c.border,
            borderRadius: 10,
            paddingHorizontal: 10,
            paddingVertical: 8,
            minWidth: 200,
        },
        docIcon: { fontSize: 18 },
        docBody: { flex: 1, minWidth: 0 },
        docName: { color: c.text, fontSize: 13, fontWeight: '600' },
        docMeta: { color: c.dim, fontSize: 11 },
        pendingRow: { flexDirection: 'row', gap: 6, paddingHorizontal: 12, paddingBottom: 4 },
        chip: {
            color: c.chip,
            backgroundColor: c.surface,
            borderRadius: 6,
            paddingHorizontal: 8,
            paddingVertical: 3,
            fontSize: 12,
        },
        // the bar spans the window (the border reads as the chat's
        // floor); the row inside sits in the measure like the feed above
        composerBar: { borderTopWidth: 1, borderTopColor: c.border },
        composer: {
            flexDirection: 'row',
            alignItems: 'center',
            gap: 8,
            padding: 10,
        },
        iconButton: {
            width: 38,
            height: 38,
            borderRadius: 19,
            backgroundColor: c.surfaceAlt,
            alignItems: 'center',
            justifyContent: 'center',
        },
        iconText: { color: c.chip, fontSize: 18 },
        send: { backgroundColor: c.accent },
        sendText: { color: c.bg, fontSize: 18, fontWeight: '700' },
        input: {
            flex: 1,
            backgroundColor: c.surface,
            color: c.text,
            borderRadius: 19,
            paddingHorizontal: 14,
            paddingVertical: 9,
            fontSize: 15,
        },
        // The tasks/intents panel — the operator planes as lists,
        // sitting in the measure like every content surface.
        panel: { flex: 1, padding: 12, gap: 14, width: '100%', maxWidth: 860, alignSelf: 'center' },
        panelTitle: { color: c.dim, fontSize: 12, fontWeight: '700', letterSpacing: 1.2, textTransform: 'uppercase' },
        panelRow: {
            flexDirection: 'row',
            alignItems: 'center',
            gap: 8,
            backgroundColor: c.surface,
            borderRadius: 8,
            paddingHorizontal: 10,
            paddingVertical: 8,
        },
        panelMain: { color: c.text, fontSize: 13, flex: 1 },
        panelMeta: { color: c.dim, fontSize: 11 },
        panelAct: { color: c.exit, fontSize: 12, fontWeight: '600' },
        panelForm: { flexDirection: 'row', gap: 6 },
        // The artifact viewer — the list of names beside one artifact
        // at a pin; the body pane draws by the artifact's own type.
        artifactsSplit: { flex: 1, flexDirection: 'row', gap: 14 },
        artifactList: { width: 240, flexGrow: 0 },
        artifactViewer: { flex: 1, borderWidth: 1, borderColor: c.border, borderRadius: 12, padding: 12, gap: 10 },
        artifactHead: { flexDirection: 'row', alignItems: 'center', gap: 10 },
        artifactCode: { color: c.text, fontSize: 12, fontFamily: MONO, lineHeight: 18 },
        artifactMedia: { width: '100%', height: 360, borderRadius: 8, backgroundColor: c.bg },
        // The browser pane — chat left, a standing service's live page
        // right (browser/BrowserPane): the split row holds both, the
        // pane collapses to nothing, and the topbar toggle wears a dot
        // when a link landed while it was collapsed.
        split: { flex: 1, flexDirection: 'row' },
        chatColumn: { flex: 1 },
        // the draggable seam between the chat and the pane: a grab zone
        // wide enough for a finger, visually silent — the pane's own
        // left border draws the line; the web cursor names the
        // affordance. The reader sets the split, the choice survives
        // reloads (the theme precedent).
        paneSplit: { width: 8, marginLeft: -4, marginRight: -4, zIndex: 10, ...(Platform.OS === 'web' ? ({ cursor: 'col-resize' } as object) : {}) },
        // the pane's default share of the row while the reader has not
        // dragged the seam — the seam's own width state replaces it
        paneFlex: { flex: 1 },
        pane: { flex: 1, borderLeftWidth: 1, borderLeftColor: c.border, backgroundColor: c.bg },
        paneBar: {
            flexDirection: 'row',
            alignItems: 'center',
            gap: 6,
            paddingHorizontal: 8,
            paddingVertical: 6,
            borderBottomWidth: 1,
            borderBottomColor: c.border,
        },
        paneChip: { borderRadius: 6, paddingHorizontal: 8, paddingVertical: 4 },
        paneChipActive: { backgroundColor: c.surfaceAlt },
        paneChipText: { color: c.dim, fontSize: 12, fontWeight: '600', fontFamily: MONO },
        paneChipTextActive: { color: c.text, fontSize: 12, fontWeight: '600', fontFamily: MONO },
        paneUrl: { flex: 1, color: c.dim, fontSize: 11, fontFamily: MONO },
        paneAct: { color: c.accent, fontSize: 14, fontWeight: '600', paddingHorizontal: 6, paddingVertical: 2 },
        paneBody: { flex: 1 },
        paneEmpty: { color: c.dim, fontSize: 12, textAlign: 'center', marginTop: 24, paddingHorizontal: 16 },
        paneNativeCard: {
            alignSelf: 'center',
            marginTop: 24,
            gap: 8,
            alignItems: 'center',
            backgroundColor: c.surface,
            borderWidth: 1,
            borderColor: c.border,
            borderRadius: 12,
            paddingHorizontal: 16,
            paddingVertical: 14,
            maxWidth: 320,
        },
        paneBadge: { position: 'absolute', top: 4, right: 4, width: 8, height: 8, borderRadius: 4, backgroundColor: c.accent },
    });

export const THEMES = {
    dark: { c: DARK as Palette, styles: buildStyles(DARK), md: buildMd(DARK) },
    light: { c: LIGHT, styles: buildStyles(LIGHT), md: buildMd(LIGHT) },
};
export type Theme = (typeof THEMES)['dark'];
export type ThemeName = keyof typeof THEMES;
