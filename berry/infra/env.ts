import { existsSync, readFileSync } from "node:fs"

/**
 * The world's key endpoint: keys live in the environment; a .env file is read
 * as a fallback and never printed. One reader — the live runner and the
 * server share it.
 */
export const loadDotEnv = (path: string): void => {
  if (!existsSync(path)) return
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const at = line.indexOf("=")
    if (at <= 0 || line.trimStart().startsWith("#")) continue
    const key = line.slice(0, at).trim()
    const value = line.slice(at + 1).trim()
    if (process.env[key] === undefined && key !== "" && value !== "") process.env[key] = value
  }
}
