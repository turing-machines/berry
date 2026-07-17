// The sharing plane's glass (cloud/SHARING.md): the server list — one
// window, many machines — and the share sheet the owner manages their
// own machine's people with. Both surfaces are DISCOVERED, never
// assumed (the /auth-config pattern): a fleet answers /machines and
// /members; a bare machine 404s them and the window simply never draws
// either. The app carries no fleet knowledge beyond the two doors.
import React, { useCallback, useEffect, useState } from 'react';
import { Platform, Pressable, Text, TextInput, View } from 'react-native';
import type { Theme } from './theme';

// One machine as the server list names it: the caller's own (role
// admin, own true) and every machine whose book seats them. The
// address is the routing capability — /m/<address> on the app's own
// origin; null on a machine not yet born.
export type MachineEntry = { address: string | null; name: string | null; role: string; own: boolean };

export async function fetchMachines(baseUrl: string, token: string): Promise<MachineEntry[] | null> {
    try {
        const answer = await fetch(`${baseUrl.replace(/\/+$/, '')}/machines`, { headers: { authorization: `Bearer ${token}` } });
        if (!answer.ok) return null;
        const held = await answer.json();
        return Array.isArray(held?.machines) ? (held.machines as MachineEntry[]) : null;
    } catch {
        return null;
    }
}

// What a machine is CALLED in the switcher: its given name, or the
// owner's own machine plainly, or the address's head — never a blank.
export const machineLabel = (entry: MachineEntry): string =>
    entry.name ?? (entry.own ? 'my machine' : entry.address !== null ? entry.address.slice(0, 8) : 'machine');

// The switcher — the server list as a dropdown: the current machine on
// the button, every reachable machine a row. Stands whenever a fleet
// answers /machines; the account panel's machines section is its
// slower twin with the roles said in full.
export function MachinesMenu({
    machines,
    current,
    onPick,
    T,
}: {
    machines: readonly MachineEntry[];
    current: string | null;
    onPick: (address: string | null) => void;
    T: Theme;
}) {
    const [open, setOpen] = useState(false);
    const held = machines.find(entry => (current === null ? entry.own : entry.address === current));
    return (
        <View>
            <Pressable style={T.styles.connect} onPress={() => setOpen(now => !now)}>
                <Text style={T.styles.connectText}>▤ {held !== undefined ? machineLabel(held) : (current ?? 'machine')}</Text>
            </Pressable>
            {open && (
                <View
                    style={{
                        position: 'absolute',
                        top: 34,
                        left: 0,
                        zIndex: 20,
                        minWidth: 220,
                        backgroundColor: T.c.bg,
                        borderWidth: 1,
                        borderColor: T.c.dim + '55',
                        borderRadius: 8,
                        padding: 6,
                        gap: 2,
                    }}
                >
                    {machines.map(entry => (
                        <Pressable
                            key={entry.own ? 'own' : (entry.address ?? '?')}
                            style={T.styles.panelRow}
                            onPress={() => {
                                setOpen(false);
                                onPick(entry.own ? null : entry.address);
                            }}
                        >
                            <Text style={T.styles.panelMain}>
                                {(current === null ? entry.own : entry.address === current) ? '● ' : '○ '}
                                {machineLabel(entry)}
                            </Text>
                            <Text style={T.styles.panelMeta}>{entry.own ? 'yours' : entry.role}</Text>
                        </Pressable>
                    ))}
                </View>
            )}
        </View>
    );
}

// The share sheet — GET /members' answer: the machine's label, its
// address and invite link, who holds a seat, who is invited, and the
// seats wall (cap null = unmetered).
export type Sheet = {
    name: string | null;
    address: string | null;
    link?: string;
    members: { principal: string; role: string; email?: string; since?: string }[];
    invites: { email: string; role: string; since?: string }[];
    seats: { held: number; cap: number | null };
};

export async function fetchSheet(baseUrl: string, token: string): Promise<Sheet | null> {
    try {
        const answer = await fetch(`${baseUrl.replace(/\/+$/, '')}/members`, { headers: { authorization: `Bearer ${token}` } });
        if (!answer.ok) return null;
        const held = await answer.json();
        return Array.isArray(held?.members) && Array.isArray(held?.invites) ? (held as Sheet) : null;
    } catch {
        return null;
    }
}

// The grantable seats, said as what they may do (the roles the machine
// itself enforces — actors/server.ts; the owner needs no row here).
const ROLES: { role: string; hint: string }[] = [
    { role: 'member', hint: 'speaks and works in the room' },
    { role: 'viewer', hint: 'watches — read-only' },
];

