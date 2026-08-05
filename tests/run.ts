/**
 * The witness suite, one file per organ of the machine, run in sequence
 * in one process — the way the old monolith ran. Each file is
 * self-contained (its own temp home, its own tapes) and runs standalone
 * too: `node tests/<name>.ts`. A failure throws and the run dies loud.
 */
const suites = [
  'machine-life',
  'birth',
  'gestures',
  'secrets',
  'mail',
  'delivery',
  'view',
  'runs',
  'resume',
  'proof',
  'peripheral',
  'display',
  'recall',
  'voice',
  'provider',
  'hygiene',
]

const t0 = Date.now()
for (const name of suites) {
  const t = Date.now()
  await import(`./${name}.ts`)
  console.log(`${name}: ok (${Date.now() - t}ms)`)
}
console.log(`witnesses: ok (${suites.length} suites in ${Date.now() - t0}ms)`)
