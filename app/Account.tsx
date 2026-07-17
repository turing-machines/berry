// The account panel — plan, usage, the doors' share dials, and account
// actions. The surface is
// DISCOVERED, never assumed: the panel asks the machine's address for
// GET /account (a deployment that meters answers it; a local machine
// 404s and the panel simply never appears — the /auth-config pattern).
// The app carries no vendor knowledge: it draws whatever links the
// answer names (checkout, top-up, portal), verbatim.
import React, { useCallback, useEffect, useState } from 'react';
import { Linking, Platform, Pressable, ScrollView, Text, View } from 'react-native';
import type { Theme } from './theme';
import type { Detail } from './chat/feed';
import { MachinesSection, type MachineEntry } from './Machines';

export type PlanOffer = {
    name: string;
    usd: number;
    cap: number;
    current?: boolean;
    checkout?: string;
    select?: boolean; // the deployment switches this plan itself (POST /plan) — no checkout ride
};

// A public door and its share dial (the google-docs stance): the URL
// is the capability and never changes; the access mode only changes
// who the fleet's doorman admits.
export type Door = { port: number; url: string; access: string };

export type Account = {
    plan: string;
    cap: number;
    used: number;
    cache_hit: number | null;
    resets: string;
    disk_mb?: number;
    disk_cap_mb?: number;
    checkout?: string;
    plans?: PlanOffer[];
    topup?: string;
    portal?: string;
    doors?: Door[];
};

// One probe both App (to show/hide the button) and the panel share.
export async function fetchAccount(baseUrl: string, token: string): Promise<Account | null> {
    try {
        const answer = await fetch(`${baseUrl.replace(/\/+$/, '')}/account`, {
            headers: { authorization: `Bearer ${token}` },
        });
        if (!answer.ok) return null;
        const held = await answer.json();
        return typeof held?.plan === 'string' && typeof held?.cap === 'number' ? (held as Account) : null;
    } catch {
        return null;
    }
}

const tokensSaid = (count: number) => (count >= 1_000_000 ? `${(count / 1_000_000).toFixed(1)}M` : `${Math.round(count / 1000)}k`);

// The chat's detail dial, offered as three plain choices — a reader
// preference (remembered like the theme), never a machine setting:
// the journal holds everything regardless, the dial only decides what
// the chat draws.
const DETAILS: { level: Detail; label: string; hint: string }[] = [
    { level: 1, label: 'messages', hint: 'the conversation alone' },
    { level: 2, label: 'messages + tools', hint: 'plus the calls the machine makes' },
    { level: 3, label: 'everything', hint: 'plus letters — mail, events, the clock' },
];

// The door's share dial, said as who it admits. Below public the edge
// answers X-Robots-Tag: noindex — a shared link is not an indexed one.
const ACCESS: { mode: string; label: string; hint: string }[] = [
    { mode: 'private', label: 'private', hint: 'you alone — a visitor is sent to sign in' },
    { mode: 'link', label: 'anyone with the link', hint: 'the URL is the key; search engines stay out' },
    { mode: 'public', label: 'public', hint: 'anyone, and search engines may index' },
];

