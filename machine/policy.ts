// The compaction policy's one derivation — the low watermark computed
// down from the physical window. CONTEXT_WINDOW is PRIMARY (the model's
// wall, stood in); COMPACT_THRESHOLD derives from it: half the window
// minus room for two bursts (the gap must cover the tokens one
// projection burst takes — machine.ts, the stall path), floored at a
// quarter of the window so a tiny budget never starves compaction.
//
// ONE home: copies of one law are chances for a runner and the
// machine's own map to
// answer different numbers. Runners read it for the policy they mount;
// the /machine view reads it for the display fallback; an operator's
// explicit COMPACT_THRESHOLD still overrides at the composition root.
export function compactThreshold(window: number, budget: number) {
    return Math.max(Math.floor((window - 2 * budget) / 2), Math.floor(window / 4));
}

// The window default — the stand-in for the model's physical window when
// the operator names none, the SECOND value this module keeps in one
// home. 128k is a floor today's deployed models clear; the
// operator's CONTEXT_WINDOW env overrides at every composition root.
export const CONTEXT_WINDOW_DEFAULT = 131072;

// The wall knobs — every counter a wall reads, each default in this ONE
// home. The policy bag stays the operator's raw table (a composition
// root mounts env verbatim, foreign keys ride); knob() is the one
// derivation from bag to number, so a wall and the /machine map cannot
// answer different numbers. Knobs with a derivation of their own
// (COMPACT_THRESHOLD, CONTEXT_WINDOW, RECALL_BUDGET) or a non-numeric
// shape (GATE, PREEMPT, PIN) keep their own homes.
export const KNOBS = Object.freeze({
    AGENTS: 32, // live agents — the table wall (0 disarms)
    TURNS: 256, // bursts per computation before a forced park
    ARTIFACTS: 512, // recorded names — the shelf wall (0 disarms)
    TOOLS: 32, // a prompt kit's width at its record act (0 disarms)
    MAILBOX_DEPTH: 256, // unread letters a sibling may hold (0 disarms)
    INTAKE: 512, // unread world lines the machine may hold — RX plus the focused mailbox (0 disarms)
    DAEMONS: 4, // residents standing at once
    BOOT_RESIDENTS: 1, // the demand reconciler: stand what live kits wear, at power-on and every boundary (0 disarms the law — the journal's own residents still rise)
    DOORS: 0, // residents exposed OUTSIDE the computer at once — leased public doors (0 disarms: INGRESS itself is the physical wall)
    DAEMON_MAIL: 240, // letters per hour, per resident — the flood wall
    BOARD_QUOTA: 4, // standing subscriptions per agent
    BOARD_THRESHOLD: 0.35, // the board's meaning-match threshold
    CURES: 1, // the mortal half of every door's word (CANON §16) — recipes and redirects past the cause; 0 strips them all: the bare machine, causes alone
    PARK_GRACE_MS: 10_000, // ms a burst may outlive the shutdown before its wire is cut (0 disarms)
});

export function knob(policy: Record<string, any>, name: keyof typeof KNOBS): number {
    return Number(policy[name] ?? KNOBS[name]);
}
