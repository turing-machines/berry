#!/usr/bin/env node
import { createServer } from 'node:http';
import pg from 'pg';
import { betterAuth } from 'better-auth';
import { bearer } from 'better-auth/plugins';
import { toNodeHandler } from 'better-auth/node';
import { ConsoleLog } from '../adapters/log-console/index.ts';
import { noopLog } from '../core/log/index.ts';

// The identity service: Better
// Auth — the official library — mounted as its OWN process, owning its
// own database. The machine's server never imports this; they meet
// only at the sessions seam (adapters/auth-better), which cmd/serve
// arms with AUTH_URL. Run: npm run auth.
//
// World furniture, deliberately (CANON §11): accounts are a wall and a
// wire, not a door — nothing here is expressible with the machine's
// own doors, so nothing here is pulled into the machine.
const log = process.env.LOG === 'json' ? new ConsoleLog() : noopLog;

// Fail toward no-identity: no secret or no database — refuse to start.
const dbUrl = process.env.AUTH_DB;
const secret = process.env.AUTH_SECRET;
if (dbUrl === undefined || secret === undefined) {
    console.error(
        'auth: AUTH_SECRET and AUTH_DB are required (postgres://ratchet:ratchet_dev@localhost:5434/ratchet_auth) — refusing to start.',
    );
    process.exit(1);
}

const port = Number(process.env.AUTH_PORT ?? 8788);
const csv = (value: any) =>
    (value ?? '')
        .split(',')
        .map((entry: any) => entry.trim())
        .filter((entry: any) => entry.length > 0);
// Browser origins, one knob: CORS reflects only what is named, and the
// same names feed Better Auth's own CSRF trust check.
const origins = csv(process.env.AUTH_ORIGINS);

// The letters:
// console by default — the verification link a real deployment mails
// is the same link a developer copies from stdout. AUTH_RESEND_KEY +
// AUTH_RESEND_FROM (a verified sender) arm the provider over its plain
// REST wire. A failed letter is logged, never thrown: the sign-up
// already succeeded; the letter is the retryable half.
const resendKey = process.env.AUTH_RESEND_KEY || undefined; // '' (compose's unset default) is unarmed, same as absent
const resendFrom = process.env.AUTH_RESEND_FROM || undefined;
// The footgun wall: verification REQUIRED with mail UNARMED means every
// new user is locked behind a letter that only prints to this
// container's stdout — a deployment that looks alive and admits nobody.
// Refusing to start is the honest answer (the serve precedent: a
// machine never stands open OR broken by default).
const requireVerification = process.env.AUTH_REQUIRE_VERIFICATION === '1';
if (requireVerification && (resendKey === undefined || resendFrom === undefined)) {
    console.error(
        'auth: refusing to start — AUTH_REQUIRE_VERIFICATION=1 but no mail provider is armed, so every verification letter would die in stdout and lock each new user out. Arm AUTH_RESEND_KEY + AUTH_RESEND_FROM (a verified sender), or set AUTH_REQUIRE_VERIFICATION=0.',
    );
    process.exit(1);
}
const sendMail = async (to: any, subject: any, text: any) => {
    if (resendKey === undefined || resendFrom === undefined) {
        console.log(`mail → ${to} · ${subject}\n${text}`);
        return;
    }
    try {
        const answer = await fetch('https://api.resend.com/emails', {
            method: 'POST',
            headers: { authorization: `Bearer ${resendKey}`, 'content-type': 'application/json' },
            body: JSON.stringify({ from: resendFrom, to, subject, text }),
        });
        if (!answer.ok) log.emit('error', 'mail.fail', { to, status: answer.status });
    } catch (cause: any) {
        log.emit('error', 'mail.fail', { to, reason: String(cause) });
    }
};

// Social providers are config, not architecture: a provider exists
// the moment its env pair does.
const providerFromEnv = (name: any) => {
    const clientId = process.env[`AUTH_${name.toUpperCase()}_ID`];
    const clientSecret = process.env[`AUTH_${name.toUpperCase()}_SECRET`];
    return clientId !== undefined && clientSecret !== undefined ? { clientId, clientSecret } : undefined;
};
const google = providerFromEnv('google');
const github = providerFromEnv('github');
const apple = providerFromEnv('apple');

const authPool = new pg.Pool({ connectionString: dbUrl });
// A dropped idle connection is not a crash — the next query reconnects.
authPool.on('error', () => {});

