import { compactThreshold, knob, CONTEXT_WINDOW_DEFAULT } from './policy.ts';
import { promotedEntries } from './tools.ts';
import { scopeOf } from './names.ts';
import { wireName } from '../core/tools/index.ts';
import { isCode, treeOf } from '../core/registry/index.ts';
import { unaddressedMark } from '../core/recall/index.ts';
import { textPlane } from '../core/blob/index.ts';
import { CALL_TIMEOUT, CALL_TIMEOUT_MAX, CALL_OUTPUT, echoLine } from '../core/computer/index.ts';
import type { ViewCtx } from './ctx.ts';

// The machine views — read-only listings the machine authors from
// its own state at load time, the model's `ls` over what exists:
// names, memory's table of contents, the agent table. Views are not
// artifacts (nothing to bind, no versions, no bodies on the log) —
// what the model SAW still lands on the trajectory as the exchange
// itself, which is all the record that a listing deserves.
export function view(ctx: ViewCtx, name: any, agent: any) {
    if (name === '/registry') {
        const lines = ctx.registry.names.map((entry: any) => {
            const binding = ctx.registry.lookup(entry);
            // The kind column reads content, never a declaration —
            // the same isCode the two doors read (a resolve per
            // name: views answer from state, and the state is RAM).
            // A lost carrier is SAID here, not just at lookup: a
            // listing that shows a dangling head as a live name sends
            // the model to a body that is not there.
            let kind;
            if (binding.blob && !textPlane(binding.media_type)) kind = `media (${binding.media_type})`;
            else if (!binding.blob && binding.seq === null) kind = 'boot text — re-recordable like any name';
            else {
                // trajectory text and content-plane text alike: resolve
                // decides, and a lost body is said in the listing itself.
                // A tree says it IS one — the listing is where the model
                // learns lookup("name/path") and mount are the ways in.
                const body = ctx.resolve(binding);
                const tree = body === null ? null : treeOf(body);
                kind =
                    body === null
                        ? 'DANGLING — the body was lost with its carrier; record it again'
                        : tree !== null
                          ? `tree (${tree.length} file(s) — lookup("${entry}/<path>") reads, mount materializes)`
                          : isCode(body)
                            ? 'code'
                            : 'text';
            }
            // the writer of the CURRENT version (BIND `by`, §10) and the
            // volume it installed from (the acquire stamp) — the audit
            // line ownership walls lean on; silent when unknown (a boot
            // text, a pre-ownership archive, local work)
            return `  ${entry}@v${binding.version} — ${kind}${binding.by ? `, by agent ${binding.by}` : ''}${binding.volume ? `, volume ${binding.volume}` : ''}`;
        });
        // The live bridge bindings — a standing resident's MCP tools,
        // callable by name (ephemeral, never journaled; the views canon).
        const bridges = (ctx.bridges?.() ?? []).map((b: any) => `  ${b.binding} — resident tool on "${b.resident}"`);
        const all = [...lines, ...bridges];
        return `[the registry holds ${lines.length} name(s)${bridges.length > 0 ? ` and ${bridges.length} live resident tool(s)` : ''}:\n${all.join('\n')}]`;
    }
    if (name === '/memory') {
        if (ctx.memory.count === 0) return '[memory is empty: nothing has compacted yet — the whole conversation is still in view above]';
        // Unaddressed messages are marked per entry (the shared
        // formatter — §7: a listing may not show an unsearchable
        // episode as a plain one).
        const lines = ctx.memory
            .list()
            .map((entry: any) => `  episode ${entry.n} (${entry.messages} messages${unaddressedMark(entry)}): ${entry.first}`);
        // Retracted episodes leave the recallable listing but are named
        // here — the one place the model can see what to un-retract (§7);
        // they stay off the recall index that rides every answer.
        const retracted = ctx.memory.retracted;
        const tail = retracted.length > 0 ? `\nretracted (off recall, still on the trajectory — recall(restore: n) lifts): ${retracted.join(', ')}` : '';
        return `[memory holds ${lines.length} episode(s):\n${lines.join('\n')}${tail}]`;
    }
    if (name === '/agents') {
        const lines = [...ctx.agents.values()].map(
            sibling =>
                `  agent ${sibling.id} under "${sibling.system}" — episode ${sibling.episode}, ${sibling.m.size} tok${sibling.id === ctx.fg() ? ', focused' : ''}`,
        );
        return `[the agent table holds ${lines.length} agent(s):\n${lines.join('\n')}]`;
    }
    // The machine map:
    // what this machine IS right now — sizes, identities, walls —
    // one view, always current, so cost and configuration are never
    // guessed. NOT named "/context": the context IS the window
    // (S, T, M, R) — a view wearing that name reads as "show my
    // window's contents", but this shows the machine's CONFIG around it.
    if (name === '/machine') {
        // the display fallback IS the runners' derivation — one home
        // (machine/policy.ts), so the map and the mounted policy cannot
        // answer different numbers
        const budget = ctx.model?.budget ?? 0;
        const {
            CONTEXT_WINDOW = CONTEXT_WINDOW_DEFAULT,
            COMPACT_THRESHOLD = compactThreshold(CONTEXT_WINDOW, budget),
        } = ctx.policy;
        // The clock line answers the one question the schedule door
        // cannot: WHICH ids stand — the retire operand a compacted model
        // has no other way to recover.
        // Episodes still owing addresses (§7): the map never shows an
        // unsearchable memory as a searchable one.
        const dark = ctx.memory.list().filter((entry: any) => entry.unaddressed > 0).length;
        // The residents line — the connect door's operand recovery (the
        // clock line's twin): WHICH names stand, who hears them, since
        // when — what a compacted model cannot reconstruct from notes.
        // "Heard by" reads the EARS live (the kit, never the author):
        // an unheard resident is named as such — its letters wait in
        // the undelivered spool for the kit that dresses.
        const residents =
            ctx.residents.size === 0
                ? 'none standing'
                : [...ctx.residents.entries()]
                      .map(([name, held]: any) => {
                          const heard = ctx.ears(name).map((listener: any) => listener.id);
                          const ears = heard.length === 0 ? 'UNHEARD (no kit wears it — its letters wait in the spool)' : `heard by agent(s) ${heard.join(', ')}`;
                          // the DOOR is the resident's world-facing fact —
                          // said per resident, so "who serves outside, and
                          // where" is one view away, never a lease hunt
                          const door = held.door
                              ? `, serves the WORLD on jail port ${held.door.port}${held.door.url ? ` (${held.door.url})` : ''}`
                              : held.wire === 'lines'
                                ? ', no public door'
                                : '';
                          // a raw-line wire is named by its command (it has
                          // no registry version — the line is its source)
                          // and offers a voice, not a roster
                          if (held.wire === 'lines') {
                              return `${name} (service: ${echoLine(held.spec?.command)}): stdout is mail, stdin takes a typed line (connect(name, stdin: …))${door}, ${ears}`;
                          }
                          return `${name}${held.spec?.url ? ` (remote ${held.spec.url})` : `@v${held.version}`}: ${held.tools?.length ?? 0} tool(s)${door}, ${ears}`;
                      })
                      .join('; ');
        // The wire line — the T register's declared half, derived from
        // content (every record whose head declares an
        // inputSchema, plus every standing resident's roster — the
        // clock/residents precedent: the operand a compacted model
        // cannot reconstruct from notes).
        const declared = promotedEntries(ctx, agent).map(wireName);
        const kit = scopeOf(ctx, agent) ?? [];
        const toolsWall = knob(ctx.policy, 'TOOLS');
        const width = toolsWall > 0 ? `the TOOLS wall (${toolsWall}) holds at the prompt's record act` : 'the TOOLS wall is disarmed';
        const wire =
            declared.length === 0
                ? kit.length === 0
                    ? `none — your wire is your prompt's kit: a tools: list in the head of "${agent.system}" dresses you (${width})`
                    : `none — your kit lists ${kit.length} entr${kit.length === 1 ? 'y' : 'ies'} and none resolves yet`
                : `${declared.join(', ')} — the kit your prompt's head declares (${width}; a record/edit speaks from the next burst)`;
        // The board line — the subscribe door's operand recovery (the
        // clock/residents precedent): WHICH queries stand for YOU — the
        // retire operand (the exact query) a compacted model cannot
        // reconstruct from notes.
        const board = ctx.board.held(agent.id);
        const subscriptions =
            board.length === 0
                ? 'no standing subscriptions of yours'
                : board.map((sub: any) => `"${sub.query}"`).join('; ') + ' (subscribe retire: "<query>" removes one)';
        // Yours = authored by you OR addressed to you (an addressed
        // intent is a deferred post — the hearer sees its own alarms; a
        // spawn intent is the author's cron job, named as such).
        const intents = ctx.scheduler === null ? null : ctx.scheduler.list().filter((intent: any) => intent.by === agent.id || intent.to === agent.id);
        const clock =
            intents === null
                ? 'no scheduler mounted'
                : intents.length === 0
                  ? 'no standing intents of yours'
                  : intents
                        .map(
                            (intent: any) =>
                                `${intent.id} ${intent.every !== undefined ? `every ${intent.every}` : `once at ${new Date(intent.at).toISOString().slice(0, 16)}Z`}${
                                    intent.spawn !== undefined
                                        ? ` spawns "${intent.spawn}"`
                                        : intent.to !== undefined && intent.to !== agent.id
                                          ? ` -> agent ${intent.to}`
                                          : intent.to === agent.id
                                            ? ` <- agent ${intent.by}`
                                            : ''
                                } "${intent.text.length > 40 ? intent.text.slice(0, 40) + '…' : intent.text}"`,
                        )
                        .join('; ') + ' (schedule retire: id removes one)';
        // The SELF line — the one identity fact a model cannot see from
        // inside its own window: that it RUNS UNDER the record its
        // system name points at, and that the record is its to edit.
        const spoken = ctx.registry.lookup(agent.system);
        return [
            '[the context map:',
            `  you          agent ${agent.id} under "${agent.system}"${spoken ? `@v${spoken.version}` : ''} — your system prompt record, yours to edit: the next burst speaks (and dresses) under the new version`,
            `  context      ${agent.m.size} tok (compacts past ${COMPACT_THRESHOLD}, the window stands at ${CONTEXT_WINDOW})`,
            `  memory       ${ctx.memory.count} episode(s)${dark > 0 ? ` (${dark} unaddressed — repair pending)` : ''}; registry ${ctx.registry.count} record(s); ${ctx.realisations.size} replayable compaction(s)`,
            // The device manager's line (§15): the model's declared
            // ABILITIES ride beside its id — unsaid senses get guessed,
            // and the guess runs wrong both ways (a vision-capable
            // model deciding "I am text-only" and hunting the world for
            // a vision service was the observed live shape). The clause
            // names the mechanism at the fact: seeing is bringing the
            // image into view.
            `  model        ${ctx.model?.id ?? 'none'} (burst budget ${ctx.model?.budget ?? '?'} tok; senses: text${
                Array.isArray((ctx.model as any)?.senses) && (ctx.model as any).senses.length > 0
                    ? ` + ${(ctx.model as any).senses.join(' + ')} — an image brought into view (record(file:), lookup) is SEEN by this model; no external vision service exists or is needed`
                    : ' alone'
            })`,
            `  embedder     ${ctx.embedder?.id ?? 'none mounted — nothing addresses, nothing pins'}`,
            `  meter        ${ctx.meter.id}`,
            `  wire         ${wire}`,
            // The shape line is the adapter's own physics said on the
            // glass (persistence, isolation) — the model plans WITH the
            // world instead of burning bursts discovering it: whether
            // $HOME survives a call is a fact of the mounted hardware,
            // not something to probe for.
            `  computer     ${ctx.computer ? `mounted (exec timeout ${ctx.computer.timeout ?? CALL_TIMEOUT} ms — one run may ask up to ${ctx.computer.timeoutMax ?? CALL_TIMEOUT_MAX} ms, output ${ctx.computer.output ?? CALL_OUTPUT} tok)${ctx.computer.shape ? `. ${ctx.computer.shape}` : ''}` : 'none mounted'}`,
            // The keyring line — the names are honest machine state,
            // the values never are: this is how the model learns the
            // secrets channel EXISTS.
            // The provisioning recipe lives HERE, beside the code it
            // names — the model READS it instead of dictating operator
            // commands from memory. Both
            // branches carry it: an empty keyring needs its first key,
            // a full one gets the next.
            ...(ctx.computer
                ? [
                      `  keyring      ${
                          (ctx.computer.keyring ?? []).length > 0
                              ? `${(ctx.computer.keyring ?? []).join(', ')} — each rides every call's env by name; values never enter the conversation.`
                              : "empty — the operator provisions named secrets; each rides every run's env as $NAME."
                      } Provisioning (operator-side): RATCHET_SECRET_<NAME>=<value> in the server env and restart; or the vault: echo -n <value> | KEYRING_KEY=<passphrase> node cmd/secret.ts set <NAME> (no restart)`,
                  ]
                : []),
            ...(ctx.computer ? [`  residents    ${residents}`] : []),
            `  board        ${subscriptions}`,
            `  clock        ${clock}`,
            ']',
        ].join('\n');
    }
    return null;
}
