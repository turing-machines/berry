import { join } from "node:path"
import { FileTape } from "../tape/tape.ts"
import type { HeadId } from "../tape/block.ts"
import { Machine } from "../machine/machine.ts"
import { Port } from "../world/port.ts"
import { seedHead } from "../world/seed.ts"
import { loadDotEnv } from "../world/env.ts"
import { readCatalog } from "../model/catalog.ts"
import { assembleModel } from "../model/assemble.ts"
import { WatchableTape } from "./watch.ts"
import { serve } from "./server.ts"

/**
 * The composition root: env in, machine up, door open.
 *
 *   npx tsx berry/server/main.ts
 *
 *   BERRY_DIR     tape directory            (default: berry/.berry)
 *   BERRY_MODEL   catalog model name        (default: gpt-4o-mini)
 *   BERRY_PORT    HTTP port                 (default: 8787)
 *   BERRY_BIND    bind address              (default: 127.0.0.1; 0.0.0.0 opens the LAN)
 *   BERRY_ORIGINS comma-separated extra allowed Origin values
 */

loadDotEnv(join(import.meta.dirname, "..", "..", ".env"))

const dir = process.env["BERRY_DIR"] ?? join(import.meta.dirname, "..", ".berry")
const modelName = process.env["BERRY_MODEL"] ?? "gpt-4o-mini"
const port = Number(process.env["BERRY_PORT"] ?? 8787)
const bind = process.env["BERRY_BIND"] ?? "127.0.0.1"
const origins = (process.env["BERRY_ORIGINS"] ?? "").split(",").filter((held) => held !== "")

const catalog = readCatalog(join(import.meta.dirname, "..", "catalog", "models.yaml"))
const model = assembleModel(catalog, modelName)
const tape = new WatchableTape(new FileTape(dir))
const machine = new Machine(tape, model)
const berryPort = new Port(machine)

// the machine loads from the tape; a virgin tape seeds the main head with
// the classic standing declaration — restart never re-seeds
if (seedHead(machine, berryPort, "main" as HeadId, "You are a helpful assistant.")) {
  console.log("seeded: main head powered on with the standing declaration")
}

const server = serve({ machine, port: berryPort, tape, model: modelName, origins })
server.listen(port, bind, () => {
  console.log(`berry door: http://${bind}:${port} — model ${modelName}, tape ${dir}`)
})
