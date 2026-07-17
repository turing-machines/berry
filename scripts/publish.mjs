// The publisher — berry ships as ONE orphan commit, force-pushed:
// the public repo is a snapshot, never a history (the private work,
// its dead ends and its commercial half stay home).
//
//   node scripts/publish.mjs           build the orphan commit, print the push
//   node scripts/publish.mjs --push    and push it to origin main
//
// What ships is exactly what this repo's git sees: cloud/ is IGNORED
// (its own private repo nests at cloud/.git), .env/keyring/GOAL.md
// likewise — the .gitignore is the publication filter, one source of
// truth shared with every other git operation. The script stages the
// WORKING TREE into a throwaway index, writes one parentless commit,
// and moves refs/heads/main to it; nothing touches your checkout.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const git = (args, env = {}) => execFileSync('git', args, { cwd: ROOT, env: { ...process.env, ...env }, encoding: 'utf8' }).trim();

// The tripwire: if the outer git can see ANY path under cloud/, the
// filter is broken — refuse to mint a public commit at all.
const leaked = git(['ls-files', '--cached', '--others', '--exclude-standard', '--', 'cloud']);
if (leaked.length > 0) {
    console.error(`publish: refusing — the outer repo sees the commercial half:\n${leaked}\n(cloud/ must stay ignored; see .gitignore)`);
    process.exit(1);
}

const scratch = mkdtempSync(join(tmpdir(), 'berry-publish-'));
const index = join(scratch, 'index');
try {
    git(['add', '-A'], { GIT_INDEX_FILE: index }); // the working tree, through .gitignore — the one filter
    const tree = git(['write-tree'], { GIT_INDEX_FILE: index });
    const stamp = new Date().toISOString().slice(0, 10);
    const commit = git(['commit-tree', tree, '-m', `berry ${stamp}`]); // no parents: a snapshot, not a history
    git(['update-ref', 'refs/heads/main', commit]);
    console.log(`publish: refs/heads/main → ${commit.slice(0, 12)} (tree ${tree.slice(0, 12)}, one orphan commit)`);
    if (process.argv.includes('--push')) {
        execFileSync('git', ['push', '--force', 'origin', 'main'], { cwd: ROOT, stdio: 'inherit' });
    } else {
        console.log('publish: review with `git show --stat main`, then:  git push --force origin main');
    }
} finally {
    rmSync(scratch, { recursive: true, force: true });
}
