// A folded run of crossings — one quiet row for a whole work-stretch (a
// parallel burst, or an agentic call-after-call), so a tool storm reads as
// "the agent did N things" instead of N cards burying the conversation.
// The row RESTS FOLDED: the icon, a count, and the tally said as plain
// words (Read ×3  ·  Bash ×2  ·  exec) — the same ledger a single card
// keeps, one level up. A tap opens the run into its individual crossing
// cards, each still its own fold to input + result. Nothing a lone card
// would have shown is hidden; the fold only spares the reader the run's
// bulk until they ask for it.
//
// The row owns NO fold state of its own — the feed HOLDS it (open, and the
// per-member open cards), keyed by the crossings' immutable keys, so a
// remount from a row re-key (an older page landing above merges this run
// with earlier crossings and renames it) reads the same truth and never
// folds what the reader was reading.
//
// memo with a MEMBERS comparator, not the default shallow one: rowsOf
// rebuilds a fresh group wrapper on every stream flush (the feed's data is
// rederived per frame), but the folded crossings are immutable and
// identity-stable once pushed — so the row repaints only when its OWN fold
// changes (opened/closed), a member is actually added to the run (the live
// wire growing it), or a member's own card opens/closes; never on a token
// flush of some bubble below.
import React, { memo } from 'react';
import { Pressable, Text, View } from 'react-native';
import type { Theme } from '../theme';
import { tally, type ToolGroup } from './feed';
import { ToolCard } from './ToolCard';

export const ToolGroupCard = memo(
    function ToolGroupCard({
        group,
        open,
        openCards,
        onToggle,
        onToggleCard,
        T,
    }: {
        group: ToolGroup;
        open: boolean;
        openCards: ReadonlySet<string>;
        onToggle: (group: ToolGroup) => void;
        onToggleCard: (key: string) => void;
        T: Theme;
    }) {
        const summary = tally(group.tools)
            .map(([name, count]) => (count > 1 ? `${name} ×${count}` : name))
            .join('  ·  ');
        return (
            <View style={[T.styles.bubble, T.styles.toolBubble]}>
                <View style={[T.styles.toolBody, !open && T.styles.toolBodyFolded]}>
                    <Pressable style={T.styles.toolHeader} onPress={() => onToggle(group)} hitSlop={4}>
                        <Text style={T.styles.toolIcon}>⚙︎</Text>
                        <Text style={T.styles.toolName}>{group.tools.length} tools</Text>
                        <Text style={T.styles.toolInput} numberOfLines={1}>
                            {summary}
                        </Text>
                        <Text style={T.styles.toolChevron}>{open ? '▾' : '▸'}</Text>
                    </Pressable>
                    {open && (
                        <View style={T.styles.groupCards}>
                            {group.tools.map(b => (
                                <ToolCard key={b.key} tool={b.tool!} toolKey={b.key} open={openCards.has(b.key)} onToggle={onToggleCard} T={T} />
                            ))}
                        </View>
                    )}
                </View>
            </View>
        );
    },
    (prev, next) =>
        prev.T === next.T &&
        prev.open === next.open &&
        prev.onToggle === next.onToggle &&
        prev.onToggleCard === next.onToggleCard &&
        prev.group.tools.length === next.group.tools.length &&
        prev.group.tools.every((t, i) => t === next.group.tools[i] && prev.openCards.has(t.key) === next.openCards.has(t.key)),
);
