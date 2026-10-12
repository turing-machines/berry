import type {Api, PendingAgent} from '../../shared/api.ts'

type SetupApi = Pick<Api, 'installations' | 'inspectBundle' | 'prepare' | 'reviewInstallation'>
export type PendingSetup = Readonly<{
  selection: Awaited<ReturnType<Api['installations']>>[number]
  inspection: Awaited<ReturnType<Api['inspectBundle']>>
  prepared?: Awaited<ReturnType<Api['prepare']>>
  review?: Awaited<ReturnType<Api['reviewInstallation']>>
}>

// This is a presentation proposal, not a second installation owner. Inspection
// resolves only the original pending package under the current machine ceiling.
export async function reviewPendingAgent(api: SetupApi, pending: Pick<PendingAgent, 'installation' | 'version'>, signal: AbortSignal): Promise<PendingSetup> {
  const selection = (await api.installations(signal)).find(item => item.id === pending.installation)
  if (!selection?.root || selection.preparation || selection.version !== pending.version)
    throw new Error('This agent’s selection changed. Refresh the agent list before reviewing its setup.')
  const inspection = await api.inspectBundle(selection.root, signal, selection.connections)
  if (inspection.root !== selection.root) throw new Error('The inspected package does not match this agent’s selection.')
  const required = inspection.permissions.filter(item => !item.optional)
  if (inspection.problems.length || required.some(item => !item.available)) return {selection, inspection}
  const permissions = [...new Set(required.map(item => item.id))].sort()
  const prepared = await api.prepare(selection.root, permissions, signal, selection.connections)
  if (prepared.installation.package?.$ref !== selection.root
    || JSON.stringify([...prepared.installation.permissions].sort()) !== JSON.stringify(permissions))
    throw new Error('The preparation does not match the package and access reviewed for this agent.')
  if (!prepared.available) return {selection, inspection, prepared}
  const review = await api.reviewInstallation(selection.id, selection.version, prepared.root, signal)
  if (review.selection.root !== selection.root || review.selection.preparation !== prepared.root)
    throw new Error('The selection review does not match this agent’s preparation.')
  return {selection, inspection, prepared, review}
}

// After an uncertain write, read the authoritative selection. Never replay the
// write or infer success merely because the old request is still pending.
export async function pendingAgentSetupStatus(api: Pick<Api, 'installations'>, proposal: PendingSetup, signal: AbortSignal): Promise<'selected' | 'pending' | 'changed'> {
  const selected = (await api.installations(signal)).find(item => item.id === proposal.selection.id)
  if (selected?.root === proposal.selection.root && proposal.prepared && selected.preparation === proposal.prepared.root) return 'selected'
  if (selected?.version === proposal.selection.version && selected.root === proposal.selection.root && !selected.preparation) return 'pending'
  return 'changed'
}
