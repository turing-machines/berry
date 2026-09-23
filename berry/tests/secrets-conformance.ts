import assert from "node:assert/strict"
import test from "node:test"
import { Secrets, SecretRefused, type SecretEntry, type SecretStore } from "../world/secrets.ts"

/** A learner that keeps what it was taught, in order, and when: the witness that the redactor knows a value before the
 * store holds it. */
export class Learned {
  readonly taught: { name: string; value: string | undefined }[] = []
  readonly events: string[] = []
  learn(name: string, value: string | undefined): void { this.taught.push({ name, value }); this.events.push(`learn:${name}`) }
}

/** A store that records the order of its writes beside the learner's lessons. */
const recording = (store: SecretStore, events: string[]): SecretStore => ({
  vendor: store.vendor,
  list: () => store.list(),
  read: name => store.read(name),
  write: async (entry, value) => { events.push(`write:${entry.name}`); await store.write(entry, value) },
  remove: name => store.remove(name),
  touch: (name, at) => store.touch(name, at),
})

const entry = (name: string, uses: readonly string[] = ["https://api.example.com"], updated = "2026-09-24T00:00:00.000Z"): SecretEntry => ({ name, uses, hint: "1234", updated })

/** The laws every vendor's adapter keeps. Each vendor runs this suite over a fresh store; a vendor differs from another
 * only where the suite does not look. */
export function secretsConformance(vendor: string, make: () => Promise<SecretStore> | SecretStore): void {
  test(`${vendor}: a written value reads back, an absent one reads as nothing, and a write replaces what stood`, async () => {
    const store = await make()
    assert.equal(await store.read("ABSENT_KEY"), undefined)
    await store.write(entry("API_TOKEN"), "first-value-0001")
    assert.equal(await store.read("API_TOKEN"), "first-value-0001")
    await store.write(entry("API_TOKEN", ["https://api.example.com", "exec"]), "second-value-0002")
    assert.equal(await store.read("API_TOKEN"), "second-value-0002", "a rotation replaces the value")
    assert.deepEqual((await store.list()).find(held => held.name === "API_TOKEN")?.uses, ["https://api.example.com", "exec"], "and the entry with it")
  })

  test(`${vendor}: a listing names entries and never values`, async () => {
    const store = await make()
    await store.write(entry("B_TOKEN"), "value-of-b-00000")
    await store.write(entry("A_TOKEN"), "value-of-a-00000")
    const listed = await store.list()
    assert.deepEqual(listed.map(held => held.name), ["A_TOKEN", "B_TOKEN"])
    assert.ok(!JSON.stringify(listed).includes("value-of-"), "no value rides an entry")
  })

  test(`${vendor}: removing is idempotent, and a use's time is recorded in the entry`, async () => {
    const store = await make()
    await store.write(entry("GONE_TOKEN"), "gone-value-00000")
    await store.touch("GONE_TOKEN", "2026-09-24T01:02:03.000Z")
    assert.equal((await store.list()).find(held => held.name === "GONE_TOKEN")?.used, "2026-09-24T01:02:03.000Z")
    assert.equal(await store.read("GONE_TOKEN"), "gone-value-00000", "a use changes no value")
    await store.remove("GONE_TOKEN")
    await store.remove("GONE_TOKEN")
    assert.equal(await store.read("GONE_TOKEN"), undefined)
    assert.ok(!(await store.list()).some(held => held.name === "GONE_TOKEN"))
    await store.touch("GONE_TOKEN", "2026-09-24T01:02:04.000Z")
  })

  test(`${vendor}: the owner teaches the redactor before the store holds a value, and refuses by name and use, never by value`, async () => {
    const learned = new Learned()
    const secrets = new Secrets(recording(await make(), learned.events), learned, () => "2026-09-24T00:00:00.000Z")
    await assert.rejects(secrets.put("lower_case", "a-long-enough-value", []), SecretRefused)
    await assert.rejects(secrets.put("SHORT_ONE", "short", []), SecretRefused)
    const written = await secrets.put("GITHUB_TOKEN", "  ghp_example_value_0000  ", ["https://api.github.com/repos/x", "exec"])
    assert.deepEqual(written.uses, ["exec", "https://api.github.com"], "a use is the origin alone, sorted")
    assert.equal(written.hint, "0000")
    assert.deepEqual(learned.events.slice(0, 2), ["learn:GITHUB_TOKEN", "write:GITHUB_TOKEN"], "learned first, written second")
    assert.equal(learned.taught[0]!.value, "ghp_example_value_0000", "the value is trimmed as given")
    assert.equal(await secrets.resolve("GITHUB_TOKEN", "https://api.github.com"), "ghp_example_value_0000")
    assert.ok((await secrets.names()).find(held => held.name === "GITHUB_TOKEN")?.used !== undefined, "a use is recorded")
    for (const [name, use] of [["GITHUB_TOKEN", "https://evil.example.com"], ["UNKNOWN_KEY", "exec"]] as const) {
      const refusal = await secrets.resolve(name, use).then(() => undefined, (error: unknown) => error)
      assert.ok(refusal instanceof SecretRefused, `${name} at ${use} is refused`)
      assert.ok(!refusal.message.includes("ghp_example_value_0000") && refusal.message.includes(name), "by name, never by value")
    }
  })

  test(`${vendor}: a text's handles are put in together for one use, or none are`, async () => {
    const secrets = new Secrets(await make(), new Learned(), () => "2026-09-24T00:00:00.000Z")
    await secrets.put("USER_NAME", "person-00000000", ["exec"])
    await secrets.put("USER_PASS", "password-0000000", ["exec"])
    await secrets.put("WEB_ONLY", "web-only-0000000", ["https://api.example.com"])
    assert.equal(await secrets.substitute("login {secret:USER_NAME}:{secret:USER_PASS} {secret:USER_NAME}", "exec"), "login person-00000000:password-0000000 person-00000000")
    await assert.rejects(secrets.substitute("{secret:USER_NAME} {secret:WEB_ONLY}", "exec"), SecretRefused)
    assert.equal(await secrets.substitute("no handle here", "exec"), "no handle here")
  })

  test(`${vendor}: at birth the redactor learns every value the store holds`, async () => {
    const store = await make()
    await new Secrets(store, new Learned(), () => "2026-09-24T00:00:00.000Z").put("BIRTH_KEY", "birth-value-0000", ["exec"])
    const learned = new Learned()
    const entries = await new Secrets(store, learned, () => "2026-09-24T00:00:00.000Z").birth()
    assert.ok(entries.some(held => held.name === "BIRTH_KEY"))
    assert.ok(learned.taught.some(held => held.name === "BIRTH_KEY" && held.value === "birth-value-0000"))
  })
}
