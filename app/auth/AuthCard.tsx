// The door card: TWO ways through the same door. The machine speaks
// bearer (RATCHET_TOKENS — the operator's own act), so the card asks
// for the machine's address and a token; when a deployment mounts the
// identity service (cmd/auth.js, AUTH_URL), the account half signs in
// or up and lands the Better Auth session token in the SAME slot the
// manual paste feeds — onConnect(url, token); nothing downstream knows
// the difference. Three account faces (the reference stack's card):
// credentials, the forgot-password form, and the reset form a mailed
// link lands on (web carries ?token=… in the URL).
import React, { useCallback, useMemo, useState } from 'react';
import { ActivityIndicator, Platform, Pressable, Text, TextInput, View } from 'react-native';
import type { Theme } from '../theme';
import { useAuthClient } from './client';

export function AuthCard({
    T,
    baseUrl,
    onConnect,
}: {
    T: Theme;
    baseUrl: string;
    onConnect: (url: string, token: string) => void;
}) {
    const [url, setUrl] = useState(baseUrl);
    const [token, setToken] = useState('');
    const [email, setEmail] = useState('');
    const [password, setPassword] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [note, setNote] = useState('');
    const [unverified, setUnverified] = useState(false);
    const [view, setView] = useState<'credentials' | 'forgot' | 'reset'>(() => {
        if (Platform.OS === 'web' && typeof window !== 'undefined') {
            if (new URLSearchParams(window.location.search).get('token') !== null) return 'reset';
        }
        return 'credentials';
    });
    const [resetToken] = useState<string>(() => {
        if (Platform.OS === 'web' && typeof window !== 'undefined') {
            const mailed = new URLSearchParams(window.location.search).get('token');
            if (mailed !== null) {
                // The token leaves the address bar the moment it is held in state.
                window.history.replaceState(null, '', window.location.pathname);
                return mailed;
            }
        }
        return '';
    });

    // The client binds to the address typed HERE — and the MACHINE at
    // that address says where (and whether) identity lives: /auth-config
    // discovery, one flow for any machine; a tokens-only one answers
    // null and the account half hides (accounts=false).
    const { accounts, client: authClient } = useAuthClient(url.trim());
    // The verification and reset letters' links bounce back HERE on web
    // — never to the identity service's bare root.
    const home =
        Platform.OS === 'web' && typeof window !== 'undefined'
            ? window.location.origin + window.location.pathname
            : undefined;

    const account = useCallback(
        async (mode: 'in' | 'up') => {
            const address = email.trim();
            if (authClient === null || address.length === 0 || password.length === 0 || busy) return;
            setBusy(true);
            setError('');
            setNote('');
            try {
                let captured = '';
                const capture = {
                    onSuccess: (ctx: { response: Response }) => {
                        captured = ctx.response.headers.get('set-auth-token') ?? '';
                    },
                };
                const result =
                    mode === 'in'
                        ? await authClient.signIn.email({ email: address, password }, capture)
                        : await authClient.signUp.email(
                              {
                                  name: address.split('@')[0] ?? address,
                                  email: address,
                                  password,
                                  ...(home === undefined ? {} : { callbackURL: home }),
                              },
                              capture,
                          );
                if (result.error) {
                    setError(result.error.message ?? `sign-${mode} failed (${result.error.status})`);
                    // A 403 on sign-in is the verification wall: offer
                    // the letter again instead of a dead end.
                    setUnverified(mode === 'in' && result.error.status === 403);
                } else if (captured.length > 0) {
                    setPassword('');
                    onConnect(url.trim(), captured);
                } else if (mode === 'up') {
                    // Sign-up landed but no session: the deployment
                    // requires the letter (AUTH_REQUIRE_VERIFICATION).
                    setNote('verification letter sent — open the link, then sign in');
                } else {
                    setError('no session token in the answer');
                }
            } catch (e) {
                setError(String(e));
            } finally {
                setBusy(false);
            }
        },
        [email, password, busy, authClient, home, url, onConnect],
    );

    const requestReset = useCallback(() => {
        const address = email.trim();
        if (authClient === null || address.length === 0 || busy) return;
        setBusy(true);
        setError('');
        setNote('');
        void (async () => {
            try {
                const result = await authClient.requestPasswordReset({
                    email: address,
                    ...(home === undefined ? {} : { redirectTo: home }),
                });
                if (result.error) setError(result.error.message ?? 'reset request failed');
                else setNote('reset letter sent — open the link to choose a new password');
            } catch (e) {
                setError(String(e));
            } finally {
                setBusy(false);
            }
        })();
    }, [email, busy, authClient, home]);

    const applyReset = useCallback(() => {
        if (authClient === null || password.length === 0 || resetToken.length === 0 || busy) return;
        setBusy(true);
        setError('');
        void (async () => {
            try {
                const result = await authClient.resetPassword({ newPassword: password, token: resetToken });
                if (result.error) {
                    setError(result.error.message ?? 'reset failed — request a fresh letter');
                } else {
                    setPassword('');
                    setNote('password changed — sign in with the new one');
                    setView('credentials');
                }
            } catch (e) {
                setError(String(e));
            } finally {
                setBusy(false);
            }
        })();
    }, [password, resetToken, busy, authClient]);

    const resendVerification = useCallback(() => {
        const address = email.trim();
        if (authClient === null || address.length === 0 || busy) return;
        setBusy(true);
        void (async () => {
            try {
                const result = await authClient.sendVerificationEmail({
                    email: address,
                    ...(home === undefined ? {} : { callbackURL: home }),
                });
                if (result.error) setError(result.error.message ?? 'could not re-send');
                else {
                    setNote('verification letter re-sent');
                    setUnverified(false);
                    setError('');
                }
            } catch (e) {
                setError(String(e));
            } finally {
                setBusy(false);
            }
        })();
    }, [email, busy, authClient, home]);

    return (
        <View style={T.styles.authCard}>
            <Text style={T.styles.authTitle}>
                {view === 'reset' ? 'choose a new password' : view === 'forgot' ? 'reset your password' : '⟲ ratchet'}
            </Text>
            <TextInput
                style={T.styles.authInput}
                value={url}
                onChangeText={setUrl}
                placeholder="http://localhost:9420"
                placeholderTextColor={T.c.dim}
                autoCapitalize="none"
            />
            {view === 'credentials' && (
                <>
                    <TextInput
                        style={T.styles.authInput}
                        value={token}
                        onChangeText={setToken}
                        placeholder="bearer token"
                        placeholderTextColor={T.c.dim}
                        autoCapitalize="none"
                        secureTextEntry
                        onSubmitEditing={() => token.trim().length > 0 && onConnect(url.trim(), token.trim())}
                    />
                    <View style={T.styles.authRow}>
                        <Pressable
                            style={[T.styles.authButton, T.styles.authPrimary]}
                            onPress={() => token.trim().length > 0 && onConnect(url.trim(), token.trim())}
                        >
                            <Text style={T.styles.authPrimaryText}>connect</Text>
                        </Pressable>
                    </View>
                    <Text style={T.styles.authHint}>a token the operator set in RATCHET_TOKENS — kept on this device only</Text>
                    {accounts && <Text style={T.styles.authHint}>— or an account, when this machine keeps identity —</Text>}
                </>
            )}
            {accounts && view !== 'reset' && (
                <TextInput
                    style={T.styles.authInput}
                    value={email}
                    onChangeText={setEmail}
                    placeholder="email"
                    placeholderTextColor={T.c.dim}
                    autoCapitalize="none"
                    keyboardType="email-address"
                    autoComplete="email"
                />
            )}
            {accounts && view !== 'forgot' && (
                <TextInput
                    style={T.styles.authInput}
                    value={password}
                    onChangeText={setPassword}
                    placeholder={view === 'reset' ? 'new password (8+ characters)' : 'password (8+ characters)'}
                    placeholderTextColor={T.c.dim}
                    secureTextEntry
                    onSubmitEditing={() => (view === 'reset' ? applyReset() : void account('in'))}
                />
            )}
            {error.length > 0 && <Text style={T.styles.authError}>{error}</Text>}
            {note.length > 0 && <Text style={T.styles.authHint}>{note}</Text>}
            {accounts && view === 'credentials' && (
                <View style={T.styles.authRow}>
                    <Pressable
                        style={[T.styles.authButton, T.styles.authPrimary]}
                        onPress={() => void account('in')}
                        disabled={busy}
                    >
                        {busy ? (
                            <ActivityIndicator color={T.c.bg} size="small" />
                        ) : (
                            <Text style={T.styles.authPrimaryText}>sign in</Text>
                        )}
                    </Pressable>
                    <Pressable style={T.styles.authButton} onPress={() => void account('up')} disabled={busy}>
                        <Text style={T.styles.authButtonText}>sign up</Text>
                    </Pressable>
                </View>
            )}
            {accounts && view === 'forgot' && (
                <View style={T.styles.authRow}>
                    <Pressable
                        style={[T.styles.authButton, T.styles.authPrimary]}
                        onPress={requestReset}
                        disabled={busy}
                    >
                        {busy ? (
                            <ActivityIndicator color={T.c.bg} size="small" />
                        ) : (
                            <Text style={T.styles.authPrimaryText}>send reset letter</Text>
                        )}
                    </Pressable>
                    <Pressable style={T.styles.authButton} onPress={() => setView('credentials')} disabled={busy}>
                        <Text style={T.styles.authButtonText}>back</Text>
                    </Pressable>
                </View>
            )}
            {accounts && view === 'reset' && (
                <View style={T.styles.authRow}>
                    <Pressable style={[T.styles.authButton, T.styles.authPrimary]} onPress={applyReset} disabled={busy}>
                        {busy ? (
                            <ActivityIndicator color={T.c.bg} size="small" />
                        ) : (
                            <Text style={T.styles.authPrimaryText}>set password</Text>
                        )}
                    </Pressable>
                    <Pressable style={T.styles.authButton} onPress={() => setView('credentials')} disabled={busy}>
                        <Text style={T.styles.authButtonText}>back</Text>
                    </Pressable>
                </View>
            )}
            {accounts && unverified && view === 'credentials' && (
                <Pressable onPress={resendVerification} disabled={busy}>
                    <Text style={T.styles.authHint}>✉ re-send the verification letter</Text>
                </Pressable>
            )}
            {accounts && view === 'credentials' && (
                <Pressable
                    onPress={() => {
                        setView('forgot');
                        setError('');
                        setNote('');
                    }}
                >
                    <Text style={T.styles.authHint}>forgot your password?</Text>
                </Pressable>
            )}
        </View>
    );
}
