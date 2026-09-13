const { createHash } = require("node:crypto")
const { readFileSync, writeFileSync } = require("node:fs")
const { join, resolve } = require("node:path")

// @google/genai 2.22.0 exposes HistoryConfig on LiveClientSetup but its
// live.connect converter drops it. Keep the vendor's client and fix only that
// field projection at build/install time, identically on every platform.
// Tracking: https://github.com/googleapis/js-genai/issues/1520
// Remove this patch when the published connect converter supports the field.
const file = join(resolve(process.argv[2] ?? process.cwd()), "node_modules", "@google", "genai", "dist", "node", "index.mjs")
const originalHash = "05c68ed403695c904167d53613a10852e18df9b9eb6cd671c889d34c318996d0"
const marker = "\n    // Berry: preserve the vendor-declared initial history configuration.\n    if (parentObject !== undefined && fromObject.historyConfig !== undefined) {\n        setValueByPath(parentObject, ['setup', 'historyConfig'], fromObject.historyConfig);\n    }"
const source = readFileSync(file, "utf8")
const original = source.replaceAll(marker, "")
if (createHash("sha256").update(original).digest("hex") !== originalHash) throw new Error("Gemini SDK changed; review the history configuration compatibility patch")
const patched = original.replace(/function liveConnectConfigToMldev(?:\$1)?\(fromObject, parentObject\) \{/g, anchor => anchor + marker)
if (patched.split(marker).length !== 3) throw new Error("Gemini Live connect converters changed")
if (source !== patched) writeFileSync(file, patched)
