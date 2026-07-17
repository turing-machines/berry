// A crossing as a card in the chat — the ONE render of a
// tool_use/tool_result pair, model or world. Three parameters, the same
// for any pair: the tool's NAME, its INPUT (the arguments a model gave,
// or the provenance the world stamped), and the RESULT content. A door
// the model crossed (call, lookup, spawn…) and a letter the world
// landed (a daemon, a post, the board, the clock) draw with the
// identical card. No per-door parsing, no letter branch, no mail bubble
// beside it: a letter is not the operator, it is a pair, drawn here.
//
// The card RESTS FOLDED: one line — the name and the input said as
// plain key: value words (JSON braces and quotes are wire spelling,
// not reading matter; how a pair LOOKS is the glass's own decision,
// the Artifacts precedent) — so a working machine reads as a quiet
// ledger, not a wall of dumps. A tap opens the pair: the input whole,
// the result verbatim. A long result then clamps to CLAMP lines
// behind its own expand toggle, so a firehose never buries the
// conversation but stays two taps from whole.
//
// One card decoration beyond the three parameters: a letter whose trust
// is 'external' (a daemon relayed raw outside bytes — the prompt-injection
// surface) wears a caution marker, so the operator SEES untrusted input as
// input. Trust rides the frame, derived once by the machine's trustOf.
import React, { memo, useMemo, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import type { Theme } from '../theme';
import type { Tool } from './feed';

const CLAMP = 12; // visual lines shown before a long result folds

// One input value as a word: strings ride bare (their quotes are wire
// spelling), scalars as themselves, nested shapes stay compact JSON —
// the one honest spelling a tree has on a single line.
const wordOf = (value: unknown): string =>
    typeof value === 'string' ? value : value !== null && typeof value === 'object' ? JSON.stringify(value) : String(value);

// The input arrives as compact JSON (feed.ts toolOf). The glass reads
// it back into key: value words; a non-object input (a bare string, a
// wire oddity) rides verbatim — the card never invents structure.
const prettyInput = (raw: string): { line: string; rows: readonly (readonly [string, string])[] | null } => {
    if (raw.length === 0) return { line: '', rows: null };
    try {
        const parsed: unknown = JSON.parse(raw);
        if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
            const rows = Object.entries(parsed).map(([key, value]) => [key, wordOf(value)] as const);
            return { line: rows.map(([key, value]) => `${key}: ${value.replace(/\s+/g, ' ')}`).join('  ·  '), rows };
        }
    } catch {
        /* not JSON — a bare string input rides verbatim */
    }
    return { line: raw.replace(/\s+/g, ' '), rows: null };
};

// memo: cards are immutable once pushed; the stream must not re-split a
// thousand-line shell dump on every token flush. The card's OPEN bit is
// not its own — the feed HOLDS it, keyed by the crossing's immutable key
// (ChatFeed / ToolGroupCard), so a card the reader opened survives its ROW
// being reclassified under a fold: a lone card absorbed into a run, or a
// run re-keyed when an older page lands above, both remount the card, and a
// remount here reads the same held bit instead of resetting to folded. The
// long-result 'whole' toggle stays local — a coarser, second fold with
// nothing worth carrying across those rare remounts.
export const ToolCard = memo(function ToolCard({ tool, toolKey, T, open, onToggle }: { tool: Tool; toolKey: string; T: Theme; open: boolean; onToggle: (key: string) => void }) {
    const [whole, setWhole] = useState(false);
    const { line, rows } = useMemo(() => prettyInput(tool.input), [tool.input]);
    // long by either measure: many lines (a shell dump) OR one very wide
    // line (a big JSON blob) — numberOfLines clamps VISUAL lines, so it
    // folds both once we decide the result is worth folding
    const { lines, long } = useMemo(() => {
        const count = tool.content.length > 0 ? tool.content.split('\n').length : 0;
        return { lines: count, long: count > CLAMP || tool.content.length > 600 };
    }, [tool.content]);
    // nothing folded away = nothing to open: a bodiless pair whose whole
    // input already fits the line stays a plain row, no dead chevron
    const openable = tool.content.length > 0 || line.length > 100 || tool.input.split('\n').length > 1;
    return (
        <View style={[T.styles.toolBody, !open && T.styles.toolBodyFolded]}>
            <Pressable style={T.styles.toolHeader} onPress={openable ? () => onToggle(toolKey) : undefined} hitSlop={4}>
                <Text style={T.styles.toolIcon}>⚙︎</Text>
                <Text style={T.styles.toolName}>{tool.name}</Text>
                {tool.trust === 'external' && <Text style={T.styles.toolExternal}>⚠ external</Text>}
                {line.length > 0 && (
                    <Text style={T.styles.toolInput} numberOfLines={1}>
                        {line}
                    </Text>
                )}
                {openable && <Text style={T.styles.toolChevron}>{open ? '▾' : '▸'}</Text>}
            </Pressable>
            {open && rows !== null && rows.length > 0 && (
                <View style={T.styles.toolParams}>
                    {rows.map(([key, value]) => (
                        <Text key={key} style={T.styles.toolParam} selectable>
                            <Text style={T.styles.toolParamKey}>{key}</Text> {value}
                        </Text>
                    ))}
                </View>
            )}
            {open && rows === null && line.length > 100 && (
                <Text style={T.styles.toolParam} selectable>
                    {tool.input}
                </Text>
            )}
            {open && tool.content.length > 0 && (
                <Text style={T.styles.toolContent} selectable numberOfLines={long && !whole ? CLAMP : undefined}>
                    {tool.content}
                </Text>
            )}
            {open && long && (
                <Pressable onPress={() => setWhole(current => !current)} hitSlop={6}>
                    <Text style={T.styles.toolMore}>{whole ? '▾ collapse' : `▸ expand · ${lines} lines`}</Text>
                </Pressable>
            )}
        </View>
    );
});
