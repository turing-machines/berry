// The roster rail — ONE list over ONE read (docs/RESIDENT.md §F): every
// life on the machine as one row shape, drawn by one loop. A native
// agent's row moves the foreground (the /fg verb over the wire); a
// foreign lane's row turns the LENS (watching is never a focus move);
// a standing body with no traffic yet lists chatless until it speaks.
// The rail is a courtesy view: it refreshes off the glass events
// (spawn/park/wake/begin, the socket's guest pulse, a resident's stand
// or exit) and never blocks the stream.
import React from 'react';
import { Pressable, Text, View } from 'react-native';
import type { Theme } from '../theme';
import type { RosterEntry, Watching } from './useChat';

// One row per watchable thing, derived from the one list: a native
// agent is one row; a foreign lane is one row per conversation (asides
// stay off — a titler's probe is not a chat); a silent stander is one
// row with nothing to open yet.
type RailRow = {
    readonly key: string;
    readonly label: string;
    readonly meta: string;
    readonly active: boolean;
    readonly onPress: () => void;
};

export function RosterRail({
    roster,
    watching,
    onFocus,
    onWatch,
    T,
}: {
    roster: readonly RosterEntry[];
    watching: Watching | null;
    onFocus: (agent: number) => void;
    onWatch: (plane: number, visit: number) => void;
    T: Theme;
}) {
    const rows: RailRow[] = roster.flatMap((entry): RailRow[] => {
        if (typeof entry.agent === 'number') {
            const agent = entry.agent;
            const active = entry.focused === true && watching === null;
            return [
                {
                    key: `a${agent}`,
                    label: `${active ? '● ' : ''}${agent} · ${entry.system ?? ''}`,
                    meta: `ep ${entry.episode ?? 0} · ${entry.size ?? 0} tok`,
                    active,
                    onPress: () => onFocus(agent),
                },
            ];
        }
        const visits = (entry.visits ?? []).filter(visit => visit.aside !== true);
        if (visits.length === 0) {
            // a standing body with no conversation yet — listed, not yet openable
            if (entry.standing !== true || entry.name === null) return [];
            return [
                {
                    key: `s${entry.name}`,
                    label: entry.name,
                    meta: 'standing',
                    active: false,
                    onPress: () => {},
                },
            ];
        }
        return visits.map(visit => {
            const active = watching !== null && watching.plane === entry.plane && watching.visit === visit.visit;
            return {
                key: `p${entry.plane}.${visit.visit}`,
                label: `${active ? '● ' : ''}${visit.label ?? entry.name ?? `visit ${visit.visit}`}`,
                meta: `${visit.messages} msg${entry.standing === true ? ' · standing' : ''}`,
                active,
                onPress: () => onWatch(entry.plane as number, visit.visit),
            };
        });
    });
    return (
        <View style={T.styles.rail}>
            <Text style={T.styles.railTitle}>roster</Text>
            {rows.map(row => (
                <Pressable key={row.key} style={[T.styles.railItem, row.active && T.styles.railItemActive]} onPress={row.onPress}>
                    <Text style={[T.styles.railText, row.active && T.styles.railTextActive]} numberOfLines={1}>
                        {row.label}
                    </Text>
                    <Text style={T.styles.railMeta}>{row.meta}</Text>
                </Pressable>
            ))}
        </View>
    );
}
