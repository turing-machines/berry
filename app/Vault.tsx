// The vault manager — the wall's control panel, not a machine door:
// named secrets are provisioned here (or caught by the wire's intake
// when pasted into chat) and resolve at the exec boundary as $NAME;
// values are WRITE-ONLY — the door never answers one back, so the
// panel never holds one past the submit. The quarantine section lists
// credentials that arrived bare (a paste with no NAME=): naming one
// seals it, discarding forgets it unsealed.
import React, { useCallback, useEffect, useState } from 'react';
import { FlatList, Pressable, Text, TextInput, View } from 'react-native';
import type { Theme } from './theme';

type Client = {
    vault(): Promise<{ names: readonly string[]; quarantine: readonly { id: string; hint: string }[] }>;
    seal(name: string, value: string): Promise<unknown>;
    forget(name: string): Promise<boolean>;
    adopt(id: string, name: string): Promise<unknown>;
    discard(id: string): Promise<boolean>;
};

export function VaultPanel({ client, T }: { client: Client; T: Theme }) {
    // null = the vault plane is not mounted (its door 404s); the panel says so
    const [held, setHeld] = useState<{ names: readonly string[]; quarantine: readonly { id: string; hint: string }[] } | null>(null);
    const [nameDraft, setNameDraft] = useState('');
    const [valueDraft, setValueDraft] = useState('');
    const [adoptDrafts, setAdoptDrafts] = useState<Record<string, string>>({});
    const [notice, setNotice] = useState<string | null>(null);

    const refresh = useCallback(async () => {
        setHeld(await client.vault().catch(() => null));
    }, [client]);

    useEffect(() => {
        void refresh();
        const tick = setInterval(() => void refresh(), 5000);
        return () => clearInterval(tick);
    }, [refresh]);

    const seal = useCallback(() => {
        const name = nameDraft.trim().toUpperCase();
        const value = valueDraft;
        if (name.length === 0 || value.length === 0) return;
        setValueDraft(''); // the value leaves the panel the moment it is sent
        void client
            .seal(name, value)
            .then(() => {
                setNameDraft('');
                setNotice(`sealed ${name} — tools read $${name} from the next exec`);
                return refresh();
            })
            .catch(e => setNotice(String(e).slice(0, 140)));
    }, [client, nameDraft, valueDraft, refresh]);

    return (
        <View style={T.styles.panel}>
            <Text style={T.styles.panelTitle}>vault — your named secrets; values never come back, tools read $NAME</Text>
            {held === null ? (
                <Text style={T.styles.panelMeta}>no vault mounted — the deployment did not set a keyring passphrase (KEYRING_KEY=)</Text>
            ) : (
                <>
                    <View style={T.styles.panelForm}>
                        {/* a text field beside a secure field reads as a LOGIN
                            form to the browser's password manager, which then
                            fills the user's site credentials into the vault —
                            autoComplete below opts both fields out of it */}
                        <TextInput
                            style={[T.styles.authInput, { flex: 1 }]}
                            value={nameDraft}
                            onChangeText={setNameDraft}
                            placeholder="NAME (UPPER_SNAKE)…"
                            placeholderTextColor={T.c.dim}
                            autoCapitalize="characters"
                            autoCorrect={false}
                            autoComplete="off"
                        />
                        <TextInput
                            style={[T.styles.authInput, { flex: 2 }]}
                            value={valueDraft}
                            onChangeText={setValueDraft}
                            placeholder="value (write-only)…"
                            placeholderTextColor={T.c.dim}
                            secureTextEntry
                            autoCapitalize="none"
                            autoCorrect={false}
                            autoComplete="new-password"
                            onSubmitEditing={seal}
                        />
                        <Pressable onPress={seal}>
                            <Text style={T.styles.panelAct}>seal</Text>
                        </Pressable>
                    </View>
                    {notice !== null && <Text style={T.styles.panelMeta}>{notice}</Text>}
                    <FlatList
                        data={[...held.names]}
                        keyExtractor={name => name}
                        ListEmptyComponent={<Text style={T.styles.panelMeta}>nothing sealed yet — add a key above, or just paste one into chat</Text>}
                        renderItem={({ item }) => (
                            <View style={T.styles.panelRow}>
                                <Text style={T.styles.panelMain} numberOfLines={1}>
                                    🔑 {item}
                                </Text>
                                <Text style={T.styles.panelMeta}>${item}</Text>
                                <Pressable onPress={() => void client.forget(item).then(refresh)}>
                                    <Text style={T.styles.panelAct}>forget</Text>
                                </Pressable>
                            </View>
                        )}
                    />
                    {held.quarantine.length > 0 && (
                        <View style={{ gap: 6 }}>
                            <Text style={T.styles.panelTitle}>quarantine — pasted credentials waiting for a name</Text>
                            <FlatList
                                data={[...held.quarantine]}
                                keyExtractor={q => q.id}
                                renderItem={({ item }) => (
                                    <View style={T.styles.panelRow}>
                                        <Text style={T.styles.panelMain} numberOfLines={1}>
                                            {item.id} ({item.hint})
                                        </Text>
                                        <TextInput
                                            style={[T.styles.authInput, { flex: 1 }]}
                                            value={adoptDrafts[item.id] ?? ''}
                                            onChangeText={draft => setAdoptDrafts(prev => ({ ...prev, [item.id]: draft }))}
                                            placeholder="NAME…"
                                            placeholderTextColor={T.c.dim}
                                            autoCapitalize="characters"
                                            autoCorrect={false}
                                            autoComplete="off"
                                        />
                                        <Pressable
                                            onPress={() => {
                                                const name = (adoptDrafts[item.id] ?? '').trim().toUpperCase();
                                                if (name.length === 0) return;
                                                void client
                                                    .adopt(item.id, name)
                                                    .then(() => {
                                                        setNotice(`sealed ${name} — tools read $${name} from the next exec`);
                                                        return refresh();
                                                    })
                                                    .catch(e => setNotice(String(e).slice(0, 140)));
                                            }}
                                        >
                                            <Text style={T.styles.panelAct}>seal</Text>
                                        </Pressable>
                                        <Pressable onPress={() => void client.discard(item.id).then(refresh)}>
                                            <Text style={T.styles.panelAct}>discard</Text>
                                        </Pressable>
                                    </View>
                                )}
                            />
                        </View>
                    )}
                </>
            )}
        </View>
    );
}
