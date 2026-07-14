import { reply } from './door.ts';
import { compactTool } from './compact.ts';
import type { Door } from './door.ts';
import type { DoorCtx } from './ctx.ts';

// compaction's executor is the machine itself: calling it does not
// load the projection text — it requests the compaction transport at
// this very boundary (a projection loaded as a plain skill would run
// without its machine). The
// answer rides in the tail across the seam, so the completed
// request stays visible in machine form — no compaction is ever
// re-requested off a summary.
export const compactDoor: Door = {
    tool: compactTool,
    async handle(_ctx: DoorCtx, agent: any, ask: any) {
        agent.compactAsked = true;
        return reply(
            ask,
            '[compact requested: the conversation up to this boundary commits to memory ' +
                'and a summary takes its place, in the background; the recent exchange ' +
                'stays in place and work continues uninterrupted]',
        );
    },
};
