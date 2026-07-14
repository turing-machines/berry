// The agents rail — the TUI's agents pane, cut to a sidebar: who runs
// now, who holds the foreground, one tap to move it (the /fg verb over
// the wire). The rail is a courtesy view: it refreshes off the glass
// events (spawn/park/wake/begin) and never blocks the stream.
import React from 'react';
import { Pressable, Text, View } from 'react-native';
import type { Theme } from '../theme';
import type { AgentInfo } from './useChat';

export function AgentsRail({
    agents,
    onFocus,
    T,
}: {
    agents: readonly AgentInfo[];
    onFocus: (agent: number) => void;
    T: Theme;
}) {
    return (
        <View style={T.styles.rail}>
            <Text style={T.styles.railTitle}>agents</Text>
            {agents.map(entry => (
                <Pressable
                    key={entry.agent}
                    style={[T.styles.railItem, entry.focused && T.styles.railItemActive]}
                    onPress={() => !entry.focused && onFocus(entry.agent)}
                >
                    <Text style={[T.styles.railText, entry.focused && T.styles.railTextActive]} numberOfLines={1}>
                        {entry.focused ? '● ' : ''}
                        {entry.agent} · {entry.system}
                    </Text>
                    <Text style={T.styles.railMeta}>ep {entry.episode} · {entry.size} tok</Text>
                </Pressable>
            ))}
        </View>
    );
}
