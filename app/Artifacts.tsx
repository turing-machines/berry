// The artifact viewer — glass over the machine's namespace, whole.
// "Artifact" is the GLASS's noun: the named whole a window shows —
// name + version line + body (a note the agent kept, a bound skill, a
// film); the machine itself speaks only bindings and bodies, and no
// artifact CATEGORY ever enters it (§11) — what an artifact LOOKS
// like is decided here, by its own type, and nowhere earlier.
// Left: every live name at its current version. Right: one artifact
// at a pin, with the version line walkable ‹ › — v1..current answer
// forever (the ratchet), so the past of every name is browsable the
// way the trajectory is.
//
// Rendering is one switch over the artifact's shape:
//   text body        RAW, monospace, byte-faithful — the record is the
//                    bytes, and the glass shows them exactly (indents,
//                    frontmatter fences and all); prettier readings are
//                    a designer's pass, deliberately not attempted here
//   image/*          the bytes inline (through the blob door — Bearer
//                    rides, an <img src> could not carry it)
//   video/*, audio/* the platform player on web; a typed chip on
//                    native (said, not hidden — the door still serves
//                    the bytes)
//   application/pdf  an inline frame on web; a typed chip on native
//   anything else    a typed chip — the honest default for bytes the
//                    glass cannot draw
import React, { useCallback, useEffect, useState } from 'react';
import { FlatList, Image, Platform, Pressable, ScrollView, Text, View } from 'react-native';
import type { Theme } from './theme';
import { blobUri } from './lib/media';

type Client = {
    artifacts(): Promise<readonly ArtifactEntry[]>;
    artifact(name: string, version?: number): Promise<ArtifactAtPin | null>;
    blob(ref: string): Promise<globalThis.Blob | null>;
};

type ArtifactEntry = {
    readonly name: string;
    readonly version: number;
    readonly ref?: string;
    readonly media_type?: string;
};

type ArtifactAtPin = {
    readonly name: string;
    readonly version: number;
    readonly body?: string | null;
    readonly ref?: string;
    readonly media_type?: string;
};

// The list's one-word kind — media by its own type, text otherwise.
const kindOf = (entry: ArtifactEntry): string => entry.media_type ?? 'text';

// The bytes, fetched through the blob door and turned into a URI the
// platform can draw — via the page-lifetime cache (lib/media): one uri
// per content address, shared with the chat feed, never revoked (a
// revoked-while-rendered URL was the ERR_FILE_NOT_FOUND flood; a ref's
// bytes cannot change, so the URL outliving this panel is pure win).
function useBlobUri(client: Client, ref: string | undefined, media_type: string | undefined): { uri: string | null; gone: boolean } {
    const [uri, setUri] = useState<string | null>(null);
    const [gone, setGone] = useState(false);
    useEffect(() => {
        setUri(null);
        setGone(false);
        if (ref === undefined) return;
        if (Platform.OS !== 'web' && !(media_type ?? '').startsWith('image/')) return; // native draws images only
        let alive = true;
        blobUri(client, ref).then(
            got => {
                if (!alive) return;
                if (got === null) setGone(true);
                else setUri(got);
            },
            () => {
                if (alive) setGone(true); // transient fault — uncached, the next mount retries
            },
        );
        return () => {
            alive = false;
        };
    }, [client, ref, media_type]);
    return { uri, gone };
}

// One artifact's body, drawn by its own shape — the switch the whole
// viewer exists for. DOM players ride only on web (react-native-web
// renders them natively); elsewhere the chip states what the bytes
// are and that the door still serves them.
function ArtifactBody({ client, artifact, T }: { client: Client; artifact: ArtifactAtPin; T: Theme }) {
    const media = artifact.media_type ?? '';
    // body first: an acquired text carries BOTH a body and its content
    // address — it is a text to the glass (the ref stays citable data,
    // not a reason to draw a chip); the blob fetch is skipped for it.
    const { uri, gone } = useBlobUri(client, artifact.body != null ? undefined : artifact.ref, artifact.media_type);
    if (artifact.body != null) {
        return <Text style={T.styles.artifactCode}>{artifact.body}</Text>;
    }
    if (artifact.ref === undefined) {
        return <Text style={T.styles.panelMeta}>∅ dangling — the trajectory no longer carries this version's body</Text>;
    }
    if (gone) return <Text style={T.styles.panelMeta}>∅ {artifact.ref.slice(0, 18)}… — the blob plane does not hold it</Text>;
    if (uri !== null && media.startsWith('image/')) {
        return <Image source={{ uri }} style={T.styles.artifactMedia} resizeMode="contain" />;
    }
    if (uri !== null && Platform.OS === 'web') {
        const frame = { width: '100%', height: 360, borderRadius: 8, border: 'none' };
        if (media.startsWith('video/')) return React.createElement('video', { src: uri, controls: true, style: frame });
        if (media.startsWith('audio/')) return React.createElement('audio', { src: uri, controls: true, style: { width: '100%' } });
        if (media === 'application/pdf') return React.createElement('iframe', { src: uri, style: frame });
    }
    return (
        <Text style={T.styles.mediaChip}>
            📎 {media} · {artifact.ref.slice(0, 18)}…{Platform.OS !== 'web' ? ' — the web window draws this kind inline' : ''}
        </Text>
    );
}

