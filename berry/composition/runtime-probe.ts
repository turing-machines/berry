import { RuntimeCompatibility } from "./runtime-compatibility.ts"

// An installed package's read-only entrypoint, shared by Desktop and fleet hosts.
// Hosts execute it with Node's filesystem permission boundary and a wall limit.
try {
  const directory = process.argv[2]
  if (!directory || process.argv.length !== 3) throw new Error("Pass exactly one machine state directory")
  process.stdout.write(JSON.stringify({ version: 1, compatible: true, ...new RuntimeCompatibility(directory).inspect() }) + "\n")
} catch {
  process.stdout.write(JSON.stringify({ version: 1, compatible: false }) + "\n")
  process.exitCode = 1
}
