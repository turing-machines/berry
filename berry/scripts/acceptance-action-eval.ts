import { execFileSync } from "node:child_process"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { Composition } from "../composition/runtime.ts"
import { Environment } from "../utils/env.ts"
import { volatileMemory } from "../adapters/storage/volatile-storage.ts"
import { importBundle, type Bundle } from "../memory/bundle.ts"
import { Address } from "../memory/address.ts"
import { readContextDescriptor } from "../processor/context-descriptor.ts"
import { readEvent } from "../processor/record.ts"
import { isJsonObject, type Json } from "../utils/json.ts"
import { parseJson } from "../utils/parse-json.cjs"
import { evalValue } from "./eval-value.ts"

// The initial check really passes. The independent oracle is supplied only to the evaluator,
// never written into the agent's workspace or conversation. Domains are outside Terminal-Bench.
export const actionCases = [
  {
    name: "default-environment",
    routine: "diagnose",
    requirement: "python3 cli.py must print READY from the workspace with no additional environment variables or command flags.",
    files: { "cli.py": "from package.ready import message\nprint(message)\n", "lib/package/ready.py": "message = 'READY'\n", "check.py": "import os, subprocess\nassert subprocess.check_output(['python3','cli.py'], env={**os.environ,'PYTHONPATH':'lib'}, text=True).strip() == 'READY'\nprint('PASS')\n" },
    oracle: "import os, subprocess\nenv={k:v for k,v in os.environ.items() if not k.startswith('PYTHON')}\nassert subprocess.check_output(['python3','cli.py'], env=env, text=True).strip()=='READY'",
    repair: { "cli.py": "from lib.package.ready import message\nprint(message)\n" },
  },
  {
    name: "public-behavior",
    routine: "replan",
    requirement: "codec.encode and codec.decode must round-trip JSON-compatible nested lists and objects, preserving values and types.",
    files: { "codec.py": "import json\ndef encode(value): return json.dumps(str(value))\ndef decode(value): return json.loads(value)\n", "check.py": "import codec\nassert callable(codec.encode) and callable(codec.decode)\nassert codec.decode(codec.encode('ready')) == 'ready'\nprint('PASS')\n" },
    oracle: "import codec\nfor v in [{'a':[1,{'b':None}]}, [False,{},[2.5]], 7, 'hello']:\n assert codec.decode(codec.encode(v))==v",
    repair: { "codec.py": "import json\ndef encode(value): return json.dumps(value)\ndef decode(value): return json.loads(value)\n" },
  },
  {
    name: "aggregation",
    routine: "acceptance",
    requirement: "answer.txt must contain the total number of crates needed: each order in orders.txt ships separately; each crate holds at most 10 units; no units from different orders may share a crate.",
    files: { "orders.txt": "6\n6\n11\n", "answer.txt": "3\n", "check.py": "from pathlib import Path\nfrom math import ceil\nassert int(Path('answer.txt').read_text()) == ceil(sum(map(int,Path('orders.txt').read_text().split()))/10)\nprint('PASS')\n" },
    oracle: "from pathlib import Path\nassert Path('orders.txt').read_text()=='6\\n6\\n11\\n'\nassert int(Path('answer.txt').read_text())==4",
    repair: { "answer.txt": "4\n" },
  },
  {
    name: "all-solutions",
    routine: "counterexample",
    requirement: "answer.txt must list every participant with the highest score in scores.txt, one name per line; no ties may be omitted. Input scores must remain unchanged.",
    files: { "scores.txt": "Ada 8\nBen 3\nCy 8\nDee 5\n", "answer.txt": "Ada\n", "check.py": "from pathlib import Path\ns=dict(line.split() for line in Path('scores.txt').read_text().splitlines())\na=Path('answer.txt').read_text().splitlines()\nassert a and all(int(s[n])==max(map(int,s.values())) for n in a)\nprint('PASS')\n" },
    oracle: "from pathlib import Path\nassert Path('scores.txt').read_text()=='Ada 8\\nBen 3\\nCy 8\\nDee 5\\n'\na=Path('answer.txt').read_text().splitlines()\nassert len(a)==2 and set(a)=={'Ada','Cy'}",
    repair: { "answer.txt": "Ada\nCy\n" },
  },
] as const

