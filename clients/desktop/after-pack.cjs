// The ONE deploy step, run by electron-builder after every packaging
// (afterPack in electron-builder.yml): a Windows build lands in the
// place the user actually launches from — C:\Berry — so a rebuilt
// shell can never be mistaken for the stale copy that stayed behind
// (a fresh win-unpacked once sat unlaunched while C:\Berry served the
// old one). Cross-platform by construction: no shell syntax; only a
// win32 packaging deploys; elsewhere this states itself and does
// nothing. Override the destination with BERRY_WIN_DEPLOY.
"use strict"
const { cpSync, existsSync, rmSync } = require("node:fs")

const destination = () => {
  const chosen = process.env.BERRY_WIN_DEPLOY
  if (typeof chosen === "string" && chosen !== "") return chosen
  if (existsSync("/mnt/c")) return "/mnt/c/Berry" // WSL's road to C:\Berry
  if (process.platform === "win32") return "C:\\Berry"
  return undefined
}

module.exports = async (context) => {
  if (context.electronPlatformName !== "win32") return
  const target = destination()
  if (target === undefined) {
    console.log("[deploy] no road to a Windows disk from here — win-unpacked stands, nothing deployed")
    return
  }
  // Wipe-and-copy: the deploy owns the folder whole, so a dead
  // renderer hash or a removed file can never linger as a live-looking
  // leftover. A locked file means Berry is RUNNING — the mend is the
  // user's, stated at the point of failure.
  try {
    rmSync(target, { recursive: true, force: true })
    cpSync(context.appOutDir, target, { recursive: true })
  } catch (error) {
    throw new Error(`[deploy] could not refresh ${target} — close the running Berry and rebuild (${error && error.message ? error.message : error})`)
  }
  console.log(`[deploy] ${context.appOutDir} -> ${target}`)
}
