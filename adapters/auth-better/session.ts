// Better Auth session check — the door's second link: the
// identity service is asked over its own wire, /api/auth/get-session,
// and answers a principal or nothing. The fetch is INJECTED — tests
// stay offline through the seam — and fail-closed holds either way:
// a REFUSED session (answered, no user) is undefined; an UNREACHABLE
// service (thrown, hung, 5xx) THROWS, so the door can say 503 instead
// of blaming the token. The two causes must never share a 401:
// a 401 is a human problem, so the window rightly never knocks at
// one — a misnamed cause leaves a booting service looking like a
// bad token, with no retry ever.
export function betterAuthSessions({ url, fetch: fetchImpl, principalOf, deadline = 3000 }: { url?: any; fetch?: any; principalOf?: any; deadline?: number }) {
    // Session → principal is the deployment's policy as a function;
    // the default names the account holder by id: `user:<user.id>`.
    const principal =
        principalOf ??
        ((answer: any) => {
            const id = answer.user?.id;
            return typeof id === 'string' && id.length > 0 ? `user:${id}` : undefined;
        });
    const endpoint = `${url.replace(/\/+$/, '')}/api/auth/get-session`;
    const down = (reason: any) => {
        const error = new Error(`auth link unreachable: ${reason}`);
        (error as any).code = 'AUTH_LINK_DOWN';
        return error;
    };
    return async (headers: any) => {
        const header = headers.authorization ?? '';
        if (!header.startsWith('Bearer ')) return undefined;
        let response;
        try {
            // A HUNG identity service admits nobody, same as a down one:
            // fail-closed covers the thrown path, and the deadline covers
            // the hung one — a fetch with no deadline holds the machine's
            // own door open before its headers, an eternal spinner.
            const controller = new AbortController();
            const fuse = setTimeout(() => controller.abort(), deadline);
            try {
                response = await fetchImpl(endpoint, { headers: { authorization: header }, signal: controller.signal });
            } finally {
                clearTimeout(fuse);
            }
        } catch (e: any) {
            throw down(String(e?.message ?? e)); // down or hung — the transport itself failed
        }
        if (response.status >= 500) throw down(`the service answered ${response.status}`);
        if (!response.ok) return undefined; // answered and refused — the session's own problem
        try {
            const body = await response.json();
            if (body === null || typeof body !== 'object') return undefined;
            if (body.user === null || typeof body.user !== 'object') return undefined;
            return principal(body);
        } catch {
            return undefined; // answered gibberish — refuse the session, not the wire
        }
    };
}
