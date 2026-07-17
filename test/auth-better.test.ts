import test from 'node:test';
import assert from 'node:assert/strict';

process.env.MODEL = 'stub';
process.env.EMBED_URL = 'stub';

// Offline through the injected fetch:
// the session request is asserted, every non-affirmative
// answer fails closed, and the served door treats the second link as
// exactly that — second, and a member.
const { betterAuthSessions, withAuthCache } = await import('../adapters/auth-better/index.ts');

function sessions(payload: any, status = 200) {
    const requests: any[] = [];
    const fetchImpl = async (url: any, init: any) => {
        requests.push({ url: String(url), headers: { ...(init?.headers ?? {}) } });
        return new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } });
    };
    return { authenticate: betterAuthSessions({ url: 'http://auth.local:8788/', fetch: fetchImpl }), requests };
}

test('better-auth sessions: a live session admits user:<id>; the bearer is forwarded to get-session', async () => {
    const { authenticate, requests } = sessions({
        session: { id: 's-1', expiresAt: '2026-07-09T00:00:00.000Z' },
        user: { id: 'u_42', email: 'a@b.c' },
    });
    assert.equal(await authenticate({ authorization: 'Bearer tok-abc' }), 'user:u_42');
    assert.equal(requests[0].url, 'http://auth.local:8788/api/auth/get-session');
    assert.equal(requests[0].headers.authorization, 'Bearer tok-abc');
});

test('better-auth sessions: null, 4xx, malformed, userless — a REFUSED session fails closed as undefined', async () => {
    assert.equal(await sessions(null).authenticate({ authorization: 'Bearer t' }), undefined);
    assert.equal(await sessions({ user: { id: 'u_42' } }, 401).authenticate({ authorization: 'Bearer t' }), undefined);
    assert.equal(await sessions('not an object').authenticate({ authorization: 'Bearer t' }), undefined);
    assert.equal(await sessions({ session: { id: 's-1' } }).authenticate({ authorization: 'Bearer t' }), undefined);
    assert.equal(await sessions({ user: { id: '' } }).authenticate({ authorization: 'Bearer t' }), undefined);
});

test('better-auth sessions: down, hung, 5xx — an UNREACHABLE service fails closed by THROWING (503 at the door, never 401)', async () => {
    // thrown transport — down or refused connection
    const thrown = betterAuthSessions({
        url: 'http://auth.local:8788',
        fetch: async () => {
            throw new Error('connection refused');
        },
    });
    await assert.rejects(() => thrown({ authorization: 'Bearer t' }), { code: 'AUTH_LINK_DOWN' }, 'a down auth admits nobody — and says why');
    // the service itself failing is the link's problem, not the token's
    await assert.rejects(
        () => sessions({ user: { id: 'u_42' } }, 503).authenticate({ authorization: 'Bearer t' }),
        { code: 'AUTH_LINK_DOWN' },
    );
    // the fetch honors its abort signal but never answers on its own —
    // the exact shape of a half-open socket after a restart
    const hung = betterAuthSessions({
        url: 'http://auth.local:8788',
        deadline: 50,
        fetch: (_url: any, init: any) =>
            new Promise((_resolvePromise, rejectPromise) => {
                init?.signal?.addEventListener('abort', () => rejectPromise(new Error('aborted')));
            }),
    });
    const t0 = Date.now();
    await assert.rejects(() => hung({ authorization: 'Bearer t' }), { code: 'AUTH_LINK_DOWN' }, 'a hung auth admits nobody');
    assert.ok(Date.now() - t0 < 2000, 'the deadline answered, not the hang');
});

test('better-auth sessions: no bearer — no call, no principal', async () => {
    const { authenticate, requests } = sessions({ user: { id: 'u_42' } });
    assert.equal(await authenticate({}), undefined);
    assert.equal(await authenticate({ authorization: 'Basic abc' }), undefined);
    assert.equal(requests.length, 0, 'the wire is not touched without a bearer');
});

test('better-auth sessions: principalOf is the deployment\'s policy', async () => {
    const authenticate = betterAuthSessions({
        url: 'http://auth.local:8788',
        fetch: async () =>
            new Response(JSON.stringify({ user: { id: 'u_42', email: 'a@b.c' } }), {
                status: 200,
                headers: { 'content-type': 'application/json' },
            }),
        principalOf: (answer: any) => (typeof answer.user?.email === 'string' ? `user:${answer.user.email}` : undefined),
    });
    assert.equal(await authenticate({ authorization: 'Bearer t' }), 'user:a@b.c');
});

