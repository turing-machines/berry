import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import type { Address } from "../../machine/history/address.ts"
import { Budget } from "../../machine/control/budget.ts"
import type { Root } from "../../machine/control/control.ts"
import { Permissions } from "../../machine/control/permissions.ts"
import type { Executor } from "../../machine/control/ports.ts"
import { Endpoint } from "../../machine/components/endpoint.ts"
import { textBlock } from "../../machine/components/tool.ts"
import { Registry } from "../../machine/components/registry.ts"
import { parseAssembly, parseBundle, type ModelDeclaration } from "../../machine/assembly/declaration.ts"
import { install } from "../../routines/install.ts"
import { parseRoutine } from "../../routines/parse.ts"
import type { Routine } from "../../routines/routine.ts"
import { openrouterGenerator } from "../../adapters/openrouter/endpoint.ts"

export type Environment = { readonly [name: string]: string | undefined }

/** The providers this app can bind a model to, by the name an assembly uses. */
const PROVIDERS: { readonly [name: string]: (model: ModelDeclaration, env: Environment, fetch?: typeof globalThis.fetch) => Executor } = {
  openrouter: (model, env, fetch) => openrouterGenerator(model.wire, model.settings, env, fetch),
}

/** Assembles an agent from its declaration: the models it binds, the routines of its bundles, and the root
 * session a person talks to. Secrets come from `env` and reach only the adapters that need them. */
export const compose = (options: Readonly<{ repo: string; agent: string; env: Environment; fetch?: typeof globalThis.fetch }>): Readonly<{ registry: Registry; root: Root }> => {
  const assembly = parseAssembly(readFileSync(join(options.repo, "agents", options.agent, "assembly.yaml"), "utf8"), `agents/${options.agent}/assembly.yaml`)
  const registry = new Registry()
  const models = new Map<string, Address>()
  for (const [label, model] of assembly.models) {
    const provider = PROVIDERS[model.provider]
    if (provider === undefined) throw new Error(`model ${label} names provider ${model.provider}, which this app has no adapter for`)
    models.set(label, registry.addModel(new Endpoint({ class: "generator", provider: model.provider, wire: model.wire }), provider(model, options.env, options.fetch)))
  }
  const routines = assembly.bundles.flatMap(bundle => {
    const folder = join(options.repo, "bundles", bundle)
    const manifest = parseBundle(readFileSync(join(folder, "bundle.md"), "utf8"), `bundles/${bundle}/bundle.md`)
    if (manifest.name !== bundle) throw new Error(`bundles/${bundle}/bundle.md names bundle ${manifest.name}`)
    const dir = join(folder, "routines")
    return readdirSync(dir).filter(file => file.endsWith(".md")).sort().map(file => parseRoutine(readFileSync(join(dir, file), "utf8"), `bundles/${bundle}/routines/${file}`))
  })
  // A routine selects a model by its tier label; saying nothing selects the default. Anything else is refused
  // honestly, never met by another model in silence.
  const bind = (routine: Routine): Address => {
    const select = (routine.model.select ?? {}) as { readonly [key: string]: unknown }
    const other = Object.keys(select).find(key => key !== "tier")
    if (other !== undefined) throw new Error(`routine ${routine.tool.name} selects by ${other}, which this assembly cannot satisfy`)
    const label = select["tier"] ?? "default"
    const model = typeof label === "string" ? models.get(label) : undefined
    if (model === undefined) throw new Error(`routine ${routine.tool.name} selects model ${String(label)}, which this assembly does not bind`)
    return model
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
