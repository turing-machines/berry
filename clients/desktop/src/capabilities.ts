import type { ShellCapabilities } from "../../packages/shell-api/shell-api.ts"

/** The ONE statement of what this shell can do — the preload's face,
 * the main process's announcement, the host wire's stated offer and
 * the ipc surface all derive from it, so the model and the product
 * can never be taught two answers. */
export const SHELL_CAPABILITIES: ShellCapabilities = {
  attachHost: true,
  attachOffer: "desktop-pane",
  attachWire: "cdp/1.3",
  attachPresentation: "in-dock",
}
