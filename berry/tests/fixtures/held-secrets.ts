import { Secrets, type SecretEntry, type SecretStore } from "../../world/secrets.ts"
import { Redactor } from "../../utils/redact.ts"

/** A store held in a test: the owner's law is the real one, the vendor's the least there is. */
export const heldStore = (): SecretStore => {
  const entries = new Map<string, SecretEntry>(), values = new Map<string, string>()
  return {
    vendor: "test",
    list: async () => [...entries.values()],
    read: async name => values.get(name),
    write: async (entry, value) => { entries.set(entry.name, entry); values.set(entry.name, value) },
    remove: async name => { entries.delete(name); values.delete(name) },
    touch: async (name, at) => { const entry = entries.get(name); if (entry !== undefined) entries.set(name, { ...entry, used: at }) },
  }
}

/** The machine's keys over a held store, with the redactor they teach. */
export const heldSecrets = (): Readonly<{ secrets: Secrets; redactor: Redactor }> => {
  const redactor = new Redactor()
  return { secrets: new Secrets(heldStore(), redactor, () => "2026-09-24T00:00:00Z"), redactor }
}