const auth = betterAuth({
    database: authPool,
    secret,
    baseURL: process.env.AUTH_URL ?? `http://localhost:${port}`,
    // The account holder may erase their own identity (the window's
    // delete-account flow calls this beside the machine's own erasure) —
    // a right, not a knob.
    user: { deleteUser: { enabled: true } },
    emailAndPassword: {
        enabled: true,
        // Off by default: the dev flow signs up and speaks immediately.
        // A deployment that requires the letter flips one env.
        requireEmailVerification: requireVerification,
        sendResetPassword: async ({ user, url }) => {
            await sendMail(
                user.email,
                'Reset your ratchet password',
                `Someone asked to reset the password for ${user.email}.\nOpen ${url} to choose a new one. If this wasn't you, ignore this letter.`,
            );
        },
    },
    emailVerification: {
        sendOnSignUp: true,
        sendVerificationEmail: async ({ user, url }) => {
            await sendMail(user.email, 'Verify your ratchet email', `Welcome. Open ${url} to verify ${user.email}.`);
        },
    },
    ...(google || github || apple
        ? {
              socialProviders: {
                  ...(google ? { google } : {}),
                  ...(github ? { github } : {}),
                  ...(apple ? { apple } : {}),
              },
          }
        : {}),
    // The bearer plugin: sign-in answers with a set-auth-token header —
    // the token then rides Authorization: Bearer, same wire as every
    // token the machine's door already reads.
    plugins: [bearer()],
    trustedOrigins: origins,
    // The door's own brakes (a wall in code, not a prompt): sign-up is
    // the abuse surface — an account farm meets a 429 at the door.
    // Better Auth's limiter, memory-backed (one auth process, by
    // design); AUTH_RATE_LIMIT=off disarms a load test.
    rateLimit: {
        enabled: process.env.AUTH_RATE_LIMIT !== 'off',
        customRules: {
            '/sign-up/email': { window: 60, max: 5 },
            '/sign-in/email': { window: 60, max: 10 },
            '/forget-password': { window: 300, max: 3 },
        },
    },
    // Behind the proxy every client is the proxy's own IP — without
    // this the limiter is ONE shared bucket and the first burst of
    // sign-ups locks the whole world out. Caddy (the shipped topology)
    // sets X-Forwarded-For; the first hop is the client.
    advanced: {
        ipAddress: {
            ipAddressHeaders: ['x-forwarded-for'],
        },
    },
});

// Migrations at startup, idempotent — identity's schema is Better
// Auth's own affair. A down database must be a sentence with a remedy,
// never a stack trace.
try {
    const ctx = await auth.$context;
    await ctx.runMigrations();
} catch (cause: any) {
    console.error(`auth: cannot reach the identity database (${String(cause)}) — start postgres first: npm run pg:up`);
    process.exit(1);
}

const handler = toNodeHandler(auth);
const server = createServer((req, res) => {
    const startedAt = Date.now();
    res.on('finish', () => {
        // Path only: verification and reset tokens ride the query.
        log.emit('info', 'http.request', {
            method: req.method ?? '',
            path: (req.url ?? '/').split('?')[0] ?? '/',
            status: res.statusCode,
            ms: Date.now() - startedAt,
        });
    });
    // The liveness door, sibling to gateway's and billing's — auth is a
    // hard dependency of every request, so it must be watchable.
    if ((req.url ?? '/').split('?')[0] === '/healthz') {
        res.writeHead(200).end('ratchet-auth');
        return;
    }
    // A DIRECT connection carries no x-forwarded-for (dev, or auth
    // exposed without the proxy) — hand the limiter the socket's own
    // address so per-client buckets hold there too, instead of the
    // one-shared-bucket fallback Better Auth warns about. Behind Caddy
    // the header already stands and is never touched.
    req.headers['x-forwarded-for'] ??= req.socket?.remoteAddress ?? undefined;
    const origin = req.headers.origin;
    if (origin !== undefined && (origins.includes('*') || origins.includes(origin))) {
        // The concrete origin is reflected (never the literal "*"), so
        // the credentialed mode Better Auth's client uses is legal.
        res.setHeader('access-control-allow-origin', origin);
        res.setHeader('access-control-allow-credentials', 'true');
        res.setHeader('access-control-allow-headers', 'authorization, content-type');
        res.setHeader('access-control-allow-methods', 'GET, POST, OPTIONS');
        res.setHeader('access-control-max-age', '86400');
        res.setHeader('access-control-expose-headers', 'set-auth-token');
        res.setHeader('vary', 'origin');
    }
    if (req.method === 'OPTIONS') {
        res.writeHead(204);
        res.end();
        return;
    }
    void handler(req, res);
});

server.listen(port, () => {
    const social = [google && 'google', github && 'github', apple && 'apple'].filter(Boolean);
    console.error(`auth: listening on http://localhost:${port} (Better Auth; point AUTH_URL of cmd/serve here)`);
    log.emit('info', 'boot.listening', {
        port,
        service: 'auth',
        mail: resendKey !== undefined && resendFrom !== undefined ? 'resend' : 'console',
        verification_required: requireVerification,
        social,
    });
});
