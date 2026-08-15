import { DEFAULT_DOOR_PORT } from "../../../server/wire.ts"
import { shellOf } from "../shell-api/shell-api.ts"

/**
 * The one address of the machine this surface drives — resolved by
 * ONE ladder serving all three deployment models (docs/OVERVIEW.md):
 *
 *  1. the shell's EXPLICIT choice (desktop, model 2/3 — the user
 *     pointed the installed shell at a machine);
 *  2. the baked build-time address (the dev stack's road);
 *  3. the page's own http(s) origin (hosted, model 1 — berry-cloud
 *     serves the glass and the doors from one origin, so the address
 *     is where the page came from);
 *  4. the local default (model 3 out of the box).
 *
 * A module-level constant, defined once: two spellings of it would be
 * two machines.
 */
export const resolveServerUrl = (
  shellMachine: string | undefined,
  baked: string | undefined,
  pageOrigin: string | undefined,
  fallback: string,
): string => shellMachine ?? baked ?? (pageOrigin !== undefined && /^https?:/.test(pageOrigin) ? pageOrigin : undefined) ?? fallback

export const serverUrl = resolveServerUrl(
  shellOf()?.machineUrl,
  process.env.EXPO_PUBLIC_BERRY_URL,
  (globalThis as { location?: { origin?: string } }).location?.origin,
  `http://127.0.0.1:${DEFAULT_DOOR_PORT}`,
)
