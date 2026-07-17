// The composer: the draft is ITS state — nothing else needs a re-render
// per keystroke. Pending-attachment chips ride above the input row; the
// send/attach verbs belong to the chat hook. No busy lock: a line is
// mail, the machine answers on its own clock.
import React, { useRef, useState } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, Text, TextInput, View } from 'react-native';
import type { Theme } from '../theme';
import type { Chat } from './useChat';

export function Composer({ chat, T }: { chat: Chat; T: Theme }) {
    const [draft, setDraft] = useState('');
    const input = useRef<TextInput>(null);
    const submit = (): void => {
        const text = draft.trim();
        if (text.length === 0 && chat.pending.length === 0) return;
        setDraft('');
        void chat.send(text);
        // the composer keeps the floor: the next line starts without a
        // click, whether the send came from Enter or the button
        input.current?.focus();
    };
    return (
        <>
            {(chat.pending.length > 0 || chat.uploading !== null) && (
                <View style={[T.styles.pendingRow, T.styles.measure]}>
                    {chat.pending.map(p => (
                        <Text key={p.ref} style={T.styles.chip}>
                            📎 {p.name} · {p.media_type}
                        </Text>
                    ))}
                    {chat.uploading !== null && <Text style={T.styles.chip}>⬆ {chat.uploading}…</Text>}
                </View>
            )}
            <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
                {/* the bar spans the window (the chat's floor line); the row
                    inside sits in the measure, like the feed above it */}
                <View style={T.styles.composerBar}>
                    <View style={[T.styles.composer, T.styles.measure]}>
                        <Pressable style={T.styles.iconButton} onPress={chat.attach} disabled={chat.client === null}>
                            <Text style={T.styles.iconText}>＋</Text>
                        </Pressable>
                        <TextInput
                            ref={input}
                            style={[T.styles.input, { maxHeight: 132 }]}
                            value={draft}
                            onChangeText={setDraft}
                            placeholder={chat.online !== 'on' ? 'connect first' : 'speak to the machine…'}
                            placeholderTextColor={T.c.dim}
                            editable={chat.online === 'on'}
                            // Multi-line drafts: the box grows with the text (capped
                            // above). The chat canon splits Enter by platform — on
                            // web Enter SENDS and Shift+Enter breaks the line; on
                            // native Enter breaks the line and the button sends.
                            multiline
                            onKeyPress={e => {
                                if (Platform.OS !== 'web') return;
                                const key = e.nativeEvent as unknown as { key?: string; shiftKey?: boolean };
                                if (key.key === 'Enter' && key.shiftKey !== true) {
                                    e.preventDefault();
                                    submit();
                                }
                            }}
                        />
                        <Pressable style={[T.styles.iconButton, T.styles.send]} onPress={submit} disabled={chat.online !== 'on'}>
                            <Text style={T.styles.sendText}>↑</Text>
                        </Pressable>
                    </View>
                </View>
            </KeyboardAvoidingView>
        </>
    );
}
