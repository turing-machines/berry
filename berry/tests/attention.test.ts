import assert from "node:assert/strict"
import test from "node:test"
import { setImmediate as tick } from "node:timers/promises"
import { attentive, subscribeAttention } from "../clients/app/src/attention.ts"

type Listener = (present: boolean) => void

test("attention is the document's visibility in a browser, and the shell's word where a shell exists", async () => {
  // A browser: the document speaks.
  const listeners = new Set<() => void>()
  const document = { visibilityState: "visible", addEventListener: (_name: string, fn: () => void) => { listeners.add(fn) }, removeEventListener: (_name: string, fn: () => void) => { listeners.delete(fn) } }
  ;(globalThis as { document?: unknown }).document = document
  try {
    assert.equal(attentive(), true)
    const seen: boolean[] = []
    const stop = subscribeAttention(present => seen.push(present))
    document.visibilityState = "hidden"
    for (const fn of listeners) fn()
    assert.deepEqual(seen, [true, false])
    stop()
    assert.equal(listeners.size, 0)
    // A shell: the window may be hidden behind the tray while the document still says visible.
    let shellListener: Listener | undefined
    ;(globalThis as { berryShell?: unknown }).berryShell = { shell: "berry-desktop", attention: async () => false, onAttention: (fn: Listener) => { shellListener = fn; return () => { shellListener = undefined } } }
    document.visibilityState = "visible"
    const words: boolean[] = []
    const unsubscribe = subscribeAttention(present => words.push(present))
    assert.equal(attentive(), true, "until the shell has spoken the person counts as present")
    await tick()
    assert.equal(attentive(), false, "the shell's first word: the window is hidden")
    assert.deepEqual(words, [true, false])
    shellListener!(true)
    assert.deepEqual(words, [true, false, true])
    shellListener!(true)
    assert.deepEqual(words, [true, false, true], "the same word again changes nothing")
    unsubscribe()
    shellListener!(false)
    assert.deepEqual(words, [true, false, true])
    assert.equal(attentive(), false, "the held word stands for the next asker")
  } finally {
    delete (globalThis as { document?: unknown }).document
    delete (globalThis as { berryShell?: unknown }).berryShell
  }
})
