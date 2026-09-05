import type { BrowserResult } from "./game-browser.ts"
import type { GameReview } from "./game-review.ts"

export type GameAcceptance = Readonly<{
  accepted: boolean; defects: readonly string[]; source?: string; artifact?: string
  browser?: BrowserResult; review?: GameReview; build: Readonly<{ ok: boolean; error?: string }>
}>

export const acceptGame = (value: Omit<GameAcceptance, "accepted" | "defects">): GameAcceptance => {
  const defects: string[] = []
  if (!value.build.ok) defects.push("Clean build failed: " + (value.build.error ?? "unknown build failure"))
  if (!value.source || !value.artifact) defects.push("No identified source and built artifact")
  if (!value.browser) defects.push("No browser evidence from the clean build")
  else {
    if (value.browser.artifact !== value.artifact) defects.push("Browser evidence belongs to a different artifact")
    for (const check of ["noBrowserErrors", "observationsComplete", "fitsViewport", "telemetry", "starts", "moves", "jumps", "pause", "mute", "audioSignal", "renders", "fullPlaythrough"]) {
      if (value.browser.checks[check] !== true) defects.push("Browser criterion not evidenced: " + check)
    }
  }
  if (value.review?.artifact !== value.artifact) defects.push("Perceptual reviews belong to a different or absent artifact")
  for (const kind of ["visual", "audio"] as const) {
    const review = value.review?.[kind]
    if (review?.status !== "pass") defects.push(kind + " review " + (review?.status ?? "missing") + ": " + (review?.findings.join("; ") ?? "no perceptual evidence"))
  }
  return { ...value, accepted: defects.length === 0, defects }
}

// Final verification feeds back through ordinary input; return is not acceptance.
export const repairGame = async (options: Readonly<{
  rounds: number
  execute: () => Promise<void>
  verify: () => Promise<GameAcceptance>
  feedback: (acceptance: GameAcceptance, round: number) => void
  signal?: AbortSignal
}>): Promise<GameAcceptance> => {
  if (!Number.isSafeInteger(options.rounds) || options.rounds < 1) throw new Error("repair rounds must be positive")
  let result: GameAcceptance | undefined
  for (let round = 0; round < options.rounds; round++) {
    options.signal?.throwIfAborted()
    await options.execute()
    result = await options.verify()
    if (result.accepted) return result
    // Persist the rejection even when no execution budget remains.
    options.feedback(result, round + 1)
  }
  return result!
}
