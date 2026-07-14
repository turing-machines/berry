// The identity-service client (the reference stack's RFC-0043 shape):
// built once per machine address, shared by the login card's account
// half and the top bar's sign-out.
//
// WHERE the identity service lives is the MACHINE's answer, not the
// app's guess: every machine serves a public GET /auth-config —
// `{ auth: "<url>" }` when accounts are mounted, `{ auth: null }` for
// a tokens-only machine. One app then signs in identically against any
// machine, wherever it resides; the old same-host:8788 guess survives
// only as the fallback for machines predating the discovery door.
import { useEffect, useMemo, useState } from 'react';
import { createAuthClient } from 'better-auth/client';

export const authUrlOf = (apiUrl: string): string => {
    try {
        const url = new URL(apiUrl);
        return `${url.protocol}//${url.hostname}:8788`;
    } catch {
        return 'http://localhost:8788';
    }
};

// Ask the machine how one signs in here: a string (the identity
// service), null (tokens-only — hide the account half), or the
// heuristic when the machine is too old to answer.
export const discoverAuth = async (apiUrl: string): Promise<string | null> => {
    try {
        const res = await fetch(`${apiUrl.replace(/\/+$/, '')}/auth-config`);
        if (res.ok) {
            const { auth } = await res.json();
            if (auth === null || typeof auth === 'string') return auth;
        }
    } catch {
        /* unreachable or pre-discovery — the guess below stands */
    }
    return authUrlOf(apiUrl);
};

export const createAppAuthClient = (apiUrl: string, authUrl?: string) => createAuthClient({ baseURL: authUrl ?? authUrlOf(apiUrl) });

export type AuthClient = ReturnType<typeof createAppAuthClient>;

// The one hook both the login card and the top bar use: resolves the
// machine's answer once per address; `client` is null while asking and
// when the machine is tokens-only (`accounts` says which).
export const useAuthClient = (apiUrl: string): { accounts: boolean; client: AuthClient | null } => {
    const [authUrl, setAuthUrl] = useState<string | null | undefined>(undefined);
    useEffect(() => {
        let stale = false;
        setAuthUrl(undefined);
        void discoverAuth(apiUrl).then(found => {
            if (!stale) setAuthUrl(found);
        });
        return () => {
            stale = true;
        };
    }, [apiUrl]);
    const client = useMemo(() => (typeof authUrl === 'string' ? createAppAuthClient(apiUrl, authUrl) : null), [apiUrl, authUrl]);
    return { accounts: authUrl !== null, client };
};
