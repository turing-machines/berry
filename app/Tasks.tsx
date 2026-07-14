// The operator planes as lists: named work (/tasks) and standing
// intents (/schedule). Absent planes hide their section — the app
// renders the doors the deployment mounted, nothing else.
import React, { useCallback, useEffect, useState } from 'react';
import { FlatList, Pressable, Text, TextInput, View } from 'react-native';
import type { Theme } from './theme';

type Client = {
    tasks(): Promise<readonly Record<string, unknown>[]>;
    task(input: { title?: string; input: string }): Promise<string>;
    cancelTask(id: string): Promise<boolean>;
    schedules(): Promise<readonly Record<string, unknown>[]>;
    schedule(input: { text: string; every?: string; at?: string }): Promise<string>;
    retire(id: string): Promise<boolean>;
};

export function TasksPanel({ client, T }: { client: Client; T: Theme }) {
    const [tasks, setTasks] = useState<readonly Record<string, unknown>[] | null>(null);
    const [intents, setIntents] = useState<readonly Record<string, unknown>[] | null>(null);
    const [taskDraft, setTaskDraft] = useState('');
    const [intentText, setIntentText] = useState('');
    const [intentEvery, setIntentEvery] = useState('');

    const refresh = useCallback(async () => {
        // null = the plane is not mounted (its door 404s); [] = mounted, empty
        setTasks(await client.tasks().catch(() => null));
        setIntents(await client.schedules().catch(() => null));
    }, [client]);

    useEffect(() => {
        void refresh();
        const tick = setInterval(() => void refresh(), 4000);
        return () => clearInterval(tick);
    }, [refresh]);

    return (
        <View style={T.styles.panel}>
            {tasks !== null && (
                <View style={{ gap: 6 }}>
                    <Text style={T.styles.panelTitle}>tasks — named work, siblings do it</Text>
                    <View style={T.styles.panelForm}>
                        <TextInput
                            style={[T.styles.authInput, { flex: 1 }]}
                            value={taskDraft}
                            onChangeText={setTaskDraft}
                            placeholder="new task input…"
                            placeholderTextColor={T.c.dim}
                            onSubmitEditing={() => {
                                const input = taskDraft.trim();
                                if (input.length === 0) return;
                                setTaskDraft('');
                                void client.task({ title: input.slice(0, 60), input }).then(refresh);
                            }}
                        />
                    </View>
                    <FlatList
                        data={[...tasks].reverse()}
                        keyExtractor={t => String(t.id)}
                        renderItem={({ item }) => (
                            <View style={T.styles.panelRow}>
                                <Text style={T.styles.panelMain} numberOfLines={1}>
                                    {String(item.title ?? item.input ?? item.id)}
                                </Text>
                                <Text style={T.styles.panelMeta}>{String(item.status ?? '')}</Text>
                                {item.status === 'running' && (
                                    <Pressable onPress={() => void client.cancelTask(String(item.id)).then(refresh)}>
                                        <Text style={T.styles.panelAct}>cancel</Text>
                                    </Pressable>
                                )}
                            </View>
                        )}
                    />
                </View>
            )}
            {intents !== null && (
                <View style={{ gap: 6 }}>
                    <Text style={T.styles.panelTitle}>standing intents — the world's clock</Text>
                    <View style={T.styles.panelForm}>
                        <TextInput
                            style={[T.styles.authInput, { flex: 2 }]}
                            value={intentText}
                            onChangeText={setIntentText}
                            placeholder="text…"
                            placeholderTextColor={T.c.dim}
                        />
                        <TextInput
                            style={[T.styles.authInput, { flex: 1 }]}
                            value={intentEvery}
                            onChangeText={setIntentEvery}
                            placeholder="every (30m, 1d)"
                            placeholderTextColor={T.c.dim}
                            onSubmitEditing={() => {
                                const text = intentText.trim();
                                const every = intentEvery.trim();
                                if (text.length === 0 || every.length === 0) return;
                                setIntentText('');
                                setIntentEvery('');
                                void client.schedule({ text, every }).then(refresh);
                            }}
                        />
                    </View>
                    <FlatList
                        data={intents as Record<string, unknown>[]}
                        keyExtractor={i => String(i.id)}
                        renderItem={({ item }) => (
                            <View style={T.styles.panelRow}>
                                <Text style={T.styles.panelMain} numberOfLines={1}>
                                    {String(item.text ?? '')}
                                </Text>
                                <Text style={T.styles.panelMeta}>
                                    {item.every !== undefined ? `every ${String(item.every)}` : String(item.at ?? '')}
                                    {item.by !== undefined && item.by !== null ? ` · agent ${String(item.by)}'s own` : ''}
                                </Text>
                                <Pressable onPress={() => void client.retire(String(item.id)).then(refresh)}>
                                    <Text style={T.styles.panelAct}>retire</Text>
                                </Pressable>
                            </View>
                        )}
                    />
                </View>
            )}
            {tasks === null && intents === null && (
                <Text style={T.styles.panelMeta}>no task plane, no scheduler — the deployment did not mount them (TASKS=, SCHEDULE=)</Text>
            )}
        </View>
    );
}
