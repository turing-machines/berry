import { cure } from './door.ts';
import { scopeOf, wornServers } from './names.ts';
import { knob } from './policy.ts';

// THE DEMAND RECONCILER — one law over the MCP residents: a server
// EXISTS while a live agent's kit wears it (docs/TRANSPORT.md). The
// kit is configuration, the journal is history, this pass is the
// bridge between them: demand is read fresh off the live kits (the
// boot prompt counts even before its agent is born — the machine's
// own eyes exist from power-on), and the standing table follows.
// Four boundaries call here — boot (restore), spawn, kill/exit, and
// every registry act that can move a kit (record, edit, retire) —
// and between boundaries nothing drifts: a kit line is the only way
// in or out of demand.
//
// The diff rule: a name STANDS when it ENTERS demand (or when the
// boundary act touched its own record — a re-recorded server body
// retries right there, instead of waiting for its name to leave and
// re-enter), and STOPS when a WORN name leaves demand. The worn
// flag marks residents wearing has governed: a discovery stand
// (connected, never worn) is never swept by a boundary it had
// nothing to do with — it lives until stop or power-off, and yields
// its slot when a worn server needs one at a full DAEMONS wall
// (demand evicts non-demand; the oldest unworn first — the one
// deterministic eviction, no clock). SERVICES are outside this law
// entirely: their demand is the world's (a public door, files on
// the ground) and a kit gives only ears, so they stand and stop by
// the connect door alone.
//
// Every move is SAID (§5): a stand that fails names the verdict's
// cause on the glass, a stop rides the death letter with its cause
// ('unworn', 'yielded'), and the doors weave the returned names
// into their own answers. BOOT_RESIDENTS=0 is the operator's disarm
// for the whole law — the journal's own residents still rise at
// restore.
export async function reconcile(ctx: any, prior: Set<string>, touched: string | null = null): Promise<{ rose: string[]; fell: string[] }> {
    if (knob(ctx.policy, 'BOOT_RESIDENTS') <= 0) return { rose: [], fell: [] };
    const systems = new Set<string>(['init']);
    for (const agent of ctx.agents.values()) systems.add(agent.system);
    const demand = new Set<string>();
    for (const system of systems) for (const name of wornServers(scopeOf(ctx, { system }))) demand.add(name);
    const rose: string[] = [];
    const fell: string[] = [];
    // Stops first, and synchronously (the stop frees the name at
    // once): a worn MCP whose last wearer left THIS boundary goes
    // down right here, so the act's answer can name it.
    for (const [name, held] of [...ctx.residents]) {
        if (held.source === 'kit' && held.worn === true && !demand.has(name)) {
            ctx.stopResident(name, null, 'unworn');
            fell.push(name);
        }
    }
    // The worn mark — wearing governs this name from now on. The law
    // keys on the STANDING SOURCE (a land fact): only a kit-sourced
    // stand is the demand law's to sweep; a world-sourced one (source
    // 'world' — a public door, files on the ground) stands and stops by
    // the connect door alone.
    for (const name of demand) {
        const held = ctx.residents.get(name);
        if (held !== undefined && held.source === 'kit') held.worn = true;
    }
    for (const name of demand) {
        if (ctx.residents.has(name)) continue;
        if (prior.has(name) && name !== touched) continue;
        if (ctx.residents.size >= knob(ctx.policy, 'DAEMONS')) {
            const evict = [...ctx.residents].find(([, held]: any) => held.source === 'kit' && held.worn !== true)?.[0];
            if (evict === undefined) {
                ctx.on('resident-down', { name, wall: 'DAEMONS' });
                continue;
            }
            ctx.stopResident(evict, null, 'yielded');
            ctx.on('resident-yield', { name: evict, to: name });
        }
        const stood = await ctx.attach(name, { args: [] }, 0, { journal: false });
        if (stood.stood) {
            const held = ctx.residents.get(name);
            if (held !== undefined) held.worn = true;
            rose.push(name);
        } else {
            ctx.on('resident-down', { name, why: stood.why });
        }
    }
    prior.clear();
    for (const name of demand) prior.add(name);
    return { rose, fell };
}

// The doors' one phrasing of a reconcile's moves — woven into the
// act's own answer, so the side effect is said where it was caused.
// The moves are measurement (cause); the demand-law restatement is a
// cure — it compensates a model that has not read the kit doctrine.
export function saidLifecycle(ctx: Pick<import('./ctx.ts').DoorCtx, 'policy'>, moved: { rose: string[]; fell: string[] }): string {
    const rose = moved.rose.map(name => ` Resident ${name} ROSE — a live kit wears it${cure(ctx, ', and the machine stands what is worn')}.`).join('');
    const fell = moved.fell.map(name => ` Resident ${name} went DOWN — its last wearer left${cure(ctx, ' (standing follows wearing; a kit line stands it again)')}.`).join('');
    return `${rose}${fell}`;
}
