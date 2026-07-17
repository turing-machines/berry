// The client SDK — self-contained BY LAW:
// no imports, no npm, no node builtins — what
// keeps core pure keeps this portable; the file copy-pastes into a
// browser, an Expo app, a userscript, another platform. It speaks the
// server's doors and nothing else; the arch-check holds it to exactly
// that (sdk imports sdk, i.e. nothing).
//
//   const ratchet = client('http://127.0.0.1:9420', 'token');
//   const off = await ratchet.stream(frame => ...);  // tokens + glass
//   await ratchet.send('hello');
//   await ratchet.schedule({ text: 'digest', every: '1d' });
//
// fetch is injectable: Expo/React Native passes its streaming fetch,
// tests pass a
// fake, the default is the platform's global.
export function client(base: string, token: string, { fetch: doFetch }: { fetch?: typeof fetch } = {}) {
    const call = doFetch ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
    const auth = { authorization: `Bearer ${token}` };
    const json = { ...auth, 'content-type': 'application/json' };
    const guard = async (res: any) => {
        if (!res.ok) throw new Error(`ratchet: ${res.status} ${await res.text()}`);
        return res;
    };
    // The wire's own pulse: a counter bumped on every stream read —
    // frames and the server's :hb keepalive alike (one lands at least
    // every 30s on a live wire). A caller judging the connection reads
    // THIS first, sampling it across its own interval ticks (the caller
    // owns time; the SDK stays clockless): a pulse that moved since the
    // last tick is a live wire whatever a probe says — a healthz probe
    // timing out under load must not tear a live stream.
    let pulse = 0;

    return {
        // The door's answer rides back: {accepted} — plus {sealed,
        // quarantined} when the wire's intake caught credentials in the
        // line (they went to the caller's vault, never to the journal).
        // ONE channel in, whoever listens: absent `to`, the line lands
        // in the focused agent's mailbox; `to` names a STANDING SERVICE
        // and the line types onto its stdin (a guest worker's ear) — the
        // door throws its honest verdict when nothing stands or nothing
        // hears (404/409).
        async send(text: any, attachments?: any, to?: string) {
            const res = await guard(
                await call(`${base}/input`, {
                    method: 'POST',
                    headers: json,
                    body: JSON.stringify({ text, ...(attachments !== undefined ? { attachments } : {}), ...(to !== undefined ? { to } : {}) }),
                }),
            );
            return res.json();
        },

        // Bytes up, a ref back — compose it into a later send(text, [ref]).
        // The server may downgrade the declared type (the magic-byte
        // wall) — trust what comes back, not what was sent.
        async upload(bytes: any, mediaType: any) {
            const res = await guard(
                await call(`${base}/attach`, { method: 'POST', headers: { ...auth, 'content-type': mediaType }, body: bytes }),
            );
            return res.json();
        },

        // Bytes back by content address — a platform Blob (its type is
        // the bytes' own, read at the door); null when the plane does
        // not hold them: the caller degrades, never dies.
        async blob(ref: any) {
            const res = await call(`${base}/blob/${ref}`, { headers: auth });
            return res.ok ? res.blob() : null;
        },

        // SSE over fetch, dependency-free: frames arrive parsed; returns
        // the unsubscribe. A dropped wire ends the stream silently — the
        // caller re-streams; the machine's truth was never here (§8:
        // the journal is the truth, a stream is a window).
        async stream(listener: any, { deadline = 4000 } = {}) {
            const controller = new AbortController();
            // The connect deadline, armed only until the headers land: a
            // server restart leaves half-open sockets a browser fetch
            // will wait on for minutes with nothing to show — an
            // eternal spinner. A live stream is never cut
            // by this — the fuse clears the moment the door answers.
            let fused = false;
            const fuse = setTimeout(() => {
                fused = true;
                controller.abort();
            }, deadline);
            let res;
            try {
                res = await guard(await call(`${base}/stream`, { headers: auth, signal: controller.signal }));
            } catch (e: any) {
                // The fuse's own abort must not leak as a cryptic
                // AbortError: no headers in time means something LISTENS
                // and does not answer — the OPPOSITE of an absent machine
                // (a wedged zombie holding the port must not read as
                // "no machine").
                // A refused connection still rides through as itself.
                if (fused) {
                    throw new Error(
                        `ratchet: something answers at ${base} but /stream sent no headers within ${deadline}ms — a hung machine or a stale port, not an absent one`,
                    );
                }
                throw e;
            } finally {
                clearTimeout(fuse);
            }
            pulse += 1; // the headers landed — the wire lives
            (async () => {
                const reader = res.body.getReader();
                const decoder = new TextDecoder();
                let buffer = '';
                try {
                    for (;;) {
                        const { value, done } = await reader.read();
                        if (done) break;
                        pulse += 1;
                        buffer += decoder.decode(value, { stream: true });
                        const parts = buffer.split('\n\n');
                        buffer = parts.pop()!;
                        for (const part of parts) {
                            const data = part.split('\n').find(line => line.startsWith('data: '));
                            if (!data) continue;
                            try {
                                listener(JSON.parse(data.slice(6)));
                            } catch {
                                // a malformed frame is the wire's noise, never the caller's crash
                            }
                        }
                    }
                } catch {
                    // aborted or dropped: the stream ends, the truth stays on the journal
                }
            })();
            return () => controller.abort();
        },

        /** The stream's read counter — unchanged between two samples means a quiet wire for that stretch; 0 before any stream spoke. */
        pulse() {
            return pulse;
        },

        async schedule({ text, every, at }: any) {
            const res = await guard(
                await call(`${base}/schedule`, { method: 'POST', headers: json, body: JSON.stringify({ text, every, at }) }),
            );
            return (await res.json()).id;
        },

        async schedules() {
            return (await guard(await call(`${base}/schedule`, { headers: auth }))).json();
        },

        async retire(id: any) {
            const res = await call(`${base}/schedule/${id}`, { method: 'DELETE', headers: auth });
            return res.status === 204;
        },

        // The task doors — named work over the door (the app's main list).
        async tasks() {
            return (await guard(await call(`${base}/tasks`, { headers: auth }))).json();
        },

        async task({ title, input, system }: any) {
            const res = await guard(
                await call(`${base}/tasks`, { method: 'POST', headers: json, body: JSON.stringify({ title, input, system }) }),
            );
            return (await res.json()).id;
        },

        async taskStatus(id: any) {
            const res = await call(`${base}/tasks/${id}`, { headers: auth });
            return res.ok ? res.json() : null;
        },

        async cancelTask(id: any) {
            const res = await call(`${base}/tasks/${id}`, { method: 'DELETE', headers: auth });
            return res.status === 204;
        },

        // The caller's vault — names and quarantine hints, never values
        // (a sealed value is write-only over the wire):
        // {names: string[], quarantine: [{id, hint}]}.
        async vault() {
            return (await guard(await call(`${base}/vault`, { headers: auth }))).json();
        },

        // Seal a named secret into the caller's vault (UPPER_SNAKE
        // names; re-sealing a name rotates it — the newest value wins).
        // Tools on the machine read it as $NAME from the next exec.
        async seal(name: any, value: any) {
            await guard(
                await call(`${base}/vault/${encodeURIComponent(name)}`, { method: 'PUT', headers: json, body: JSON.stringify({ value }) }),
            );
        },

        async forget(name: any) {
            const res = await call(`${base}/vault/${encodeURIComponent(name)}`, { method: 'DELETE', headers: auth });
            return res.status === 204;
        },

        // Name a quarantined credential (a bare paste the wire caught):
        // the value seals under the name and leaves the quarantine.
        async adopt(id: any, name: any) {
            await guard(
                await call(`${base}/vault/quarantine/${encodeURIComponent(id)}`, { method: 'POST', headers: json, body: JSON.stringify({ name }) }),
            );
        },

        // Discard a quarantined credential unsealed.
        async discard(id: any) {
            const res = await call(`${base}/vault/quarantine/${encodeURIComponent(id)}`, { method: 'DELETE', headers: auth });
            return res.status === 204;
        },

        async metrics() {
            return (await guard(await call(`${base}/metrics`, { headers: auth }))).text();
        },

        // Who this token speaks as — {principal, role}; null on an older
        // machine without the mirror (the caller degrades, never dies).
        async whoami() {
            const res = await call(`${base}/whoami`, { headers: auth });
            return res.ok ? res.json() : null;
        },

        async healthy() {
            try {
                // the same restart hazard as stream's: a probe that can
                // hang is not a probe — unanswered within the fuse is DOWN
                const controller = new AbortController();
                const fuse = setTimeout(() => controller.abort(), 2500);
                try {
                    const res = await call(`${base}/healthz`, { signal: controller.signal });
                    await res.text().catch(() => {}); // drain: an unread body lingers as an aborted request in browser logs
                    return res.ok;
                } finally {
                    clearTimeout(fuse);
                }
            } catch {
                return false;
            }
        },

        // Who runs now — [{agent, system, episode, size, focused}].
        async agents() {
            return (await guard(await call(`${base}/agents`, { headers: auth }))).json();
        },

        // The standing public doors — [{name, links}]: which services
        // hold a public door and the working URL the machine composed.
        // A window's browser pane seeds from this; the live opens ride
        // the stream's resident-bind / resident-link events. [] on an
        // older machine without the door (the caller degrades).
        async doors() {
            const res = await call(`${base}/doors`, { headers: auth });
            return res.ok ? res.json() : [];
        },

        // Older feed pages off the journal (the window's infinite
        // scroll): frames BEFORE the given trajectory coordinate — the
        // seq the oldest frame you hold carries. Empty at the journal's
        // beginning: the scroll's end. `plane` looks at a foreign plane
        // (a guest worker's trajectory on the harness socket) instead of
        // the live foreground — absent stays foreground.
        async backlog(before: any, limit = 50, plane: number | null = null, visit: number | null = null) {
            const query = `?limit=${limit}${typeof before === 'number' ? `&before=${before}` : ''}${typeof plane === 'number' ? `&plane=${plane}` : ''}${typeof visit === 'number' ? `&visit=${visit}` : ''}`;
            return (await guard(await call(`${base}/backlog${query}`, { headers: auth }))).json();
        },

        // The foreign planes standing on the journal — the guest workers'
        // rail (a foreign harness through the harness socket): [{plane,
        // name?, messages, at, standing, visits: [{visit, messages, at,
        // label}]}], newest first. The window lists each visit as a chat
        // and pages one with backlog(before, limit, plane, visit).
        async planes() {
            return (await guard(await call(`${base}/planes`, { headers: auth }))).json();
        },

        // THE ROSTER — the one list: every life on the machine as one
        // shape, no kind field. `agent` present = the native table
        // drives it (focus/kill reach it); `plane` = the journal lane
        // its chat reads from (backlog); `ear` = a wire accepts typed
        // lines now; `standing` = a body is up; foreign entries carry
        // `visits`. [] on an older machine without the door.
        async roster() {
            const res = await call(`${base}/roster`, { headers: auth });
            return res.ok ? res.json() : [];
        },

        // The registry, read-only — every live name at its current
        // version; a media artifact carries {ref, media_type} in the
        // list itself.
        async artifacts() {
            return (await guard(await call(`${base}/artifacts`, { headers: auth }))).json();
        },

        // One artifact at a pin (latest when version is omitted; v1..
        // current answer forever — the ratchet): {name, version, body}
        // for text, {name, version, ref, media_type} for media — the
        // bytes ride blob(ref). null when nothing answers.
        async artifact(name: any, version: any) {
            const pin = typeof version === 'number' ? `?v=${version}` : '';
            const res = await call(`${base}/artifact/${encodeURIComponent(name)}${pin}`, { headers: auth });
            return res.ok ? res.json() : null;
        },

        // Job control (the TUI's /fg over the wire): whose mailbox the
        // world's lines land in, whose tokens stream.
        async focus(agent: any) {
            await guard(await call(`${base}/focus`, { method: 'POST', headers: json, body: JSON.stringify({ agent }) }));
        },

        // The close button on one agent (the TUI's /kill over the wire):
        // the agent leaves the table and never runs again; its past stays
        // in the archive. The last live agent refuses (409).
        async kill(agent: any) {
            await guard(await call(`${base}/kill`, { method: 'POST', headers: json, body: JSON.stringify({ agent }) }));
        },
    };
}
