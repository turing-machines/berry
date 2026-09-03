import { volatileMemory } from "../adapters/volatile-storage.ts"
import { link } from "../link.ts"
import type { Address } from "../memory/address.ts"
import { exportBundle, type Bundle } from "../memory/bundle.ts"

export type Seed = Readonly<{
  bundle: Bundle
  command: Address
}>

/** Link the minimal operating source into one closed Bundle. */
export const seed = (system: string, command: string): Seed => {
  const memory = volatileMemory()
  const root = link(memory, {
    root: "system",
    units: new Map([
      ["system", [
        system,
        "\n\nExternal command call gate: ",
        { symbol: "command" },
        ". Call that exact address with base=head and argument {\"command\": string, \"cwd\"?: string, \"environment\"?: object}. Its terminal text is canonical JSON whose ordered events contain stdout or stderr bytes as lowercase hexadecimal and one exit record.",
      ]],
      ["command", [command]],
    ]),
  })
  const commandAddress = memory.get(root)?.edges[0]
  if (commandAddress === undefined) throw new Error("linked operating root has no command gate")
  return Object.freeze({ bundle: exportBundle(memory, root), command: commandAddress })
}
