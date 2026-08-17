import type { ShellCapabilities } from "../../packages/shell-api/shell-api.ts"

/**
 * The shell ANNOUNCES itself to the machine (§10.8 / §12.13): an
 * ephemeral client fact, re-stated on an interval because a machine
 * restart forgets every announcement. The statement is honest about
 * capabilities — the model reads it in the ANNOUNCEMENTS region and
 * must never be taught a hosting ability the shell does not have.
 */

export type Announcement = Readonly<{ client: string; statement: string; attach?: readonly Readonly<{ offer: string; wire: string; presentation: string }>[] }>

/** THE PINNED DRIVING RECIPE — one spelling (§24.16: every law taught
 * from one home). The attach-host bridge restates it in its walled
 * .mjs; the twin-pin witness (tests/laws/attach-host.test.ts) keeps
 * the two statements one, so a version bump cannot teach two truths. */
export const DRIVE_RECIPE = "npx -y @playwright/mcp@0.0.79 --cdp-endpoint {env:BERRY_VIEW_WIRE}"

/** The statement ENUMERATES the render roster — "the web glass in an
 * Electron window" once left the model to infer which transports this
 * client renders, and it confabulated "embed is web-only" to the
 * user; §12.13's structural offers ride beside the prose. The
 * PINNED DRIVING RECIPE for this shell's own wire rides here too:
 * the facade's owner owns its compatibility matrix — leaving the
 * driver to the model's priors cost a live trajectory twenty passes
 * of wrong assemblies (isolated contexts, self-launched browsers). */
export const buildAnnouncement = (version: string, capabilities: ShellCapabilities): Announcement => ({
  client: "berry-desktop",
  statement: capabilities.attachHost
    ? `berry desktop shell ${version}: renders pages, embed views and cast views in-dock; attach hosting in-dock (offer "${capabilities.attachOffer}"). Drive a hosted pane with exactly: ${DRIVE_RECIPE} — never --isolated or any new-context mode (the facade serves exactly one pane and refuses Target.createBrowserContext), and never an own-browser launch (--browser without --cdp-endpoint opens a window OUTSIDE the dock: the wrong assembly, not a fallback)`
    : `berry desktop shell ${version}: renders pages, embed views and cast views in-dock; attach hosting not offered by this shell`,
  ...(capabilities.attachHost ? { attach: [{ offer: capabilities.attachOffer, wire: capabilities.attachWire, presentation: capabilities.attachPresentation }] } : {}),
})

export const startAnnouncing = (machineUrl: string, announcement: Announcement, intervalMs = 60_000): (() => void) => {
  const post = async (): Promise<void> => {
    try {
      await fetch(`${machineUrl}/announce`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(announcement),
      })
    } catch {
      // the machine being down is the window's news, not the announcer's
    }
  }
  void post()
  const timer = setInterval(post, intervalMs)
  timer.unref?.()
  return () => clearInterval(timer)
}
