#!/usr/bin/env node
import { FsStore } from '../adapters/store-fs/index.ts';
import { SignedStore } from '../adapters/store-sign/index.ts';

// The attestation walk — any COPY of a signed archive against the
// public half: the chain and every signature, or the exact record
// where the truth was touched. This is what a third party runs.
//
//   node cmd/verify.ts <journal> <keysdir>
const [journal, keys] = process.argv.slice(2);
if (!journal || !keys) {
    console.error('usage: node cmd/verify.ts <journal> <keysdir>');
    process.exit(1);
}
const store = new SignedStore(new FsStore(journal), { keys });
let n = 0;
try {
    for await (const _ of store.replay()) n++;
} catch (e: any) {
    console.error(`TAMPERED after ${n} good record(s): ${String(e.message ?? e)}`);
    process.exit(1);
}
console.log(`intact: ${n} record(s), every seal verified`);
console.log((await store.publicKey()).trim());
