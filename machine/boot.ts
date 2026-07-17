// The boot volume — the machine's own texts as FILES, not as source.
// boot/ at the distribution root holds one record per file in the one
// record dialect (a frontmatter head over a body): the boot system
// prompt (init), the compaction projection (compact), the shipped
// skills, the shipped tools. At power-on the volume is read and every
// name binds into the registry before the trajectory (seq null) —
// /registry shows them as boot texts, lookup reads them, record
// iterates them at runtime like any name. No prompt or skill text
// lives in code: the volume is the single source, and a folder of
// record-files IS the registry's file form — the same projection a
// mounted call sees in mnt/, here run in reverse (files -> bindings).
//
// A record file is the record VERBATIM: the head rides with the body
// (a head declaring an inputSchema is what stands a tool on the wire —
// stripping it would undeclare the tool). Execution strips the head at
// the door, as everywhere (core/registry afterHead).
//
// Identity (CANON §4): each file's head carries metadata.identity —
// the SOURCE ledger of its text, `<name>/1`, bumped on ANY edit of the
// file. The registry's version counts runtime rebinds, a different
// axis. INIT_ID and PROJECTION_ID below are those ledgers, read from
// the volume; eval records and compaction keys carry them.
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { frontmatter } from '../core/tools/index.ts';
import { afterHead } from '../core/registry/index.ts';

// Read a boot volume: every *.md in the folder, the filename (minus
// .md) as the name, the file's bytes as the body. init and compact
// lead the listing (the boot agent's own text and the machine's first
// skill open /registry); the rest follow in name order.
export function readVolume(dir: string | URL): Map<string, string> {
    const root = typeof dir === 'string' ? dir : fileURLToPath(dir);
    const names = readdirSync(root)
        .filter(file => file.endsWith('.md'))
        .map(file => file.slice(0, -'.md'.length))
        .sort((a, b) => rank(a) - rank(b) || (a < b ? -1 : 1));
    const volume = new Map<string, string>();
    for (const name of names) volume.set(name, readFileSync(join(root, `${name}.md`), 'utf8'));
    return volume;
}

const rank = (name: string) => (name === 'init' ? 0 : name === 'compact' ? 1 : 2);

// The shipped volume — the distribution's own boot/ folder, read once
// at power-on. A composition root may mount a different volume
// (MachineDeps.boot); init and compact are load-bearing and fall back
// to these texts when a mounted volume omits them (machine.ts).
export const BOOT: Map<string, string> = readVolume(new URL('../boot/', import.meta.url));

const identity = (name: string) => (frontmatter(BOOT.get(name)) as any)?.metadata?.identity ?? `${name}/1`;

// The boot text and the projection, as the rest of the code speaks of
// them: INIT is the whole record (a system prompt wears its head — the
// kit lives there and the agent edits it); PROJECTION is the body
// below the head (an instruction the model executes — execution
// strips the declaration, the one law).
export const INIT: string = BOOT.get('init')!;
export const INIT_ID: string = identity('init');
export const PROJECTION: string = afterHead(BOOT.get('compact')!);
export const PROJECTION_ID: string = identity('compact');