export function AccountPanel({
    baseUrl,
    token,
    T,
    onDeleted,
    detail,
    onDetail,
    machines = [],
    machine = null,
    onOpen,
    onMoved,
}: {
    baseUrl: string;
    token: string;
    T: Theme;
    onDeleted?: () => void;
    detail: Detail;
    onDetail: (level: Detail) => void;
    /** The server list (own + shared) — the machines section draws it; empty hides the section (a bare machine has no fleet). */
    machines?: readonly MachineEntry[];
    /** The machine the window is on (null = own) — the section marks it and offers `open` on the rest. */
    machine?: string | null;
    onOpen?: (address: string | null) => void;
    onMoved?: () => void;
}) {
    const [account, setAccount] = useState<Account | null>(null);
    const [arming, setArming] = useState(false); // deletion is a two-step door
    const [copied, setCopied] = useState<number | null>(null); // which door's link just landed on the clipboard

    // The export: the whole life as one tar — fetched WITH the bearer
    // (a bare link cannot carry it), landed as a browser download.
    const exportMachine = useCallback(async () => {
        try {
            const answer = await fetch(`${baseUrl.replace(/\/+$/, '')}/export`, { headers: { authorization: `Bearer ${token}` } });
            if (!answer.ok) return;
            const blob = await answer.blob();
            const url = URL.createObjectURL(blob);
            const anchor = document.createElement('a');
            anchor.href = url;
            anchor.download = answer.headers.get('content-disposition')?.match(/filename="([^"]+)"/)?.[1] ?? 'berry-machine.tar.gz';
            anchor.click();
            URL.revokeObjectURL(url);
        } catch {
            /* the panel stays; the operator retries */
        }
    }, [baseUrl, token]);

    const deleteMachine = useCallback(async () => {
        try {
            const answer = await fetch(`${baseUrl.replace(/\/+$/, '')}/account`, {
                method: 'DELETE',
                headers: { authorization: `Bearer ${token}` },
            });
            if (answer.ok) onDeleted?.();
        } catch {
            setArming(false);
        }
    }, [baseUrl, token, onDeleted]);

    const refresh = useCallback(async () => {
        setAccount(await fetchAccount(baseUrl, token));
    }, [baseUrl, token]);

    // The in-place switch — drawn only where the answer says `select`:
    // the deployment flips the plan itself (a dev fleet, a billing-less
    // stand), the panel just asks and re-reads.
    const selectPlan = useCallback(
        async (name: string) => {
            try {
                const answer = await fetch(`${baseUrl.replace(/\/+$/, '')}/plan`, {
                    method: 'POST',
                    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
                    body: JSON.stringify({ name }),
                });
                if (answer.ok) await refresh();
            } catch {
                /* the panel stays; the operator retries */
            }
        },
        [baseUrl, token, refresh],
    );

    // The share dial's flip: the fleet's doorman changes, the URL never
    // does — the panel just asks and re-reads.
    const dialDoor = useCallback(
        async (port: number, access: string) => {
            try {
                const answer = await fetch(`${baseUrl.replace(/\/+$/, '')}/doors`, {
                    method: 'POST',
                    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
                    body: JSON.stringify({ port, access }),
                });
                if (answer.ok) await refresh();
            } catch {
                /* the panel stays; the operator retries */
            }
        },
        [baseUrl, token, refresh],
    );

    useEffect(() => {
        void refresh();
        const tick = setInterval(() => void refresh(), 30_000);
        return () => clearInterval(tick);
    }, [refresh]);

    const share = account !== null && account.cap > 0 ? Math.min(1, account.used / account.cap) : 0;
    const spent = share >= 1;

    return (
        // the panel SCROLLS: its sections (plan, machines, doors, the
        // exit) long outgrew one screen, and a plain View clips the
        // tail invisibly below the fold
        <ScrollView style={{ flex: 1 }} contentContainerStyle={[T.styles.panel, { flex: 0 }]}>
            {/* The settings are the reader's own — local, instant, never
                waiting on the billing probe below */}
            <Text style={T.styles.panelTitle}>chat — what the feed draws</Text>
            <View style={{ gap: 6 }}>
                {DETAILS.map(choice => (
                    <Pressable key={choice.level} style={T.styles.panelRow} onPress={() => onDetail(choice.level)}>
                        <Text style={T.styles.panelMain}>
                            {detail === choice.level ? '● ' : '○ '}
                            {choice.label}
                        </Text>
                        <Text style={T.styles.panelMeta}>{choice.hint}</Text>
                    </Pressable>
                ))}
            </View>

            {account === null ? null : (
                <>
            <Text style={T.styles.panelTitle}>account — the plan and the month</Text>

            <View style={{ gap: 6 }}>
                <View style={T.styles.panelRow}>
                    <Text style={T.styles.panelMain}>plan</Text>
                    <Text style={T.styles.panelMeta}>{account.plan}</Text>
                </View>
                <View style={T.styles.panelRow}>
                    <Text style={T.styles.panelMain}>
                        used {tokensSaid(account.used)} of {tokensSaid(account.cap)} tokens
                    </Text>
                    <Text style={T.styles.panelMeta}>resets {account.resets}</Text>
                </View>
                {/* the quota bar: the month, drawn */}
                <View style={{ height: 8, borderRadius: 4, backgroundColor: T.c.dim + '33', overflow: 'hidden' }}>
                    <View
                        style={{
                            height: 8,
                            width: `${Math.round(share * 100)}%`,
                            backgroundColor: spent ? '#e5484d' : share > 0.8 ? '#f5a623' : '#7c3aed',
                        }}
                    />
                </View>
                {spent && (
                    <Text style={[T.styles.panelMeta, { color: '#e5484d' }]}>
                        the month's tokens are spent — the machine rests until {account.resets}
                        {account.topup !== undefined ? ', or a top-up wakes it today' : ''}
                    </Text>
                )}
                {account.cache_hit !== null && <Text style={T.styles.panelMeta}>cache hit {account.cache_hit}% of input</Text>}
                {account.disk_mb !== undefined && (
                    <Text style={T.styles.panelMeta}>
                        archive on disk {account.disk_mb} MB{account.disk_cap_mb !== undefined ? ` of ${account.disk_cap_mb} MB` : ''}
                    </Text>
                )}
            </View>

            {/* the plan list — drawn verbatim from the answer; the
                current one is named instead of linked */}
            {account.plans !== undefined && account.plans.length > 0 && (
                <View style={{ gap: 6, marginTop: 8 }}>
                    <Text style={T.styles.panelTitle}>plans</Text>
                    {account.plans.map(offer => (
                        <View key={offer.name} style={T.styles.panelRow}>
                            <Text style={T.styles.panelMain}>
                                {offer.name} — ${offer.usd}/mo · {tokensSaid(offer.cap)} tokens
                            </Text>
                            {offer.current === true ? (
                                <Text style={T.styles.panelMeta}>your plan</Text>
                            ) : offer.select === true ? (
                                <Pressable style={[T.styles.authButton, T.styles.authPrimary]} onPress={() => void selectPlan(offer.name)}>
                                    <Text style={T.styles.authPrimaryText}>switch</Text>
                                </Pressable>
                            ) : offer.checkout !== undefined ? (
                                <Pressable style={[T.styles.authButton, T.styles.authPrimary]} onPress={() => void Linking.openURL(offer.checkout!)}>
                                    <Text style={T.styles.authPrimaryText}>choose</Text>
                                </Pressable>
                            ) : null}
                        </View>
                    ))}
                </View>
            )}

            <View style={{ flexDirection: 'row', gap: 10, flexWrap: 'wrap' }}>
                {account.checkout !== undefined && (account.plans === undefined || account.plans.length === 0) && (
                    <Pressable style={[T.styles.authButton, T.styles.authPrimary]} onPress={() => void Linking.openURL(account.checkout!)}>
                        <Text style={T.styles.authPrimaryText}>upgrade</Text>
                    </Pressable>
                )}
                {account.topup !== undefined && (
                    <Pressable style={T.styles.authButton} onPress={() => void Linking.openURL(account.topup!)}>
                        <Text style={T.styles.authButtonText}>buy tokens for this month</Text>
                    </Pressable>
                )}
                {account.portal !== undefined && (
                    <Pressable style={T.styles.authButton} onPress={() => void Linking.openURL(account.portal!)}>
                        <Text style={T.styles.authButtonText}>manage subscription</Text>
                    </Pressable>
                )}
            </View>

            {/* the machines section (cloud/SHARING.md): every machine
                this account reaches — the shared ones VISIBLE with
                their roles — and the sharing block for the own one */}
            {machines.length > 0 && (
                <MachinesSection baseUrl={baseUrl} token={token} T={T} machines={machines} current={machine} onOpen={onOpen} onMoved={onMoved} />
            )}

            {/* the doors' sheet (the google-docs stance): per door, the
                link and its dial — the URL is the capability and never
                changes, the dial only changes who the doorman admits */}
            {account.doors !== undefined && account.doors.length > 0 && (
                <View style={{ gap: 8, marginTop: 8 }}>
                    <Text style={T.styles.panelTitle}>doors — who may open them</Text>
                    {account.doors.map(door => (
                        <View key={door.port} style={{ gap: 6 }}>
                            <View style={T.styles.panelRow}>
                                <Pressable style={{ flex: 1 }} onPress={() => void Linking.openURL(door.url)}>
                                    <Text style={T.styles.panelMain} numberOfLines={1}>
                                        {door.url.replace(/^https?:\/\//, '')}
                                    </Text>
                                </Pressable>
                                <Text style={T.styles.panelMeta}>port {door.port}</Text>
                                {Platform.OS === 'web' && (
                                    <Pressable
                                        style={T.styles.authButton}
                                        onPress={() => {
                                            void navigator.clipboard?.writeText(door.url);
                                            setCopied(door.port);
                                            setTimeout(() => setCopied(current => (current === door.port ? null : current)), 1500);
                                        }}
                                    >
                                        <Text style={T.styles.authButtonText}>{copied === door.port ? 'copied' : 'copy link'}</Text>
                                    </Pressable>
                                )}
                            </View>
                            {ACCESS.map(choice => (
                                <Pressable key={choice.mode} style={T.styles.panelRow} onPress={() => void dialDoor(door.port, choice.mode)}>
                                    <Text style={T.styles.panelMain}>
                                        {door.access === choice.mode ? '● ' : '○ '}
                                        {choice.label}
                                    </Text>
                                    <Text style={T.styles.panelMeta}>{choice.hint}</Text>
                                </Pressable>
                            ))}
                        </View>
                    ))}
                </View>
            )}

            {/* the life is YOURS: take it, or end it — both said plainly */}
            <View style={{ gap: 8, marginTop: 8 }}>
                <Text style={T.styles.panelTitle}>your machine, your archive</Text>
                {Platform.OS === 'web' && (
                    <Pressable style={T.styles.authButton} onPress={() => void exportMachine()}>
                        <Text style={T.styles.authButtonText}>download my machine (.tar.gz)</Text>
                    </Pressable>
                )}
                {!arming ? (
                    <Pressable onPress={() => setArming(true)}>
                        <Text style={[T.styles.panelMeta, { color: '#e5484d' }]}>delete my machine and account…</Text>
                    </Pressable>
                ) : (
                    <View style={{ flexDirection: 'row', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                        <Text style={[T.styles.panelMeta, { color: '#e5484d' }]}>
                            this erases the archive — the machine's whole life. Download it first.
                        </Text>
                        <Pressable style={T.styles.authButton} onPress={() => void deleteMachine()}>
                            <Text style={[T.styles.authButtonText, { color: '#e5484d' }]}>erase forever</Text>
                        </Pressable>
                        <Pressable style={T.styles.authButton} onPress={() => setArming(false)}>
                            <Text style={T.styles.authButtonText}>keep it</Text>
                        </Pressable>
                    </View>
                )}
            </View>
                </>
            )}
        </ScrollView>
    );
}
