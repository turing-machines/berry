import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { frontmatter } from '../core/tools/index.ts';

// The identity ledger's MECHANISM (CANON §4): metadata.identity bumps
// on ANY edit of a boot file — held here, not hoped for. The fixture
// pins every shipped identity to its body's digest, so an edit without
// a bump reddens at commit, and an identity can never name two texts
// (identities are forever: retired entries stay in the fixture as the
// ledger of texts that ever shipped). A NEW identity — a bump, a new
// file — is appended to test/boot-identity.json; the failure message
// prints the exact line.

const root = fileURLToPath(new URL('../boot/', import.meta.url));
const ledger: Record<string, string> = JSON.parse(readFileSync(fileURLToPath(new URL('./boot-identity.json', import.meta.url)), 'utf8'));

test('every boot text carries a declared identity, and the identity pins its exact bytes', () => {
    for (const file of readdirSync(root).filter(name => name.endsWith('.md')).sort()) {
        const name = file.slice(0, -'.md'.length);
        const body = readFileSync(join(root, file), 'utf8');
        const identity = (frontmatter(body) as any)?.metadata?.identity;
        assert.equal(typeof identity, 'string', `boot/${file} declares no metadata.identity — every shipped text carries its ledger in its own head (§4)`);
        assert.match(identity, new RegExp(`^${name}/\\d+$`), `boot/${file}: the identity "${identity}" does not follow <name>/<n>`);
        const digest = createHash('sha256').update(body).digest('hex');
        const pinned = ledger[identity];
        assert.ok(
            pinned !== undefined,
            `boot/${file}: identity "${identity}" is not in the ledger — a new identity is a new ledger line; add to test/boot-identity.json:\n  "${identity}": "${digest}"`,
        );
        assert.equal(
            digest,
            pinned,
            `boot/${file} was EDITED without bumping metadata.identity — "${identity}" already names different bytes (§4: two texts never share one identity). Bump the identity and append the new pair to test/boot-identity.json.`,
        );
    }
});