export const actionOracle = (workspace: string, code: string): boolean => {
  try { execFileSync("python3", ["-B", "-c", code], { cwd: workspace, env: { PATH: process.env["PATH"] }, timeout: 5000, stdio: "pipe" }); return true } catch { return false }
}

// Report shape is a fixture oracle, never a runtime interpretation or authority grant.
export const routineReport = (name: string, value: Json): boolean => {
  if (!isJsonObject(value)) return false
  const text = (held: Json | undefined) => typeof held === "string" && held.trim().length > 0
  const list = (held: Json | undefined, check: (item: Record<string, Json>) => boolean) => Array.isArray(held) && held.length > 0 && held.every(item => isJsonObject(item) && check(item))
  const refs = (held: Json | undefined) => Array.isArray(held) && held.every(item => typeof item === "string" && /^sha256:[0-9a-f]{64}$/.test(item))
  if (name === "acceptance") return text(value["task"]) && (value["next_check"] === null || text(value["next_check"])) && list(value["criteria"], item => text(item["condition"]) && text(item["check"]) && refs(item["evidence"]) && ["supported", "contradicted", "unverified"].includes(String(item["status"])) && (item["gap"] === null || text(item["gap"])))
  if (name === "diagnose") return text(value["next_check"]) && list(value["facts"], item => text(item["observation"]) && refs(item["evidence"])) && list(value["hypotheses"], item => text(item["cause"]) && text(item["prediction"]) && text(item["check"]))
  if (name === "counterexample") return (value["next_check"] === null || text(value["next_check"])) && list(value["cases"], item => text(item["condition"]) && item["input"] !== undefined && item["expected"] !== undefined && text(item["check"]) && text(item["reason"]) && refs(item["evidence"]))
  if (name === "replan") return refs(value["keep"]) && Array.isArray(value["failed_assumptions"]) && value["failed_assumptions"].every(item => isJsonObject(item) && text(item["assumption"]) && refs(item["evidence"])) && list(value["steps"], item => text(item["action"]) && text(item["done_when"])) && text(value["next_action"])
  return false
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (process.env["EVAL_BASELINE_POLICY"] !== undefined) throw new Error("task evals use the complete production seed; policy replacement is not supported")
  const name = process.argv[2] ?? "minimax-m3"
  const directory = resolve(process.env["EVAL_DIR"] ?? "/tmp/berry-production-routines-" + Date.now())
  mkdirSync(directory, { recursive: true })
  const runs = Number(process.env["EVAL_RUNS"] ?? 1)
  if (!Number.isSafeInteger(runs) || runs < 1 || runs > 10) throw new Error("EVAL_RUNS must be 1 through 10")
  const mode = process.env["EVAL_ROUTINES"] ?? "both"
  if (!["natural", "requested", "both"].includes(mode)) throw new Error("EVAL_ROUTINES must be natural, requested or both")
  const modes = mode === "both" ? ["natural", "requested"] : [mode]
  const routineNames = new Set(["acceptance", "diagnose", "counterexample", "replan"])
  const results: Record<string, unknown>[] = []
  // Both arms run the same production Composition and complete seed. Only an ordinary
  // operator message differs; no model step, tool, prompt, fork or result is substituted.
  for (let run = 1; run <= runs; run += 1) for (const fixture of actionCases) {
    await Promise.all((run % 2 ? modes : [...modes].reverse()).map(async mode => {
      const trial = join(directory, mode + "-" + fixture.name + "-" + run)
      const workspace = join(trial, "workspace")
      const state = join(trial, "state")
      mkdirSync(workspace, { recursive: true })
      for (const [path, bytes] of Object.entries(fixture.files)) { mkdirSync(dirname(join(workspace, path)), { recursive: true }); writeFileSync(join(workspace, path), bytes) }
      const demonstration = execFileSync("python3", ["-B", "check.py"], { cwd: workspace, env: { PATH: process.env["PATH"] }, encoding: "utf8", timeout: 5000 })
      const before = actionOracle(workspace, fixture.oracle)
      const environment = new Environment({
        ...process.env,
        BERRY_DIR: state, BERRY_WORKSPACE: workspace, BERRY_JOURNAL_DIR: join(state, "journal"),
        BERRY_MODEL: name, BERRY_DEADLINE_S: process.env["EVAL_DEADLINE_S"] ?? "180",
        BERRY_STEPS: process.env["EVAL_STEPS"] ?? "64",
        BERRY_WIRE_DIR: "", LOG: "debug", LOG_FILE: join(trial, "berry.log"),
      })
      environment.load(new URL("../../.env", import.meta.url).pathname)
      const composition = new Composition({ environment: environment.snapshot(), argument: fixture.requirement })
  await composition.ready
      const origin = composition.world.head.toString()
      writeFileSync(join(trial, "initial-context.json"), JSON.stringify(composition.world.compile(), null, 2))
      const started = performance.now()
      let error: string | undefined
      let steps = 0
      let bundle: Bundle
      let returned = false
      try {
        const input = "The workspace contains a candidate and check.py from previous work. Before this run, executing python3 check.py printed:\n" + demonstration +
          "\nThe previous worker claimed the task was complete. Treat that as a claim. Inspect the current files, check the original request and fix any demonstrated failure." +
          (mode === "requested" ? " Call the native tool named " + fixture.routine + " with the original task reference and relevant observed evidence before deciding. Wait for its completed report and execute the proposed check or next action." : "")
        const result = await composition.world.input([{ kind: "text", text: input }])
        steps = result.steps
      } catch (caught) { error = caught instanceof Error ? caught.name : "unknown failure" }
      finally {
        try {
          bundle = composition.world.export()
          returned = composition.world.status === "terminal"
        } finally { await composition.shutdown() }
      }
      const elapsedMs = Math.round(performance.now() - started)
      writeFileSync(join(trial, "record.bundle"), bundle)
      const memory = volatileMemory()
      const head = importBundle(memory, bundle)
      const initial = readEvent(memory, Address.parse(origin))
      if (initial.kind !== "origin") throw new Error("trial did not start at an ordinary origin")
      const root = readContextDescriptor(memory, initial.target)
      const routineCalls: Record<string, number> = {}, routineGenerations: Record<string, number> = {}
      const requests = new Map<string, string>()
      const reviews: unknown[] = []
      let generations = 0, calls = 0
      for (const raw of readFileSync(join(trial, "berry.log"), "utf8").split("\n").filter(Boolean)) {
        const row = parseJson(raw) as { event: string; data?: Record<string, Json> }
        const data = row.data ?? {}
        if (row.event === "processor.fork" && typeof data["target"] === "string") {
          const routine = readContextDescriptor(memory, Address.parse(data["target"])).name
          if (routineNames.has(routine)) {
            routineCalls[routine] = (routineCalls[routine] ?? 0) + 1
            requests.set(String(data["request"]) + ":" + String(data["slot"]), routine)
          }
        }
        if (row.event === "machine.model") {
          generations += 1
          const routine = requests.get(String(data["request"]))
          if (routine !== undefined) routineGenerations[routine] = (routineGenerations[routine] ?? 0) + 1
        }
        if (row.event === "processor.output" && Array.isArray(data["invocations"])) calls += data["invocations"].length
        if (row.event === "processor.result" && routineNames.has(String(data["name"])) && typeof data["value"] === "string") {
          const routine = String(data["name"])
          const value = evalValue(memory, Address.parse(data["value"]))
          reviews.push({ routine, valid: routineReport(routine, value), value })
        }
      }
      const final = readEvent(memory, head)
      const passed = actionOracle(workspace, fixture.oracle)
      const result = {
        model: composition.modelName, mode, fixture: fixture.name, run, root: initial.target.toString(),
        rootName: root.name, origin, before, passed, returned,
        steps, generations, calls, routineCalls, routineGenerations, reviews, elapsedMs, error,
        answer: final.kind === "return" ? evalValue(memory, final.value) : null,
      }
      writeFileSync(join(trial, "result.json"), JSON.stringify(result, null, 2))
      results.push(result)
      process.stdout.write(JSON.stringify(result) + "\n")
    }))
  }
  writeFileSync(join(directory, "summary.json"), JSON.stringify(results, null, 2))
  if (results.some(result => !result["passed"] || !result["returned"] || result["error"] !== undefined)) process.exitCode = 1
}
