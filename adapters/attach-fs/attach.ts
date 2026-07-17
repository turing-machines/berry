import { readFile } from 'node:fs/promises';
import { basename, extname } from 'node:path';

// The upload door, world side. A window turns a file on the WORLD'S
// disk into a mail item — a block array in the machine's dialect — and
// puts it on the port like any other line. The machine never reads the
// world's disk: the world speaks, in whatever modality it has; the
// machine dehydrates bytes to the blob plane at the append seam
// (core/blob.ts) and the context carries a reference.
//
// Three honest routes by content kind:
//   media (image/*, pdf)  -> a base64 source block, dehydrated on entry
//   text  (source, notes) -> an inline text block with a file header —
//                            text IS the machine's native modality;
//                            there is nothing to dehydrate
//   anything else         -> refused with the reason; no silent bytes

const IMAGE = new Map([
    ['.png', 'image/png'],
    ['.jpg', 'image/jpeg'],
    ['.jpeg', 'image/jpeg'],
    ['.gif', 'image/gif'],
    ['.webp', 'image/webp'],
]);

const TEXT = new Set([
    '.txt', '.md', '.markdown', '.ts', '.mjs', '.ts', '.json', '.jsonl', '.yaml', '.yml',
    '.py', '.rs', '.go', '.c', '.h', '.cpp', '.java', '.sh', '.css', '.html', '.xml',
    '.sql', '.toml', '.ini', '.csv', '.log',
]);

// path (+ optional caption) -> a mail item: [text block, media block?].
// Throws with a plain reason when the kind is not speakable — the
// window shows it to the human, nothing reaches the machine.
export async function attach(path: any, caption = '') {
    const ext = extname(path).toLowerCase();
    const name = basename(path);
    const head = caption ? `${caption} [file: ${name}]` : `[file: ${name}]`;
    if (IMAGE.has(ext)) {
        const data = (await readFile(path)).toString('base64');
        return [
            { type: 'text', text: head },
            { type: 'image', source: { type: 'base64', media_type: IMAGE.get(ext), data } },
        ];
    }
    if (ext === '.pdf') {
        const data = (await readFile(path)).toString('base64');
        return [
            { type: 'text', text: head },
            { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data } },
        ];
    }
    if (TEXT.has(ext)) {
        const body = await readFile(path, 'utf8');
        return [{ type: 'text', text: `${head}\n--- ${name} ---\n${body}\n--- end of ${name} ---` }];
    }
    throw new Error(`cannot attach "${name}": unknown kind "${ext || 'no extension'}" — images, pdf and text files only`);
}
