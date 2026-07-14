// The desktop payload — everything Berry's shell unpacks on first run:
// the machine's source (run-from-source, the repo's own doctrine), its
// production node_modules (pure-JS/wasm deps — one install serves every
// OS), the PREBUILT app window (the target machine has no expo), and a
// standalone Node runtime for the services to run under. Assembled into
// desktop/payload/, which electron-builder ships as extraResources.
//
//   node scripts/desktop-payload.mjs [--platform=win32|darwin|linux] [--arch=x64|arm64]
import { execSync } from 'node:child_process';
import { cpSync, mkdirSync, rmSync, writeFileSync, existsSync, copyFileSync, chmodSync, readFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'desktop', 'payload');
const arg = name => process.argv.find(a => a.startsWith(`--${name}=`))?.split('=')[1];
const platform = arg('platform') ?? process.platform;
const arch = arg('arch') ?? process.arch;
// The runtime the services run under — pinned, not "whatever the host
// has": the whole point of bundling is a machine with no Node at all.
const NODE_VERSION = '24.13.1';

const sh = (command, cwd = ROOT) => execSync(command, { cwd, stdio: 'inherit' });

console.log(`payload: ${platform}-${arch}, node ${NODE_VERSION}`);
rmSync(OUT, { recursive: true, force: true });
mkdirSync(join(OUT, 'src'), { recursive: true });

// 1) the machine's source — the planes that run, nothing that only develops
// (boot/ is the machine's boot volume — machine/boot.ts scandirs it at
// import time, so a payload without it crash-loops the installed service)
for (const dir of ['core', 'adapters', 'machine', 'actors', 'cmd', 'sdk', 'docs', 'infra', 'boot']) {
    cpSync(join(ROOT, dir), join(OUT, 'src', dir), { recursive: true });
}
for (const file of ['package.json', 'package-lock.json', 'README.md', 'SECURITY.md']) {
    copyFileSync(join(ROOT, file), join(OUT, 'src', file));
}

// 2) production node_modules — pure JS + wasm (tiktoken), so ONE
// install is portable across the three OSes
sh('npm ci --omit=dev --no-audit --no-fund', join(OUT, 'src'));

// 3) the app window, prebuilt: package.json (the installer's appExists
// fact) + dist (its appDist fact says "reuse, do not rebuild")
if (!existsSync(join(ROOT, 'app', 'dist', 'index.html'))) {
    if (!existsSync(join(ROOT, 'app', 'node_modules'))) sh('npm install --no-audit --no-fund', join(ROOT, 'app'));
    sh('npx expo export --platform web --output-dir dist', join(ROOT, 'app'));
}
mkdirSync(join(OUT, 'src', 'app'), { recursive: true });
copyFileSync(join(ROOT, 'app', 'package.json'), join(OUT, 'src', 'app', 'package.json'));
cpSync(join(ROOT, 'app', 'dist'), join(OUT, 'src', 'app', 'dist'), { recursive: true });

// 4) the standalone Node runtime — one binary, taken from the official
// dist (tar reads the .zip too: bsdtar on windows runners handles it)
const flavor = platform === 'win32' ? `node-v${NODE_VERSION}-win-${arch}` : `node-v${NODE_VERSION}-${platform}-${arch}`;
const archive = platform === 'win32' ? `${flavor}.zip` : `${flavor}.tar.gz`;
const scratch = join(OUT, '.node-dist');
mkdirSync(scratch, { recursive: true });
sh(`curl -fsSLO https://nodejs.org/dist/v${NODE_VERSION}/${archive}`, scratch);
sh(`tar -xf ${archive}`, scratch);
if (platform === 'win32') {
    copyFileSync(join(scratch, flavor, 'node.exe'), join(OUT, 'node.exe'));
} else {
    copyFileSync(join(scratch, flavor, 'bin', 'node'), join(OUT, 'node'));
    chmodSync(join(OUT, 'node'), 0o755);
}
rmSync(scratch, { recursive: true, force: true });

// 5) the version stamp — the shell compares it to decide "sync + reinstall"
let stamp;
try {
    stamp = execSync('git rev-parse --short HEAD', { cwd: ROOT }).toString().trim();
} catch {
    stamp = 'untracked';
}
const version = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version;
writeFileSync(join(OUT, 'VERSION'), `${version}+${stamp}\n`);
writeFileSync(join(OUT, 'src', 'VERSION'), `${version}+${stamp}\n`);
console.log(`payload: done — ${OUT} (${version}+${stamp})`);