// The machines section of the account panel: every machine the
// account reaches — its OWN (admin) and every one shared WITH it, each
// with its role and an open hand — and, per own machine, the sharing
// block: the NAME (optional, set here and never at signup — a machine
// is born under its opaque address and work starts at once; the label
// comes when the owner wants one) and the PEOPLE. A grant names an
// email and a seat; the LINK is the invite's carrier (v1 sends no
// mail — copy it, send it yourself); a revocation is immediate at
// both walls. One account holds ONE machine today; the section is a
// LIST so more own machines later change nothing here but the count.
export function MachinesSection({
    baseUrl,
    token,
    T,
    machines,
    current,
    onOpen,
    onMoved,
}: {
    baseUrl: string;
    token: string;
    T: Theme;
    machines: readonly MachineEntry[];
    current: string | null;
    onOpen?: (address: string | null) => void;
    onMoved?: () => void;
}) {
    // null = still asking; 'absent' = no sharing plane on this deployment
    const [sheet, setSheet] = useState<Sheet | 'absent' | null>(null);
    const [email, setEmail] = useState('');
    const [role, setRole] = useState('member');
    const [name, setName] = useState<string | null>(null); // null until the sheet seeds it
    const [fault, setFault] = useState<string | null>(null);
    const [copied, setCopied] = useState(false);

    const refresh = useCallback(async () => {
        const held = await fetchSheet(baseUrl, token);
        setSheet(held ?? 'absent');
        if (held !== null) setName(current => current ?? (held.name ?? ''));
    }, [baseUrl, token]);
    useEffect(() => {
        void refresh();
    }, [refresh]);

    // The rename — POST /machines names the caller's own machine; the
    // switcher's label follows through onMoved.
    const rename = useCallback(async () => {
        const said = (name ?? '').trim();
        if (said === '') return;
        setFault(null);
        try {
            const answer = await fetch(`${baseUrl.replace(/\/+$/, '')}/machines`, {
                method: 'POST',
                headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
                body: JSON.stringify({ name: said }),
            });
            const held = await answer.json();
            if (!answer.ok) return void setFault(String(held?.error ?? `the fleet answered ${answer.status}`));
            setSheet(held as Sheet);
            onMoved?.();
        } catch {
            setFault('the fleet did not answer — retry');
        }
    }, [baseUrl, token, name, onMoved]);

    const ask = useCallback(
        async (method: string, body: Record<string, unknown>) => {
            setFault(null);
            try {
                const answer = await fetch(`${baseUrl.replace(/\/+$/, '')}/members`, {
                    method,
                    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
                    body: JSON.stringify(body),
                });
                const held = await answer.json();
                if (!answer.ok) {
                    setFault(String(held?.error ?? `the fleet answered ${answer.status}`));
                    return;
                }
                setSheet(held as Sheet);
            } catch {
                setFault('the fleet did not answer — retry');
            }
        },
        [baseUrl, token],
    );

    // the invite link: the fleet's when it names its window, else the
    // window's OWN origin over the address (a dev fleet names none; on
    // web this window's origin IS the canonical one — App redirects
    // strays to it before rendering)
    const link =
        sheet === null || sheet === 'absent'
            ? undefined
            : (sheet.link ??
              (Platform.OS === 'web' && typeof window !== 'undefined' && sheet.address !== null
                  ? `${window.location.origin}/m/${sheet.address}`
                  : undefined));

    return (
        <View style={{ gap: 8, marginTop: 8 }}>
            {/* every machine this account reaches — the shared ones are
                VISIBLE here, not only in the switcher; open moves the
                whole window onto the picked machine */}
            <Text style={T.styles.panelTitle}>machines — yours and shared with you</Text>
            {machines.map(entry => (
                <View key={entry.own ? 'own' : (entry.address ?? '?')} style={T.styles.panelRow}>
                    <Text style={T.styles.panelMain} numberOfLines={1}>
                        {(current === null ? entry.own : entry.address === current) ? '● ' : '○ '}
                        {machineLabel(entry)}
                        {entry.address !== null ? `  (${entry.address})` : ''}
                    </Text>
                    <Text style={T.styles.panelMeta}>{entry.own ? 'yours' : `shared with you · ${entry.role}`}</Text>
                    {onOpen !== undefined && !(current === null ? entry.own : entry.address === current) && (
                        <Pressable style={T.styles.authButton} onPress={() => onOpen(entry.own ? null : entry.address)}>
                            <Text style={T.styles.authButtonText}>open</Text>
                        </Pressable>
                    )}
                </View>
            ))}

            {sheet === null || sheet === 'absent' ? null : (
                <>
            {/* the sharing block, per OWN machine (one today): the name
                is a LABEL, never a step — the machine is born under its
                address and already works; naming it is the owner's
                later choice, set right here */}
            <Text style={T.styles.panelTitle}>share your machine</Text>
            <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                <TextInput
                    style={[T.styles.authInput, { flex: 1, minWidth: 180 }]}
                    value={name ?? ''}
                    onChangeText={setName}
                    placeholder={sheet.address !== null ? `unnamed (${sheet.address})` : 'name this machine (optional)'}
                    placeholderTextColor={T.c.dim}
                    autoCapitalize="none"
                />
                <Pressable style={T.styles.authButton} onPress={() => void rename()}>
                    <Text style={T.styles.authButtonText}>{sheet.name === null ? 'name it' : 'rename'}</Text>
                </Pressable>
            </View>
            {sheet.address !== null && <Text style={T.styles.panelMeta}>address {sheet.address} — stable; the name is just a label over it</Text>}

            <Text style={T.styles.panelTitle}>people — who holds a seat</Text>
            {link !== undefined && (
                <View style={T.styles.panelRow}>
                    <Text style={T.styles.panelMain} numberOfLines={1}>
                        {link.replace(/^https?:\/\//, '')}
                    </Text>
                    {Platform.OS === 'web' && (
                        <Pressable
                            style={T.styles.authButton}
                            onPress={() => {
                                void navigator.clipboard?.writeText(link);
                                setCopied(true);
                                setTimeout(() => setCopied(false), 1500);
                            }}
                        >
                            <Text style={T.styles.authButtonText}>{copied ? 'copied' : 'copy invite link'}</Text>
                        </Pressable>
                    )}
                </View>
            )}
            {sheet.members.map(seat => (
                <View key={seat.principal} style={T.styles.panelRow}>
                    <Text style={T.styles.panelMain} numberOfLines={1}>
                        {seat.email ?? seat.principal}
                    </Text>
                    <Text style={T.styles.panelMeta}>{seat.role}</Text>
                    <Pressable style={T.styles.authButton} onPress={() => void ask('DELETE', { principal: seat.principal })}>
                        <Text style={T.styles.authButtonText}>revoke</Text>
                    </Pressable>
                </View>
            ))}
            {sheet.invites.map(pending => (
                <View key={pending.email} style={T.styles.panelRow}>
                    <Text style={T.styles.panelMain} numberOfLines={1}>
                        {pending.email}
                    </Text>
                    <Text style={T.styles.panelMeta}>invited · {pending.role}</Text>
                    <Pressable style={T.styles.authButton} onPress={() => void ask('DELETE', { email: pending.email })}>
                        <Text style={T.styles.authButtonText}>revoke</Text>
                    </Pressable>
                </View>
            ))}
            <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                <TextInput
                    style={[T.styles.authInput, { flex: 1, minWidth: 180 }]}
                    value={email}
                    onChangeText={setEmail}
                    placeholder="teammate@example.com"
                    placeholderTextColor={T.c.dim}
                    autoCapitalize="none"
                    keyboardType="email-address"
                />
                {ROLES.map(choice => (
                    <Pressable key={choice.role} style={T.styles.authButton} onPress={() => setRole(choice.role)}>
                        <Text style={T.styles.authButtonText}>
                            {role === choice.role ? '● ' : '○ '}
                            {choice.role}
                        </Text>
                    </Pressable>
                ))}
                <Pressable
                    style={T.styles.authButton}
                    onPress={() => {
                        if (email.trim() !== '') {
                            void ask('POST', { email: email.trim(), role }).then(() => setEmail(''));
                        }
                    }}
                >
                    <Text style={T.styles.authButtonText}>invite</Text>
                </Pressable>
            </View>
            <Text style={T.styles.panelMeta}>{ROLES.find(choice => choice.role === role)?.hint}</Text>
            {sheet.seats.cap !== null && (
                <Text style={T.styles.panelMeta}>
                    {sheet.seats.held} of {sheet.seats.cap} seats
                </Text>
            )}
            {fault !== null && <Text style={[T.styles.panelMeta, { color: '#e5484d' }]}>{fault}</Text>}
            <Text style={T.styles.panelMeta}>
                a seat is a chair at this machine: members share the one room — the conversation, the files, the running work
            </Text>
                </>
            )}
        </View>
    );
}
