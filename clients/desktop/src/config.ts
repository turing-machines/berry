/**
 * The shell's runtime configuration (docs/OVERVIEW.md): where the
 * MACHINE is and where the renderer comes from — resolved at LAUNCH,
 * never baked, because one installed shell must reach a local machine
 * (model 3), a dev machine across a VM boundary (the WSL road), or a
 * cloud machine (model 2) without rebuilding.
 *
 * Priority: an explicit `--machine=` argument, then BERRY_URL, then
 * the persisted user config (config.json in the shell's userData),
 * then the local default. Only an EXPLICIT choice is handed to the
 * renderer — the app's own baked dev address must not be overridden
 * by the shell's mere fallback.
 */

export type ShellConfig = Readonly<{
  machineUrl: string
  /** True when the machine address was CHOSEN (argv/env/stored) —
   * only then does the renderer's resolution ladder see it. */
  explicitMachine: boolean
  appUrl?: string
}>

/** The machine door's default (server/wire.ts DEFAULT_DOOR_PORT,
 * restated across the wall — the twin witness pins the two spellings
 * together). 7787 once stood here: the RECALL port, so a bare shell
 * knocked on the projection instead of the machine. */
export const DEFAULT_MACHINE_URL = "http://127.0.0.1:4400"

const readUrl = (raw: unknown): string | undefined => {
  if (typeof raw !== "string" || raw === "") return undefined
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return undefined
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return undefined
  return raw.replace(/\/+$/, "")
}

const argValue = (argv: readonly string[], flag: string): string | undefined => {
  const held = argv.find((argument) => argument.startsWith(`${flag}=`))
  return held?.slice(flag.length + 1)
}

export const resolveConfig = (argv: readonly string[], env: Readonly<{ [key: string]: string | undefined }>, stored: unknown): ShellConfig => {
  const storedMachine = typeof stored === "object" && stored !== null ? (stored as { machine?: unknown }).machine : undefined
  const explicit = readUrl(argValue(argv, "--machine")) ?? readUrl(env["BERRY_URL"]) ?? readUrl(storedMachine)
  const appUrl = readUrl(argValue(argv, "--app-url")) ?? readUrl(env["BERRY_APP_URL"])
  return {
    machineUrl: explicit ?? DEFAULT_MACHINE_URL,
    explicitMachine: explicit !== undefined,
    ...(appUrl === undefined ? {} : { appUrl }),
  }
}
