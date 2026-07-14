// The machine spec (docs/CONFIG.md, the resources section):
// RESOURCES=<path> names a JSON file of resource walls, written by
// whatever provisions this machine (an operator's hand, a
// provisioning system) and read here at boot. Each named key WINS
// over its env knob — the spec is the dial, env the default — and a
// key this table does not know is SAID, never swallowed (§5). `null`
// means unlimited and lands as the knob's own disarm (`0`).
//
// This module must be the composition root's FIRST import: knobs are
// read at import time (env precedes src imports — the boot
// convention), so the mapping has to land before any adapter wakes.
import { readFileSync } from 'node:fs';

const MAP: Record<string, Record<string, string>> = {
    compute: {
        model: 'MODEL', // the model is provision-time configuration like any other resource
        burst_budget: 'BURST_BUDGET',
        turns: 'TURNS',
        agents: 'AGENTS',
        tasks: 'TASKS_QUOTA',
        context_window: 'CONTEXT_WINDOW',
    },
    computer: {
        mode: 'COMPUTER',
        call_timeout_ms: 'CALL_TIMEOUT',
        call_timeout_max_ms: 'CALL_TIMEOUT_MAX',
        call_output: 'CALL_OUTPUT',
        memory_mb: 'COMPUTER_MEMORY_MB',
        cpus: 'COMPUTER_CPUS',
        pids: 'COMPUTER_PIDS',
        disk_mb: 'COMPUTER_DISK_MB',
        idle_ms: 'COMPUTER_IDLE_MS',
        sessions: 'COMPUTER_SESSIONS',
        // ingress — the jail's public doors: host ports (an array folds
        // to a comma list) and the public URL per slot; the hypervisor
        // allocates the numbers, the jail publishes them at boot
        ingress: 'COMPUTER_INGRESS',
        ingress_url: 'INGRESS_URL',
        // the wire and its proxy — the egress wall's declaration
        // (enforcement is the deployment's: infra/egress)
        net: 'COMPUTER_NET',
        proxy: 'COMPUTER_PROXY',
    },
    schedule: { intents: 'SCHEDULE_QUOTA', floor: 'SCHEDULE_FLOOR' },
    daemons: { standing: 'DAEMONS', mail: 'DAEMON_MAIL' },
    embed: { lanes: 'EMBED_LANES' },
    wire: { streams: 'STREAMS', attach_mb: 'ATTACH_MB' },
    vault: { entries: 'VAULT_QUOTA' },
    registry: { artifacts: 'ARTIFACTS' },
    mail: { depth: 'MAILBOX_DEPTH' },
};

// Pure and testable: fold the spec into an env table; the unknown keys
// come back for the caller to say.
export function armResources(env: Record<string, any>, spec: any): string[] {
    const unknown: string[] = [];
    for (const [group, entries] of Object.entries(spec ?? {})) {
        const table = MAP[group];
        if (table === undefined || typeof entries !== 'object' || entries === null || Array.isArray(entries)) {
            unknown.push(group);
            continue;
        }
        for (const [key, value] of Object.entries(entries)) {
            const knob = table[key];
            if (knob === undefined) {
                unknown.push(`${group}.${key}`);
                continue;
            }
            env[knob] = value === null ? '0' : String(value);
        }
    }
    return unknown;
}

const path = process.env.RESOURCES;
if (path !== undefined && path !== '') {
    let spec: any;
    try {
        spec = JSON.parse(readFileSync(path, 'utf8'));
    } catch (cause: any) {
        // Fail toward the walls: a provisioned machine whose spec cannot
        // be read must not run UNWALLED — that would be a silently
        // unlimited instance (the auth service's own refusal shape).
        console.error(`resources: cannot read the machine spec at ${path} (${String(cause?.message ?? cause)}) — refusing to run unwalled`);
        process.exit(1);
    }
    const unknown = armResources(process.env, spec);
    if (unknown.length > 0) console.error(`resources: unknown spec key(s) ignored: ${unknown.join(', ')} — the knowable keys are in docs/CONFIG.md`);
}