test('the seam cache: positive answers ride the ttl; refusals are asked every time', async () => {
    let clock = 0;
    let asked = 0;
    let answer: any = 'user:u_1';
    const cached = withAuthCache(
        async () => {
            asked++;
            return answer;
        },
        { ttlMs: 1000, now: () => clock },
    );
    assert.equal(await cached({ authorization: 'Bearer t' }), 'user:u_1');
    assert.equal(await cached({ authorization: 'Bearer t' }), 'user:u_1');
    assert.equal(asked, 1, 'the second ask is a hit');
    clock = 1001; // past the ttl — the seam is asked again
    assert.equal(await cached({ authorization: 'Bearer t' }), 'user:u_1');
    assert.equal(asked, 2);
    answer = undefined; // a refusal is NEVER remembered
    clock = 3000;
    assert.equal(await cached({ authorization: 'Bearer t' }), undefined);
    assert.equal(await cached({ authorization: 'Bearer t' }), undefined);
    assert.equal(asked, 4, 'fail-closed stays fail-closed — every refusal hits the seam');
});

test('the chain: a session admits a member with provenance; tokens stay first; silence answers 401', async () => {
    const { serve } = await import('../actors/index.ts');
    const { Metrics } = await import('../core/metrics/index.ts');
    const spoken: any[] = [];
    const session = { send: (line: any) => spoken.push(line), stream: () => () => {}, stats: () => ({}) };
    const live = new Set(['session-tok']);
    const server = await serve({
        session,
        metrics: new Metrics(),
        tokens: ['root-tok'],
        sessions: async (headers: any) => {
            const raw = (headers.authorization ?? '').slice('Bearer '.length);
            return live.has(raw) ? 'user:u_1' : undefined;
        },
        port: 0,
    });
    const base = `http://127.0.0.1:${server.address().port}`;
    const as = (token: any) => ({ authorization: `Bearer ${token}`, 'content-type': 'application/json' });
    try {
        // the account holder speaks — a member, and a human: plain text,
        // no envelope (who spoke is the wire's knowledge — /whoami)
        let res = await fetch(`${base}/input`, { method: 'POST', headers: as('session-tok'), body: '{"text":"hi"}' });
        assert.equal(res.status, 202);
        assert.equal(spoken[0], 'hi');
        // …and the operator doors stay behind the operator's tokens
        assert.equal((await fetch(`${base}/metrics`, { headers: as('session-tok') })).status, 403);
        // the mirror: each token sees exactly who it speaks as
        assert.deepEqual(await (await fetch(`${base}/whoami`, { headers: as('session-tok') })).json(), {
            principal: 'user:u_1',
            role: 'member',
        });
        assert.deepEqual(await (await fetch(`${base}/whoami`, { headers: as('root-tok') })).json(), {
            principal: 'operator',
            role: 'admin',
        });
        // the first link is untouched: the static token still opens everything
        assert.equal((await fetch(`${base}/metrics`, { headers: as('root-tok') })).status, 200);
        // no token, no session — 401, fail-closed through both links
        assert.equal((await fetch(`${base}/input`, { method: 'POST', headers: as('gone'), body: '{"text":"x"}' })).status, 401);
    } finally {
        server.close();
    }
});

test('the chain: a THROWING sessions link answers 503, never 401 — an unreachable auth is not a wrong token', async () => {
    const { serve } = await import('../actors/index.ts');
    const { Metrics } = await import('../core/metrics/index.ts');
    const session = { send: () => {}, stream: () => () => {}, stats: () => ({}) };
    const server = await serve({
        session,
        metrics: new Metrics(),
        tokens: ['root-tok'],
        sessions: async () => {
            const down = new Error('auth link unreachable: connection refused');
            (down as any).code = 'AUTH_LINK_DOWN';
            throw down;
        },
        port: 0,
    });
    const base = `http://127.0.0.1:${server.address().port}`;
    const as = (token: any) => ({ authorization: `Bearer ${token}`, 'content-type': 'application/json' });
    try {
        // a session token against a down auth: the door stays shut but
        // names the true state — a window knocks at a 503 and heals when
        // the service returns; a 401 would freeze it on "wrong token"
        assert.equal((await fetch(`${base}/input`, { method: 'POST', headers: as('session-tok'), body: '{"text":"x"}' })).status, 503);
        // the first link never touches the wire: the static token still opens the door
        assert.equal((await fetch(`${base}/metrics`, { headers: as('root-tok') })).status, 200);
    } finally {
        server.close();
    }
});