export function ArtifactsPanel({ client, T }: { client: Client; T: Theme }) {
    const [entries, setEntries] = useState<readonly ArtifactEntry[] | null>(null);
    const [name, setName] = useState<string | null>(null);
    const [pin, setPin] = useState<number | null>(null); // null = latest
    const [artifact, setArtifact] = useState<ArtifactAtPin | null>(null);

    const refresh = useCallback(async () => {
        setEntries(await client.artifacts().catch(() => null));
    }, [client]);

    useEffect(() => {
        void refresh();
        const tick = setInterval(() => void refresh(), 5000);
        return () => clearInterval(tick);
    }, [refresh]);

    // The pinned read — latest when the pin is null; a vanished name
    // (retired mid-view) degrades to the empty pane, honestly.
    useEffect(() => {
        if (name === null) {
            setArtifact(null);
            return;
        }
        let alive = true;
        void client
            .artifact(name, pin ?? undefined)
            .then(found => {
                if (alive) setArtifact(found);
            })
            .catch(() => {
                if (alive) setArtifact(null);
            });
        return () => {
            alive = false;
        };
    }, [client, name, pin]);

    const current = entries?.find(entry => entry.name === name)?.version ?? artifact?.version ?? 1;
    const shown = pin ?? current;

    return (
        <View style={T.styles.panel}>
            <Text style={T.styles.panelTitle}>registry — names over the log, every version answers</Text>
            <View style={T.styles.artifactsSplit}>
                <FlatList
                    style={T.styles.artifactList}
                    data={entries ?? []}
                    keyExtractor={entry => entry.name}
                    ListEmptyComponent={<Text style={T.styles.panelMeta}>nothing recorded yet — the registry grows as the machine works</Text>}
                    renderItem={({ item }) => (
                        <Pressable
                            style={[T.styles.panelRow, item.name === name && T.styles.railItemActive]}
                            onPress={() => {
                                setName(item.name);
                                setPin(null); // a new name opens at its latest
                            }}
                        >
                            <Text style={T.styles.panelMain} numberOfLines={1}>
                                {item.name}
                            </Text>
                            <Text style={T.styles.panelMeta}>
                                v{item.version} · {kindOf(item)}
                            </Text>
                        </Pressable>
                    )}
                />
                <View style={T.styles.artifactViewer}>
                    {artifact === null ? (
                        <Text style={T.styles.panelMeta}>{name === null ? 'select an artifact' : 'no artifact answers that name and pin'}</Text>
                    ) : (
                        <>
                            <View style={T.styles.artifactHead}>
                                <Text style={T.styles.panelMain} numberOfLines={1}>
                                    {artifact.name}
                                </Text>
                                <Pressable disabled={shown <= 1} onPress={() => setPin(shown - 1)}>
                                    <Text style={[T.styles.panelAct, shown <= 1 && { color: T.c.dim }]}>‹</Text>
                                </Pressable>
                                <Text style={T.styles.panelMeta}>
                                    v{artifact.version} of {current}
                                </Text>
                                <Pressable disabled={shown >= current} onPress={() => setPin(shown + 1 >= current ? null : shown + 1)}>
                                    <Text style={[T.styles.panelAct, shown >= current && { color: T.c.dim }]}>›</Text>
                                </Pressable>
                            </View>
                            {/* the head stays put; a large body scrolls under it */}
                            <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: 12 }}>
                                <ArtifactBody client={client} artifact={artifact} T={T} />
                            </ScrollView>
                        </>
                    )}
                </View>
            </View>
        </View>
    );
}
