import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import type { Address } from "../../machine/history/address.ts"
import { Budget } from "../../machine/runner/budget.ts"
import type { Root } from "../../machine/runner/runner.ts"
import { Permissions } from "../../machine/runner/permissions.ts"
import type { Handler } from "../../machine/runner/ports.ts"
import { Endpoint } from "../../machine/components/endpoint.ts"
import { textBlock } from "../../machine/components/tool.ts"
import { Registry } from "../../machine/components/registry.ts"
import { parseAssembly, parseBundle, type ModelDeclaration } from "../../machine/assembly/declaration.ts"
import { install } from "../../routines/install.ts"
import { parseRoutine } from "../../routines/parse.ts"
import type { Routine } from "../../routines/routine.ts"
import { openrouterGenerator } from "../../adapters/openrouter/endpoint.ts"

export type Environment = { readonly [name: string]: string | undefined }

type Adapter = (model: ModelDeclaration, env: Environment, fetch?: typeof globalThis.fetch) => Handler

/** The adapters this client has, by provider and by the model class each serves. */
const PROVIDERS: { readonly [provider: string]: { readonly [modelClass: string]: Adapter } } = {
  openrouter: { generator: (model, env, fetch) => openrouterGenerator(model.wire, model.settings, env, fetch) },
}

/** Assembles a machine from its declaration: the models it binds, the routines of its bundles, and the root
 * session a person talks to. Secrets come from `env` and reach only the adapters that need them. */
export const compose = (options: Readonly<{ repo: string; assembly: string; env: Environment; fetch?: typeof globalThis.fetch }>): Readonly<{ registry: Registry; root: Root }> => {
  const assembly = parseAssembly(readFileSync(join(options.repo, "assemblies", options.assembly, "assembly.yaml"), "utf8"), `assemblies/${options.assembly}/assembly.yaml`)
  const registry = new Registry()
  const models = new Map<string, Readonly<{ address: Address; class: string }>>()
  for (const [label, model] of assembly.models) {
    const adapter = PROVIDERS[model.provider]?.[model.class]
    if (adapter === undefined) throw new Error(`model ${label} is a ${model.class} from ${model.provider}, which this client has no adapter for`)
    models.set(label, { address: registry.addModel(new Endpoint({ class: model.class, provider: model.provider, wire: model.wire }), adapter(model, options.env, options.fetch)), class: model.class })
  }
  const routines = assembly.bundles.flatMap(bundle => {
    const folder = join(options.repo, "bundles", bundle)
    const manifest = parseBundle(readFileSync(join(folder, "bundle.md"), "utf8"), `bundles/${bundle}/bundle.md`)
    if (manifest.name !== bundle) throw new Error(`bundles/${bundle}/bundle.md names bundle ${manifest.name}`)
    const dir = join(folder, "routines")
    return readdirSync(dir).filter(file => file.endsWith(".md")).sort().map(file => parseRoutine(readFileSync(join(dir, file), "utf8"), `bundles/${bundle}/routines/${file}`))
  })
  // A routine runs on a model of the class its frontmatter names. It selects one by its tier label; saying nothing
  // selects the model labelled default, or else the only model of that class. Anything else is refused honestly,
  // never met by another model in silence.
  const bind = (routine: Routine): Address => {
    const need = routine.model.class
    const select = (routine.model.select ?? {}) as { readonly [key: string]: unknown }
    const other = Object.keys(select).find(key => key !== "tier")
    if (other !== undefined) throw new Error(`routine ${routine.tool.name} selects by ${other}, which this assembly cannot satisfy`)
    const ofClass = [...models].filter(([, model]) => model.class === need)
    const label = typeof select["tier"] === "string" ? select["tier"]
      : models.get("default")?.class === need ? "default"
      : ofClass.length === 1 ? ofClass[0]![0] : undefined
    const model = label === undefined ? undefined : models.get(label)
    if (model === undefined) throw new Error(`routine ${routine.tool.name} needs a ${need}${label === undefined ? "" : ` labelled ${label}`}, which this assembly does not bind`)
    if (model.class !== need) throw new Error(`routine ${routine.tool.name} needs a ${need}, and model ${label} is a ${model.class}`)
    return model.address
  }
  const owners = install(registry, { routines, tools: [], model: bind })
  const root = routines.find(routine => routine.tool.name === assembly.root)
  if (root === undefined) throw new Error(`the root routine ${assembly.root} is in none of the bundles`)
  const argument = textBlock("")
  return {
    registry,
    root: { owner: root.tool.address, argument: argument.address, permissions: new Permissions(owners.get(assembly.root)!.wants), budget: new Budget(assembly.budget), blocks: [...registry.blocks(), argument] },
  }
}
