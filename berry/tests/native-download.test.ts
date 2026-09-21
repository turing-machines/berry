import assert from "node:assert/strict"
import test from "node:test"
import { registerHooks } from "node:module"

test("native downloads distinguish cancellation and share handoff from a saved file and clean up incomplete writes", async () => {
  const fixture = { cancelled: false, copied: 0, deleted: 0, closed: 0, bytes: 0, shares: 0 }
  const held = globalThis as typeof globalThis & { nativeDownloadFixture?: typeof fixture }
  held.nativeDownloadFixture = fixture
  const sources: Record<string, string> = {
    "react-native": 'export const Platform={OS:"android"}',
    "expo-crypto": 'export const randomUUID=()=>"fixture-directory"',
    "expo-sharing": 'export const isAvailableAsync=async()=>true; export const shareAsync=async()=>{globalThis.nativeDownloadFixture.shares++}',
    "expo-file-system": `const f=globalThis.nativeDownloadFixture;
      export const Paths={cache:"cache"};
      export class Directory {exists=true;create(){} delete(){f.deleted++;this.exists=false} static async pickDirectoryAsync(){if(f.cancelled)throw Object.assign(new Error("Cancelled"),{code:"ERR_PICKER_CANCELLED"});return {}}}
      export class File {uri="file:fixture";create(){} open(){return {writeBytes:b=>{f.bytes+=b.length},close:()=>f.closed++}} async copy(){f.copied++}}`,
  }
  const hooks = registerHooks({ resolve(specifier, context, next) {
    return sources[specifier] === undefined ? next(specifier, context) : { url: "data:text/javascript," + encodeURIComponent(sources[specifier]), shortCircuit: true }
  } })
  try {
    const { saveResponse } = await import(new URL("../clients/app/src/save-download.native.ts", import.meta.url).href) as {
      saveResponse(name: string, response: Response, type: string, maxBytes: number, share?: boolean): Promise<string>
    }
    fixture.cancelled = true
    assert.equal(await saveResponse("result.txt", new Response("hello"), "text/plain", 10), "cancelled")
    assert.equal(fixture.copied, 0); assert.equal(fixture.deleted, 1); assert.equal(fixture.closed, 1)
    fixture.cancelled = false
    assert.equal(await saveResponse("result.txt", new Response("hello"), "text/plain", 10), "saved")
    assert.equal(fixture.copied, 1); assert.equal(fixture.deleted, 2)
    await assert.rejects(saveResponse("result.txt", new Response("too large"), "text/plain", 2), /download limit/)
    assert.equal(fixture.copied, 1); assert.equal(fixture.deleted, 3); assert.equal(fixture.closed, 3)
    assert.equal(await saveResponse("result.txt", new Response("hello"), "text/plain", 10, true), "opened")
    assert.equal(fixture.shares, 1); assert.equal(fixture.deleted, 3, "the recipient may still be reading the handed-off file")
  } finally { hooks.deregister(); delete held.nativeDownloadFixture }
})
