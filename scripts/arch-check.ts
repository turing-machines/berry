import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, relative, resolve } from 'node:path'
import { API } from 'typescript/unstable/sync'
import * as ts from 'typescript/unstable/ast'
import {authoredManifests, architectureRoots as roots, architectureConfigurations, architectureSources, standaloneProject} from './architecture-sources.ts'
import {clientPresentation} from './source-files.ts'

const root = process.cwd()
const repositoryPath = (path: string) => relative(root, path).replaceAll('\\', '/')
const graph = new Map<string, string[]>()
const wireProtocol = 'server/protocol.ts'
const uiContracts = new Set(['host/ui/publication.ts', 'host/ui/surface.ts', 'host/ui/content.ts', 'host/ui/runtime-ref.ts', 'host/ui/destination.ts',
  'host/ui/agent-welcome.ts', 'host/ui/icon.ts', 'host/ui/forms.ts', 'host/ui/workspace-reference.ts'])
const pureUtilities = new Set(['utils/json-schema.ts', 'utils/json-text.ts', 'utils/cli-options.ts', 'utils/object.ts', 'utils/string.ts', 'utils/media-type.ts', 'utils/file-format.ts', 'utils/file-reader.ts', 'utils/surface.ts',
  'utils/base64.ts', 'utils/error.ts', 'utils/utf8.ts', 'utils/markdown.ts', 'utils/log.ts', 'utils/deadlines.ts', 'utils/pcm.ts', 'utils/semaphore.ts', 'utils/node-arguments.ts', 'utils/json-lines.ts', 'utils/directory-name.ts',
  'utils/decimal.ts', 'utils/lexical.ts', 'utils/schema-document.ts', 'utils/schema-diagnostic.ts', 'utils/pagination.ts',
  'utils/secret-name.ts', 'utils/money.ts', 'utils/bytes.ts', 'utils/email.ts',
  'utils/promise.ts', 'utils/date.ts', 'utils/uuid.ts', 'utils/workspace-patch.ts'])
const runtimeCore = (path: string) => path.startsWith('runtime/')

const clientSource = (path: string) => clientPresentation(path)
  || ['cli/', 'sdk/', 'agents/', 'berry-ui/renderers/'].some(prefix => path.startsWith(prefix))
const agentTerminalUI = (path: string) => /^agents\/[^/]+\/ui\/[^/]+\.mjs$/.test(path)

function allowed(from: string, to: string): boolean {
  if (from === 'server/model-settings.ts') return to === 'runtime/models/kind.ts' || to === 'runtime/memory/value.ts'
  if (to === 'server/model-settings.ts') return from.startsWith('host/') || ['sdk/client/management.ts', 'cli/runtime-target.ts', 'server/provider-connections.ts'].includes(from)
  if (to === 'server/provider-connections.ts') return ['sdk/client/management.ts', 'host/runtime-server.ts', 'host/provider-connections.ts'].includes(from)
  if (from === 'adapters/models/openai/sign-in.ts') return ['node:crypto', 'jose', 'adapters/models/openai/loopback-login.ts', 'adapters/clock/delay.ts', 'adapters/http/bounded-response.ts', 'adapters/models/openai/client.ts'].includes(to)
  if (from === 'adapters/models/openai/client.ts') return ['openai', 'adapters/http/bounded-response.ts'].includes(to)
  if (from === 'adapters/models/openai/provider.ts') return ['adapters/models/openai/client.ts', 'adapters/models/model.ts', 'adapters/http/bounded-response.ts', 'utils/object.ts', 'adapters/models/embedding.ts', 'adapters/models/openai/generation.ts', 'runtime/models/effort.ts'].includes(to)
  if (from === 'adapters/models/openai/generation.ts' && (to.startsWith('openai/') || ['openai', 'adapters/models/openai/content.ts', 'adapters/models/openai/parameters.ts', 'adapters/models/openai/responses.ts'].includes(to))) return true
  if (from === 'adapters/models/openai/responses.ts') return ['node:crypto', 'openai/resources/responses/responses',
    'adapters/websocket/duplex.ts', 'adapters/models/openai/client.ts', 'runtime/control/executor.ts', 'runtime/models/generation.ts',
    'runtime/memory/value.ts', 'utils/log.ts', 'utils/object.ts'].includes(to)
  if (/^(packages|agents)\//.test(to) && !/^(packages|agents)\//.test(from)) return false
  if (from === 'adapters/models/openai/loopback-login.ts') return to === 'node:crypto' || to === 'node:http'
  if (from === 'host/project-runtime.ts' && to === 'sdk/client/connection.ts') return true
  if (to === 'adapters/process/reply-deadline.ts') return from === 'adapters/process/worker.ts' || from === 'adapters/storage/sqlite.ts'
  if (to === 'runtime/models/kind.ts') return ['adapters/runners/contract.ts', 'runtime/control/call/telemetry.ts', 'runtime/control/session/session.ts', 'runtime/control/session/model-slots.ts'].includes(from) || allowed(from, 'runtime/models/requirement.ts')
  if (to === 'runtime/models/effort.ts') return from === 'runtime/control/call/telemetry.ts' || from.startsWith('adapters/models/')
  if (to === 'runtime/config.ts') return ['runtime/context/compaction.ts', 'runtime/control/control.ts', 'runtime/control/session/session.ts', 'host/runtime-configuration.ts',
    'runtime/control/call/call.ts', 'runtime/control/executor.ts',
    'runtime/control/session/checkpoint.ts', 'host/execution-limits.ts', 'host/host-configuration.ts', 'host/runtime-host.ts'].includes(from)
  // Products use a Host. The SDK exports only the scoped embedding API.
  if (to === 'runtime/runtime.ts') return from === 'host/host.ts' || from === 'sdk/node/runtime.ts'
  // Only execution owners hold a live Call. Other consumers use records or handles.
  if (to === 'runtime/control/call/call.ts') return from.startsWith('runtime/control/session/')
    || from.startsWith('runtime/control/call/') || from === 'runtime/control/thread.ts' || from === 'runtime/control/control.ts'
  // A provider can reserve funding and report terminal usage without acquiring the payer's store or pricing policy.
  if (from === 'adapters/models/funding.ts') return to === 'runtime/memory/value.ts'
  if (to === 'adapters/models/funding.ts') return ['adapters/models/openrouter/generation.ts', 'adapters/models/openrouter/classification.ts',
    'adapters/models/anthropic/generation.ts', 'adapters/models/openai/generation.ts', 'adapters/models/gemini/generation.ts', 'adapters/models/embedding.ts',
    'adapters/models/openrouter/failure.ts', 'adapters/models/provider.ts', 'adapters/models/model.ts',
    'adapters/models/gemini-media/binding.ts', 'host/models.ts', 'host/local-models.ts'].includes(from)
  if (from === 'adapters/models/gemini-media/binding.ts' && ['runtime/control/executor.ts', 'runtime/control/outcome.ts', 'runtime/linking/binding.ts', 'runtime/memory/reference.ts'].includes(to)) return true
  if (from === 'adapters/models/gemini-media/output.ts' && ['runtime/control/executor.ts', 'runtime/control/outcome.ts'].includes(to)) return true
  if (from === 'adapters/models/tei/resource.ts' && ['host/models.ts', 'adapters/models/model.ts',
    'runtime/models/embedding.ts', 'runtime/models/usage.ts', 'runtime/control/executor.ts', 'runtime/memory/content.ts',
    'runtime/memory/value.ts', 'adapters/models/access.ts'].includes(to)) return true
  if (to === 'adapters/resource.ts' && ['adapters/workspace/workspace.ts', 'adapters/mcp/resource.ts',
    'adapters/mail/mailbox.ts', 'adapters/realtime-audio/audio.ts', 'adapters/models/gemini-live/resource.ts'].includes(from)) return true
  if (to === 'adapters/models/connection.ts') return ['adapters/models/model.ts', 'server/provider-connections.ts'].includes(from)
  if (to === 'adapters/models/model.ts' && ['adapters/models/provider.ts', 'adapters/models/model-server/transcription.ts',
    'adapters/models/openrouter/provider.ts', 'host/models.ts', 'host/local-models.ts'].includes(from)) return true
  // The client selects and configures its local host. Execution uses the scoped client.
  if (from === 'cli/evaluation.ts' && to === 'host/local-models.ts') return true
  if (from === 'cli/models.ts' && ['host/local-models.ts', 'host/models.ts'].includes(to)) return true
  if (['cli/main.ts', 'cli/runtime-selection.ts', 'cli/runtime-target.ts'].includes(from) && to === 'host/project-runtime.ts') return true
  if (from === 'cli/runtime-selection.ts' && to === 'host/operator-directory.ts') return true
  if (from === 'cli/output.ts' && to === 'runtime/linking/invalid-call-input.ts') return true
  if (from === 'adapters/runners/protocol.ts' && to === 'adapters/secrets/environment.ts') return true
  if (from.startsWith('adapters/runners/')) return to.startsWith('adapters/runners/') || to.startsWith('node:')
    || ['adapters/process/executable.ts', 'runtime/control/executor.ts', 'runtime/control/call/suspension.ts',
      'runtime/control/outcome.ts', 'runtime/linking/contract.ts', 'runtime/memory/value.ts'].includes(to)
    || from === 'adapters/runners/md-v1.ts' && ['yaml', 'utils/object.ts', 'runtime/control/call/telemetry.ts',
      'runtime/routines/spec.ts', 'runtime/routines/generation.ts', 'runtime/routines/classification.ts'].includes(to)
  if (from === 'adapters/workspace/retained-files.ts' && to === 'adapters/files/archive.ts') return true
  if (from === 'cli/local-process.ts' && to === 'host/models.ts') return true
  if (from === 'cli/local-endpoint.ts' && ['adapters/storage/sqlite-lease.ts', 'adapters/storage/sqlite-inspection.ts', 'adapters/storage/sqlite-runtime.ts',
    'host/operator-directory.ts', 'host/inspect-runtime-state.ts'].includes(to)) return true
  if (['cli/models.ts', 'cli/runtime-target.ts', 'cli/source.ts'].includes(from) && to === 'runtime/models/requirement.ts') return true
  if (from === 'cli/runtime-target.ts' && ['host/operator-credentials.ts', 'host/local-models.ts', 'host/models.ts', 'host/package-manifest.ts', 'host/local-runtime.ts'].includes(to)) return true
  if (from === 'cli/source.ts' && ['host/local-runtime.ts', 'host/package-manifest.ts', 'host/package-store.ts'].includes(to)) return true
  if (from === 'cli/runtime.ts' && ['host/ui/publication.ts', 'host/package-manifest.ts'].includes(to)) return true
  if (from === 'cli/local-server.ts' && (to.startsWith('host/') || ['server/admission.ts', 'server/request.ts', 'server/listener.ts', 'server/stdio.ts',
    'adapters/audio/platform.ts', 'adapters/realtime-audio/audio.ts', 'adapters/clock/system.ts', 'adapters/files/physical-path.ts', 'adapters/workspace/workspace.ts',
    'adapters/computer/command.ts', 'adapters/mail/facilities.ts',
    'server/http.ts', 'adapters/storage/sqlite-client.ts',
    'runtime/history/history.ts', 'runtime/history/store.ts', 'runtime/control/session/session.ts', 'runtime/control/session-catalog.ts'].includes(to))) return true
  if (from === 'sdk/client/session-control.ts') return ['runtime/control/client.ts', 'runtime/control/session/activity.ts',
    'runtime/control/session-page.ts', 'adapters/http/problem.ts'].includes(to)
  if (['cli/terminal-display.ts', 'cli/terminal-view.ts'].includes(from) && to === 'adapters/process/contract.ts') return true
  if (['cli/terminal-display.ts', 'sdk/terminal/screen.ts'].includes(from) && to === 'adapters/terminal/background.ts') return true
  if (['cli/terminal-view.ts', 'sdk/terminal/resource.ts'].includes(from) && to === 'adapters/terminal/keys.ts') return true
  if (['cli/local-server.ts', 'cli/terminal-view.ts', 'cli/runtime-target.ts'].includes(from) && to === 'server/routes.ts') return true
  if (from.startsWith('cli/') && to.startsWith('host/') && to !== 'host/build.ts') return false
  if (['adapters/models/openrouter/provider.ts', 'adapters/models/anthropic/provider.ts', 'adapters/models/openai/provider.ts', 'adapters/models/gemini/provider.ts'].includes(from)
    && to === 'host/models.ts') return true
  // Assembly points inward;
  // linking may name the executor contract, but never load execution owners.
  if (from.startsWith('runtime/')) {
    if (from === 'runtime/config.ts') return ['runtime/linking/contract.ts', 'runtime/memory/value.ts'].includes(to)
    if (to === 'utils/promise.ts') return ['runtime/history/history.ts', 'runtime/memory/file.ts', 'runtime/memory/attachment.ts', 'runtime/control/call/port-window.ts', 'runtime/control/session/output.ts', 'runtime/control/session-catalog.ts', 'runtime/control/resident-sessions.ts', 'runtime/control/call/call.ts'].includes(from) || from.startsWith('runtime/observations/')
    if (to === 'utils/base64.ts') return from === 'runtime/models/transcription.ts'
    if (to === 'utils/utf8.ts') return from === 'runtime/memory/value.ts' || from === 'runtime/context/page.ts'
    // The host supplies the shared observation contract.
    if (to === 'utils/log.ts') return from === 'runtime/runtime.ts' || ['control', 'history', 'memory', 'linking'].some(subsystem => from.startsWith(`runtime/${subsystem}/`))
    if (to === 'utils/object.ts') return ['runtime/budgets/token-budget.ts', 'runtime/control/control.ts', 'runtime/control/call/call.ts', 'runtime/control/call/events.ts', 'runtime/control/call/child-access.ts', 'runtime/control/call/record.ts', 'runtime/control/outcome.ts', 'runtime/control/call/notices.ts', 'runtime/control/call/telemetry.ts', 'runtime/control/session/checkpoint.ts', 'runtime/control/session/output.ts', 'runtime/control/session/summary.ts', 'runtime/control/session/model-slots.ts', 'runtime/control/session/session.ts', 'runtime/control/thread.ts', 'runtime/control/call/suspension.ts', 'runtime/control/access.ts'].includes(from)
      || ['memory', 'models', 'linking', 'observations', 'context', 'routines'].some(subsystem => from.startsWith(`runtime/${subsystem}/`))
    if (to === 'utils/schema-document.ts') return from === 'runtime/linking/contract.ts'
    if (to === 'utils/schema-diagnostic.ts') return from === 'runtime/models/turn-observation.ts'
    if (from === 'runtime/runtime.ts' || from === 'runtime/native-operations.ts') return to === 'runtime/context/read.ts'
      || to.startsWith('runtime/') && !['routines', 'context', 'models'].some(subsystem => to.startsWith(`runtime/${subsystem}/`))
    if (to.startsWith(`runtime/${from.split('/')[1]}/`)) return true
    if (from.startsWith('runtime/observations/')) return ['runtime/control/thread.ts', 'runtime/control/call/record.ts', 'runtime/control/call/events.ts', 'runtime/control/call/id.ts', 'runtime/control/session/checkpoint.ts', 'runtime/control/history-page.ts', 'runtime/control/history-entry.ts',
      'runtime/control/session-catalog.ts', 'runtime/control/history-search.ts', 'runtime/control/outcome.ts', 'runtime/control/observation-refused.ts', 'runtime/history/history-expired.ts', 'runtime/history/history.ts', 'runtime/history/store.ts',
      'runtime/linking/linkage.ts', 'runtime/linking/contract.ts', 'runtime/memory/content.ts', 'runtime/memory/reference.ts', 'runtime/memory/value.ts', 'runtime/memory/file.ts',
      'runtime/models/generation.ts', 'runtime/models/generation-result.ts', 'runtime/models/turn-observation.ts', 'runtime/models/turn-refs.ts'].includes(to)
    if (from === 'runtime/budgets/token-budget.ts' && to === 'runtime/models/usage.ts') return true
    if (from.startsWith('runtime/control/')) return ['memory', 'time', 'permissions', 'linking', 'io', 'scheduler', 'budgets', 'history']
      .some(subsystem => to.startsWith(`runtime/${subsystem}/`))
      || (from === 'runtime/control/session/branch.ts' && to === 'runtime/models/turn-refs.ts')
      || (['runtime/control/call/events.ts', 'runtime/control/call/record.ts', 'runtime/control/session/checkpoint.ts', 'runtime/control/session/model-slots.ts'].includes(from)
        && ['runtime/models/config.ts', 'runtime/models/generation.ts', 'runtime/models/generation-result.ts', 'runtime/models/turn-observation.ts', 'runtime/models/turn-refs.ts'].includes(to))
    if (from.startsWith('runtime/linking/')) return ['memory', 'time'].some(subsystem => to.startsWith(`runtime/${subsystem}/`))
      || ['runtime/control/executor.ts', 'runtime/history/name.ts'].includes(to)
    if (from.startsWith('runtime/permissions/') || from.startsWith('runtime/io/')) return to.startsWith('runtime/memory/')
    if (from.startsWith('runtime/scheduler/')) return to.startsWith('runtime/time/')
    if (from === 'adapters/audio/microphone-contract.ts') return to === 'runtime/control/executor.ts'
    if (from === 'adapters/models/model.ts') return ['runtime/models/requirement.ts', 'runtime/models/embedding.ts', 'runtime/models/transcription.ts', 'runtime/linking/binding.ts',
      'runtime/memory/content.ts'].includes(to)
    if (['adapters/resource.ts', 'adapters/audio/device.ts'].includes(from)) return to === 'runtime/memory/value.ts'
    if (from === 'adapters/secrets/secret-store.ts') return to === 'runtime/memory/content.ts'
    if (from.startsWith('runtime/history/')) return to.startsWith('runtime/memory/')
    if (from.startsWith('runtime/routines/')) return ['context', 'models'].some(subsystem => to.startsWith(`runtime/${subsystem}/`))
      || ['runtime/control/executor.ts', 'runtime/control/outcome.ts', 'runtime/io/message.ts', 'runtime/linking/contract.ts',
        'runtime/linking/invalid-call-input.ts', 'runtime/memory/content.ts', 'runtime/memory/value.ts'].includes(to)
    if (from.startsWith('runtime/context/')) return ['memory', 'linking', 'models'].some(subsystem => to.startsWith(`runtime/${subsystem}/`))
      || ['runtime/control/executor.ts', 'runtime/control/outcome.ts'].includes(to)
    if (from.startsWith('runtime/models/')) return ['memory', 'linking'].some(subsystem => to.startsWith(`runtime/${subsystem}/`))
      || to === 'runtime/control/outcome.ts'
    return ['runtime/memory/content.ts', 'runtime/memory/file.ts'].includes(from) && to === 'node:crypto'
  }
  // Supplied process and description contracts are leaves. A caller depends on
  // their vocabulary without acquiring an implementation or engine ownership.
  if (from === 'adapters/process/contract.ts') return to === 'runtime/memory/value.ts'
  if (to === 'adapters/process/contract.ts')
    return from.startsWith('adapters/') || from === 'berry-ui/host/terminal.ts'
  if (to === 'adapters/resource.ts')
    return ['adapters/', 'host/', 'server/'].some(prefix => from.startsWith(prefix))
  if (from === 'adapters/models/openrouter/transcription.ts' && to === 'runtime/models/transcription.ts') return true
  if (from === 'adapters/content/session-result.ts') return ['adapters/http/problem.ts', 'runtime/control/outcome.ts', 'runtime/control/call/notices.ts', 'utils/object.ts'].includes(to)
  // Wire parts and annotations contain passive data shared by hosts, providers and clients.
  if (from.startsWith('adapters/content/')) return to.startsWith('adapters/content/') || to.startsWith('utils/') || to.startsWith('runtime/memory/')
  if (to.startsWith('adapters/content/')) return clientSource(from) || ['adapters/', 'host/', 'server/', 'berry-ui/host/'].some(prefix => from.startsWith(prefix))
  if (to === 'adapters/http/bounded-response.ts') return from === 'sdk/client/management.ts' || from.startsWith('adapters/models/')
  if (from === 'adapters/mcp/resource.ts' && ['adapters/http/retry-after.ts', 'adapters/http/transport-code.ts'].includes(to)) return true
  if (to === 'adapters/models/openrouter/failure.ts') return from === 'adapters/models/embedding.ts' || ['generation', 'completion', 'classification', 'transcription']
    .some(name => from === 'adapters/models/openrouter/' + name + '.ts')
  if (from === 'adapters/models/openrouter/failure.ts') return ['openai', 'adapters/http/transport-code.ts', 'adapters/models/openrouter/admission.ts',
    'adapters/models/provider-refusal.ts', 'adapters/models/generation-response-error.ts', 'runtime/models/generation-result.ts', 'utils/log.ts', 'utils/object.ts'].includes(to)
  if (to === 'adapters/models/provider-refusal.ts') return from === 'adapters/models/embedding.ts' || ['anthropic', 'openai', 'gemini'].some(provider => from === 'adapters/models/' + provider + '/generation.ts')
  if (from === 'adapters/models/provider-refusal.ts') return ['utils/object.ts', 'utils/log.ts', 'adapters/http/retry-after.ts', 'adapters/http/transport-code.ts',
    'runtime/control/outcome.ts', 'runtime/control/executor.ts', 'runtime/models/generation-result.ts'].includes(to)
  if (['anthropic', 'openai', 'gemini', 'openrouter'].some(provider => from === 'adapters/models/' + provider + '/generation.ts')
    && to === 'adapters/models/generation-contract.ts') return true
  if (from === 'adapters/models/generation-contract.ts') return ['runtime/linking/contract.ts', 'runtime/linking/invalid-call-input.ts', 'runtime/memory/value.ts', 'runtime/memory/file.ts',
    'runtime/models/generation.ts', 'runtime/models/generation-result.ts', 'runtime/models/usage.ts', 'utils/object.ts', 'utils/schema-document.ts',
    'adapters/models/media-representation-error.ts', 'utils/log.ts'].includes(to)
  if (from === 'adapters/models/access.ts') return ['runtime/linking/contract.ts', 'runtime/memory/content.ts'].includes(to)
  if (to === 'adapters/models/generation-response-error.ts') return from.startsWith('adapters/models/')
  if (from === 'adapters/models/generation-output.ts') return ['runtime/linking/contract.ts', 'runtime/memory/value.ts',
    'runtime/models/generation-result.ts', 'utils/object.ts', 'utils/json-text.ts'].includes(to)
  if (from === 'adapters/models/model-functions.ts') return ['runtime/linking/contract.ts', 'runtime/memory/value.ts', 'runtime/models/tool-result.ts', 'utils/json-schema.ts', 'utils/json-text.ts', 'utils/object.ts'].includes(to)
  if (from === 'adapters/models/generation-prefix.ts' && ['adapters/models/model-functions.ts', 'adapters/models/generation-contract.ts'].includes(to)) return true
  if (from.startsWith('adapters/models/gemini-live/') && to === 'adapters/models/model-functions.ts') return true
  if (['adapters/models/model-functions.ts', 'adapters/models/generation-prefix.ts', 'adapters/models/generation-output.ts'].includes(to)) return ['adapters/models/anthropic/generation.ts', 'adapters/models/openai/generation.ts', 'adapters/models/gemini/generation.ts', 'adapters/models/openrouter/chat.ts', 'adapters/models/openrouter/generation.ts'].includes(from)
  if (from === 'host/facilities.ts' && ['adapters/web/reads.ts', 'adapters/web/transfers.ts', 'adapters/mcp/discovery.ts', 'adapters/http/client.ts'].includes(to)) return true
  if (from.startsWith('adapters/web/') && to === 'adapters/http/web-url.ts') return true
  if (to === 'utils/log.ts' && ['adapters/web/request-executor.ts', 'adapters/web/reads.ts', 'adapters/web/transfers.ts'].includes(from)) return true
  if (['adapters/web/reads.ts', 'adapters/web/transfers.ts'].includes(from) && to === 'adapters/web/request-executor.ts') return true
  if (from === 'adapters/web/request-executor.ts') return ['runtime/control/executor.ts', 'runtime/control/outcome.ts', 'runtime/memory/file.ts', 'runtime/permissions/permissions.ts', 'adapters/http/client.ts'].includes(to)
  if (from === 'adapters/web/reads.ts') return ['runtime/control/outcome.ts', 'runtime/linking/binding.ts', 'runtime/linking/contract.ts',
    'runtime/memory/content.ts', 'runtime/memory/value.ts', 'adapters/web/html.ts', 'adapters/web/link-previews.ts', 'adapters/web/search.ts',
    'adapters/http/client.ts', 'adapters/http/html.ts', 'adapters/http/transport-code.ts', 'adapters/clock/delay.ts'].includes(to)
  if (from === 'adapters/web/transfers.ts') return ['runtime/memory/file.ts', 'node:crypto', 'adapters/http/client.ts', 'adapters/web/html.ts',
    'runtime/control/outcome.ts', 'runtime/linking/binding.ts', 'runtime/linking/contract.ts',
    'runtime/memory/content.ts', 'runtime/memory/reference.ts'].includes(to)
  if (from === 'host/facilities.ts' && to === 'adapters/ffmpeg/probe.ts') return true
  if (from === 'adapters/ffmpeg/probe.ts') return to === 'adapters/ffmpeg/package.json' || to === '@ffprobe-installer/ffprobe' || to.startsWith('node:') || ['runtime/control/executor.ts', 'runtime/control/outcome.ts',
    'runtime/linking/binding.ts', 'runtime/linking/contract.ts', 'runtime/memory/content.ts', 'runtime/memory/reference.ts', 'runtime/memory/value.ts', 'utils/log.ts'].includes(to)
  if (from === 'cli/terminal-document.ts' && to === 'adapters/pdf/operation.ts') return true
  const documentBindings = ['adapters/archive/bindings.ts', 'adapters/pdf/bindings.ts']
  if (from === 'host/facilities.ts' && (to === 'adapters/files/read.ts' || documentBindings.includes(to))) return true
  if (from === 'adapters/files/codec.ts' && ['runtime/control/executor.ts', 'runtime/control/outcome.ts', 'runtime/linking/binding.ts',
    'runtime/linking/contract.ts', 'runtime/memory/content.ts', 'runtime/memory/file.ts', 'runtime/memory/reference.ts', 'runtime/memory/value.ts'].includes(to)) return true
  if (documentBindings.includes(from) && ['runtime/linking/contract.ts', 'runtime/memory/file.ts', 'runtime/memory/reference.ts'].includes(to)) return true
  if (['adapters/archive/operation.ts', 'adapters/pdf/operation.ts', 'adapters/pdf/worker.ts', 'adapters/pdf/bindings.ts'].includes(from) && to === 'runtime/memory/value.ts') return true
  if (from === 'adapters/a2ui/protocol.ts' && ['ajv/dist/2020.js','ajv-formats/dist/formats.js'].includes(to)) return true
  if (from === 'adapters/ag-ui/channel.ts' && ['server/request.ts','server/events.ts','runtime/control/client.ts','runtime/control/history-entry.ts'].includes(to)) return true
  if (from.startsWith('berry-ui/shared/a2ui/') && ['adapters/a2ui/data.ts', 'adapters/a2ui/forms.ts'].includes(to)) return true
  if (from === 'host/ui/publication.ts') return ['adapters/a2ui/forms.ts', 'host/ui/surface.ts', 'runtime/memory/value.ts', 'runtime/memory/file.ts', 'runtime/memory/reference.ts', 'runtime/linking/contract.ts', 'utils/object.ts', 'utils/media-type.ts'].includes(to)
  if (from === 'host/ui/host.ts') return ['runtime/linking/contract.ts', 'host/ui/application.ts', 'adapters/a2ui/protocol.ts', 'runtime/control/outcome.ts', 'runtime/linking/binding.ts',
    'runtime/memory/content.ts', 'runtime/memory/value.ts', 'adapters/files/archive.ts', 'host/ui/publication.ts', 'host/ui/surface.ts', 'utils/utf8.ts'].includes(to)
  if (from === 'server/port-attachments.ts') return ['node:crypto', 'runtime/control/client.ts', 'server/request.ts'].includes(to)
  if (from === 'server/http.ts') return ['node:http', 'utils/object.ts', 'runtime/control/client.ts',
    'utils/log.ts', 'server/admission.ts', 'server/request.ts', 'server/routes.ts', 'server/session-api.ts', 'server/events.ts', 'server/attachments.ts', 'server/session-observation.ts', 'server/port-attachments.ts'].includes(to)
  if (from === 'server/session-observation.ts') return ['node:http', 'utils/object.ts', 'server/session-error.ts',
    'server/session-api.ts', 'server/request.ts', 'server/file-response.ts', 'server/events.ts', 'server/routes.ts'].includes(to)
  if (from === 'server/session-api.ts') return ['runtime/control/access.ts', 'runtime/control/client.ts', 'runtime/control/session-page.ts', 'runtime/control/history-page.ts', 'runtime/control/history-entry.ts',
    'runtime/control/history-search.ts', 'runtime/history/name.ts', 'utils/surface.ts', 'utils/object.ts', wireProtocol, 'server/session-error.ts', 'server/session-stream.ts', 'server/routes.ts'].includes(to)
  if (from === 'server/session-stream.ts') return [wireProtocol, 'runtime/control/session/output.ts'].includes(to)
  if (from === 'server/stdio.ts') return ['runtime/memory/file.ts', 'node:events', 'node:stream', 'runtime/control/client.ts', 'utils/json-lines.ts', 'utils/object.ts',
    'utils/log.ts', 'utils/promise.ts', 'utils/semaphore.ts', 'server/session-error.ts', 'server/session-stream.ts', 'server/routes.ts', 'server/session-api.ts'].includes(to)
  if (from === 'server/attachments.ts') return ['node:http', 'node:stream', 'busboy', 'server/request.ts',
    'runtime/memory/attachment.ts', 'runtime/memory/file.ts', 'utils/object.ts'].includes(to)
  if (from === 'server/request.ts') return ['utils/object.ts', 'server/session-error.ts', 'node:http', 'node:crypto',
    'adapters/http/problem-body.ts', 'utils/media-type.ts'].includes(to)
  if (from === 'server/session-error.ts') return ['runtime/history/history-expired.ts', 'runtime/control/observation-refused.ts', 'runtime/control/session-refused.ts',
    'runtime/io/port.ts', 'runtime/history/store.ts', 'runtime/permissions/permissions.ts',
    'runtime/linking/invalid-call-input.ts', 'runtime/linking/retained-binding-unavailable.ts', 'adapters/http/problem-body.ts'].includes(to)
  if (from === 'server/routes.ts') return ['runtime/control/client.ts', 'server/routes.json'].includes(to)
  if (from === 'server/admission.ts') return ['node:http', 'server/request.ts', 'server/routes.ts'].includes(to)
  if (from === wireProtocol) return ['runtime/control/access.ts', 'runtime/control/session/output.ts', 'runtime/control/outcome.ts', 'runtime/control/call/notices.ts', 'runtime/control/call/telemetry.ts', 'runtime/control/session/session.ts', 'runtime/control/session-page.ts',
    'runtime/control/history-page.ts', 'runtime/control/history-search.ts', 'runtime/history/receipt.ts', 'runtime/memory/value.ts', 'utils/object.ts', 'sdk/python/berry/observations.json'].includes(to)
  if (from === 'sdk/node/index.ts') return to === 'sdk/client/index.ts' || to.startsWith('sdk/terminal/')
  if (from === 'sdk/terminal/markdown.ts' && to === 'utils/markdown.ts') return true
  if (from === 'sdk/terminal/session.ts' && to === 'sdk/client/management.ts') return true
  if (from === 'sdk/terminal/frames.ts' && to === 'runtime/control/session-page.ts') return true
  if (from === 'sdk/client/index.ts' && ['adapters/history/json-sequence.ts', 'runtime/control/call/id.ts', 'runtime/control/session/summary.ts',
    'sdk/client/browser-session.ts'].includes(to)) return true
  if (from.startsWith('sdk/terminal/')) return to.startsWith('sdk/terminal/') || to.startsWith('node:')
    || ['sdk/client/api.ts', 'runtime/control/call/id.ts', 'runtime/control/session/output.ts',
      'runtime/history/receipt.ts', 'runtime/memory/value.ts', wireProtocol].includes(to)
  if (from === 'sdk/client/api.ts' || from === 'sdk/client/index.ts') return ['runtime/control/session/output.ts', 'runtime/control/access.ts', 'runtime/control/session/session.ts', 'runtime/control/session-page.ts', 'runtime/control/history-entry.ts',
    'runtime/control/history-page.ts', 'runtime/control/history-search.ts', 'runtime/control/history-snapshot.ts', 'runtime/history/receipt.ts', 'runtime/memory/value.ts', 'server/routes.ts', wireProtocol, 'sdk/client/api.ts',
    'sdk/client/connection.ts', 'adapters/clock/delay.ts', 'adapters/http/problem.ts', 'adapters/http/events.ts'].includes(to)
  if (from === 'host/model-credential.ts') return ['host/secret-input.ts', 'adapters/extension.ts', 'runtime/memory/content.ts', 'adapters/models/access.ts', 'utils/log.ts'].includes(to)
  if (['adapters/mcp/resource.ts', 'adapters/mcp/connections.ts'].includes(from)
    && ['runtime/control/outcome.ts', 'runtime/memory/content.ts', 'runtime/memory/value.ts'].includes(to)) return true
  if (from === 'adapters/oauth/discovery.ts' && ['runtime/memory/content.ts', '@modelcontextprotocol/client'].includes(to)) return true
  if (from === 'adapters/mcp/discovery.ts' && ['runtime/memory/content.ts', 'runtime/linking/binding.ts', 'runtime/control/outcome.ts'].includes(to)) return true
  if (from === 'adapters/mcp/connections.ts'
    && ['runtime/control/executor.ts', 'runtime/control/call/suspension.ts', 'runtime/linking/binding.ts'].includes(to)) return true
  // Mail suppliers participate in the invoking Call and use its original scope,
  // outcomes and durable input receipts. No provider imports the control engine.
  if (from.startsWith('adapters/mail/') && ['runtime/memory/content.ts', 'runtime/memory/value.ts',
    'runtime/control/executor.ts', 'runtime/control/outcome.ts', 'runtime/linking/binding.ts',
    'runtime/history/state.ts', 'runtime/history/receipt.ts'].includes(to)) return true
  if (from === 'host/mail-input.ts' && ['runtime/control/session/session.ts', 'runtime/history/state.ts'].includes(to)) return true
  if (from === 'cli/source.ts' && to === 'host/operator-directory.ts') return true
  if (['adapters/acp/accounts.ts', 'adapters/audio/inputs.ts', 'adapters/mcp/connections.ts'].includes(from)
    && to === 'adapters/extension.ts') return true
  if (from === 'adapters/audio/inputs.ts' && to === 'adapters/clock/revalidation.ts') return true
  if (from === 'host/local-mcp.ts' && to === 'adapters/browser/guest.ts') return true
  if (from === 'adapters/files/read.ts' && ['runtime/memory/content.ts', 'runtime/memory/reference.ts',
    'runtime/linking/binding.ts', 'runtime/control/outcome.ts'].includes(to)) return true
  if (from === 'adapters/workspace/retained-files.ts' && ['runtime/control/executor.ts', 'runtime/control/outcome.ts',
    'runtime/linking/binding.ts', 'runtime/linking/contract.ts', 'runtime/memory/content.ts',
    'runtime/memory/reference.ts', 'runtime/memory/value.ts'].includes(to)) return true
  if (from === 'adapters/workspace/workspace.ts' && ['runtime/memory/file.ts', 'runtime/memory/content.ts'].includes(to)) return true
  if (from === 'adapters/workspace/recording.ts' && ['runtime/history/recording.ts', 'runtime/memory/file.ts', 'runtime/memory/reference.ts'].includes(to)) return true
  if (from === 'host/workspace-tools.ts') return to.startsWith('node:') || ['adapters/files/physical-path.ts', 'adapters/workspace/workspace.ts',
    'adapters/workspace/retained-files.ts', 'adapters/workspace/recording.ts', 'runtime/history/recording.ts', 'runtime/memory/value.ts',
    'host/package-limits.ts', 'utils/log.ts', 'utils/object.ts'].includes(to)
  if (from === 'adapters/acp/account.ts' && ['runtime/control/executor.ts', 'runtime/control/outcome.ts',
    'runtime/history/state.ts', 'runtime/memory/content.ts', 'runtime/memory/value.ts'].includes(to)) return true
  if (from === 'adapters/acp/bindings.ts' && ['runtime/control/executor.ts', 'runtime/linking/binding.ts',
    'runtime/memory/content.ts', 'runtime/memory/value.ts'].includes(to)) return true
  if (['adapters/acp/configuration.ts', 'adapters/acp/inventory.ts'].includes(from) && to === 'runtime/memory/value.ts') return true
  if (['adapters/audio/native-microphone.ts', 'adapters/audio/helper.ts', 'adapters/audio/inputs.ts'].includes(from)
    && ['runtime/memory/content.ts', 'runtime/memory/value.ts'].includes(to)) return true
  if (from === 'adapters/audio/facilities.ts' && ['runtime/control/executor.ts', 'runtime/control/outcome.ts',
    'runtime/linking/binding.ts', 'runtime/memory/content.ts'].includes(to)) return true
  if (from === 'adapters/models/openrouter/transcription.ts' && ['runtime/control/executor.ts', 'runtime/linking/binding.ts',
    'runtime/memory/content.ts'].includes(to)) return true
  if (from.startsWith('adapters/models/model-server/')) return to.startsWith('adapters/models/model-server/')
    || ['adapters/http/service-url.ts', 'adapters/models/access.ts', 'runtime/control/executor.ts', 'runtime/linking/binding.ts',
      'runtime/memory/content.ts', 'runtime/memory/value.ts', 'runtime/models/transcription.ts', 'utils/object.ts', 'utils/secret-name.ts', 'utils/log.ts'].includes(to)
  if (from === 'host/models.ts') return ['runtime/models/requirement.ts', 'runtime/memory/content.ts',
    'adapters/models/anthropic/provider.ts', 'adapters/models/openai/provider.ts', 'adapters/models/gemini/provider.ts', 'adapters/models/openrouter/provider.ts'].includes(to)
  if (['host/host.ts', 'adapters/extension.ts', 'host/extension-scope.ts', 'host/extension-activation.ts'].includes(from))
    return ['adapters/extension.ts', 'host/extension-scope.ts', 'host/extension-activation.ts',
      'runtime/control/control.ts', 'utils/log.ts', 'node:events'].includes(to)
  if (to === 'runtime/models/classification.ts' && from === 'adapters/models/openrouter/decision-state.ts') return true
  if (from === 'adapters/models/openrouter/decision-state.ts' && to === 'runtime/memory/value.ts') return true
  if (from === 'adapters/models/openrouter/classification.ts') return ['runtime/models/classification.ts', 'runtime/control/executor.ts',
    'runtime/linking/binding.ts', 'runtime/linking/contract.ts', 'runtime/memory/content.ts', 'adapters/models/openrouter/client.ts',
    'adapters/models/openrouter/decision-state.ts', 'adapters/models/access.ts', 'adapters/models/usage.ts',
    'utils/log.ts', 'utils/object.ts', 'openai'].includes(to)
  if (from === 'adapters/models/embedding.ts') return ['runtime/models/', 'runtime/memory/', 'runtime/linking/']
    .some(prefix => to.startsWith(prefix)) || ['runtime/control/executor.ts', 'runtime/control/outcome.ts', 'utils/log.ts', 'openai', 'adapters/models/openai/client.ts', 'adapters/models/openrouter/client.ts', 'adapters/models/access.ts'].includes(to)
  if (from === 'utils/json-schema.ts') return ['runtime/linking/contract.ts', 'runtime/memory/value.ts', 'utils/object.ts'].includes(to)
  if (to === 'adapters/models/media-representation-error.ts') return from.startsWith('adapters/models/')
  if (to === 'adapters/models/generation-media.ts') return ['adapters/models/openrouter/generation.ts', 'adapters/models/anthropic/generation.ts', 'adapters/models/openai/generation.ts', 'adapters/models/gemini/generation.ts'].includes(from)
  if (from === 'adapters/models/generation-media.ts') return ['adapters/models/request-media.ts', 'runtime/models/generation.ts', 'runtime/models/tool-result.ts', 'runtime/memory/reference.ts', 'runtime/memory/value.ts',
    'utils/media-type.ts', 'utils/object.ts', 'utils/workspace-patch.ts', 'adapters/models/content.ts', 'adapters/models/text-input.ts'].includes(to)
  if (from === 'adapters/models/request-media.ts') return ['runtime/memory/file.ts', 'runtime/memory/reference.ts', 'runtime/memory/value.ts', 'runtime/models/generation.ts', 'runtime/models/tool-result.ts',
    'adapters/models/content.ts', 'adapters/models/generation-contract.ts', 'utils/object.ts', 'utils/log.ts'].includes(to)
  if (from === 'adapters/models/content.ts') return ['runtime/control/executor.ts', 'runtime/memory/file.ts', 'runtime/memory/reference.ts',
    'runtime/memory/value.ts', 'adapters/models/text-input.ts', 'utils/media-type.ts', 'utils/base64.ts', 'utils/object.ts'].includes(to)
  if (['generation', 'completion', 'content'].some(name => (from === `adapters/models/anthropic/${name}.ts` || from === `adapters/models/openai/${name}.ts`))) return [
    'runtime/models/', 'runtime/memory/', 'runtime/linking/',
  ].some(prefix => to.startsWith(prefix)) || ['runtime/control/executor.ts', '@anthropic-ai/sdk', 'utils/log.ts', 'utils/object.ts',
    'adapters/models/content.ts', 'adapters/models/anthropic/content.ts', 'adapters/models/anthropic/completion.ts',
    'utils/json-schema.ts', 'utils/json-text.ts', 'adapters/models/access.ts'].includes(to)
  if (from === 'adapters/models/openrouter/files.ts') return ['node:crypto', 'adapters/models/openrouter/client.ts',
    'adapters/models/access.ts', 'runtime/memory/value.ts', 'utils/log.ts', 'utils/object.ts'].includes(to)
  if (from === 'adapters/models/openrouter/generation.ts' && to === 'adapters/models/openrouter/files.ts') return true
  if (['generation', 'chat', 'completion', 'content'].some(name => from === `adapters/models/openrouter/${name}.ts`)) return [
    'runtime/models/', 'runtime/memory/', 'runtime/linking/',
  ].some(prefix => to.startsWith(prefix)) || ['runtime/control/executor.ts', 'openai', 'openai/streaming', 'utils/log.ts', 'utils/object.ts',
    'adapters/models/content.ts', 'adapters/models/openrouter/client.ts', 'adapters/models/openrouter/settings.ts',
    'adapters/models/openrouter/chat.ts', 'adapters/models/openrouter/content.ts', 'adapters/models/openrouter/completion.ts',
    'utils/json-schema.ts', 'utils/json-text.ts', 'adapters/models/access.ts'].includes(to)
  if (from === 'adapters/models/openrouter/client.ts') return ['openai', 'utils/log.ts', 'adapters/models/openrouter/admission.ts'].includes(to)
  if (from === 'adapters/models/gemini/generation.ts') return ['runtime/models/', 'runtime/memory/', 'runtime/linking/']
    .some(prefix => to.startsWith(prefix)) || ['runtime/control/executor.ts', 'utils/log.ts', 'utils/object.ts', '@google/genai', 'adapters/models/content.ts', 'adapters/models/access.ts'].includes(to)
  if (from.startsWith('adapters/storage/')) return ['adapters/storage/', 'runtime/history/', 'runtime/memory/', 'node:']
    .some(prefix => to.startsWith(prefix)) || (from === 'adapters/storage/sqlite.ts' && ['utils/node-arguments.ts', 'utils/semaphore.ts', 'utils/log.ts'].includes(to))
    || (from === 'adapters/storage/sqlite-runtime.ts' && to === 'utils/uuid.ts')
    || (from === 'adapters/storage/postgres-database.ts' && to === 'utils/semaphore.ts')
    || (from.startsWith('adapters/storage/postgres') && to === 'pg')
  if (['runtime/', 'server/', 'compilers/', 'host/', 'adapters/', 'packages/', 'utils/', 'cli/', 'sdk/'].some(prefix => from.startsWith(prefix))
    && ['agents/', 'berry-ui/', 'berry-cloud/'].some(prefix => to.startsWith(prefix))) return false
  if (from.startsWith('berry-ui/') && to.startsWith('berry-cloud/')) return false
  // UI profiles are passive wire contracts. The runtime and native language
  // cannot depend on them, even through a type-only import.
  if (uiContracts.has(from)) return uiContracts.has(to) || to.startsWith('runtime/memory/') || pureUtilities.has(to)
    || to === 'runtime/linking/contract.ts'
  if (uiContracts.has(to) && (clientSource(from)
    || ['host/', 'packages/', 'adapters/', 'server/', 'compilers/', 'berry-ui/'].some(prefix => from.startsWith(prefix)))) return true
  if (from.startsWith('host/ui/')) return runtimeCore(to) || ['host/ui/',
    'host/', 'server/', 'adapters/', 'utils/', 'node:'].some(prefix => to.startsWith(prefix)) || to === 'adapters/computer/resource.ts'
  if (to.startsWith('host/ui/') && (from.startsWith('host/') || from.startsWith('berry-ui/host/'))) return true
  if (clientSource(from) && (to.startsWith('sdk/client/') || to === 'sdk/node/index.ts' || to === '@berry/sdk')) return true
  if (['adapters/computer/process-contract.ts', 'adapters/computer/processes.ts'].includes(from) && to === 'runtime/memory/reference.ts') return true
  if (from === 'adapters/computer/process-contract.ts' && to === 'runtime/linking/contract.ts') return true
  if (from === 'adapters/computer/command.ts' && ['runtime/control/executor.ts', 'runtime/memory/value.ts', 'runtime/memory/content.ts', 'runtime/linking/binding.ts',
    'runtime/control/outcome.ts'].includes(to)) return true
  // The repository client delegates metadata trust to the official TUF SDK.
  if (from === 'adapters/distribution/feed.ts' && to === 'tuf-js') return true
  if (from === 'adapters/distribution/transport.ts' && to === 'tuf-js/dist/error.js') return true
  // The byte protocol is shared by the Resource and browser, not by providers.
  if (to === 'adapters/audio/invitation.ts') return from === 'adapters/realtime-audio/audio.ts'
  if (to === 'adapters/audio/handshake.ts') return ['adapters/audio/pcm.ts', 'server/realtime-audio.ts'].includes(from)
  if (to === 'adapters/audio/pcm.ts') return ['adapters/realtime-audio/attachment.ts', 'adapters/realtime-audio/connection.ts', 'adapters/realtime-audio/audio.ts', 'server/realtime-audio.ts'].includes(from)
  if (to === 'adapters/realtime-audio/duplex.ts') return ['adapters/websocket/duplex.ts',
    'adapters/realtime-audio/connection.ts'].includes(from)
  // WebSocket framing belongs to the authenticated transports and their wire
  // adapter. Application messages do not acquire the Resource duplex protocol.
  if (from === 'adapters/websocket/duplex.ts' && to === 'ws') return true
  // Pinned archive acquisition is shared by build tools and the native updater;
  // it exposes no runtime implementation or package activation.
  if (from === 'adapters/distribution/native.ts' && ['adapters/distribution/download.ts', 'adapters/distribution/disk-image.ts'].includes(to)) return true
  if (from === 'adapters/computer/node-distribution.ts' && ['adapters/distribution/download.ts', 'smol-toml'].includes(to)) return true
  if (to === 'adapters/clock/delay.ts' && clientSource(from)) return true
  // Disposable read scheduling is shared by runtime consumers. The pure
  // runtime and native language do not acquire timers or background policy.
  if (to === 'adapters/clock/revalidation.ts') return clientSource(from) || from === 'adapters/computer/artifact.ts' || from.startsWith('host/')
  if (from.startsWith('berry-ui/host/')) return (runtimeCore(to) || ['berry-ui/host/', 'berry-ui/shared/', 'server/', 'host/', 'adapters/', 'utils/', 'node:'].some(prefix => to.startsWith(prefix)))
    || ['ajv/dist/2020.js', 'ajv-formats/dist/formats.js'].includes(to)
  if (from.startsWith('berry-ui/renderers/')) return to.startsWith('berry-ui/renderers/')
    || ['react', 'react-dom/client', '@json-render/react', '@json-render/react/schema', '@json-render/core', '@json-render/shadcn', '@json-render/shadcn/catalog', 'zod', 'mermaid'].includes(to)
    // Catalog metadata is derived from the setting declarations; only the
    // host binds their controllers. The installed document reuses the editor.
    || from === 'berry-ui/renderers/catalog.mjs' && to === 'berry-ui/shared/ui/glyphs.ts'
    // Installed documents reuse the client's visual owners. Their adapters
    // supply transport; these packages never acquire runtime authority.
    || from === 'berry-ui/renderers/appearance.jsx' && ['berry-ui/shared/ui/style.tsx', 'berry-ui/shared/ui/styles.ts'].includes(to)
    || from === 'berry-ui/renderers/client.jsx' && ['berry-ui/shared/ui/reference-chip.tsx', 'berry-ui/shared/ui/agent-tile.tsx',
      'berry-ui/shared/ui/progress-indicator-view.tsx', 'berry-ui/shared/ui/styles.ts',
      'berry-ui/shared/ui/card.tsx', 'berry-ui/shared/ui/icon.tsx', 'berry-ui/shared/ui/style.tsx', 'berry-ui/shared/ui/notice.tsx',
      'berry-ui/shared/components/connector-card.tsx', 'berry-ui/shared/components/package-card.tsx',
      'berry-ui/shared/components/authorization.tsx', 'berry-ui/shared/components/setting-control.tsx'].includes(to)
    || from === 'berry-ui/renderers/attachments.jsx' && ['berry-ui/shared/components/attachment-strip.tsx',
      'berry-ui/shared/components/media.tsx', 'berry-ui/shared/ui/progress-indicator.tsx'].includes(to)
    // Installed renderers share passive appearance and action feedback formatting;
    // these functions hold no transport, authority or state owner.
    || ['berry-ui/renderers/diagram.mjs', 'berry-ui/renderers/document-view.mjs', 'berry-ui/renderers/client.jsx'].includes(from) && to === 'berry-ui/shared/html.ts'
    // Passive previews retain diagnostics through the shared pure formatter.
    || from === 'berry-ui/renderers/document-view.mjs' && to === 'utils/error.ts'
    || from === 'berry-ui/renderers/document-view.mjs' && to === 'berry-ui/shared/document-description.ts'
    || from === 'berry-ui/renderers/document.mjs' && ['pdfjs-dist/build/pdf.mjs', 'pdfjs-dist/web/pdf_viewer.mjs'].includes(to)
    || from === 'berry-ui/renderers/document.mjs' && to.startsWith('lucide-react/dist/esm/icons/')
    || from === 'berry-ui/renderers/spreadsheet.mjs' && ['xlsx', 'utils/media-type.ts'].includes(to)
    || from === 'berry-ui/renderers/raster.mjs' && ['@imagemagick/magick-wasm', 'utils/file-format.ts'].includes(to)
    || from === 'berry-ui/renderers/image-document.mjs' && ['berry-ui/shared/image-view.ts', 'utils/file-format.ts'].includes(to)
    || ['berry-ui/renderers/model.mjs', 'berry-ui/renderers/model-document.mjs'].includes(from) && to === 'online-3d-viewer'
    || from === 'berry-ui/renderers/cad-importer.mjs' && ['occt-import-js', 'online-3d-viewer', 'berry-ui/shared/brotli.ts'].includes(to)
    || from === 'berry-ui/renderers/plot-document.mjs' && to === 'plotly.js-cartesian-dist-min'
    || from === 'berry-ui/renderers/model.mjs' && to === 'utils/file-format.ts'
    || from === 'berry-ui/renderers/archive-worker.mjs' && to === 'adapters/archive/archive.ts'
    || from === 'berry-ui/renderers/archive-document.mjs' && ['utils/base64.ts', 'utils/file-format.ts'].includes(to)
    || from === 'berry-ui/renderers/book-document.mjs' && ['dompurify', 'foliate-js/epub.js', 'foliate-js/fb2.js', 'foliate-js/mobi.js',
      'utils/file-format.ts', 'adapters/archive/contract.ts'].includes(to)
    || from === 'berry-ui/renderers/browser-build.mjs' && to === 'node:url'
    || from === 'berry-ui/renderers/build-cad-bindings.mjs' && to.startsWith('node:')
    || ['berry-ui/renderers/build.mjs', 'berry-ui/renderers/build-previews.mjs'].includes(from) && (to.startsWith('node:') || ['esbuild', 'scripts/ui-outputs.ts'].includes(to))
    || from === 'berry-ui/renderers/build.mjs' && ['scripts/build-cache.ts', 'scripts/file-fingerprint.ts', 'scripts/workload.ts', 'berry-ui/shared/ui/styles.ts', 'berry-ui/scripts/license-notices.mjs'].includes(to)
  // Visual primitives compose values and callbacks; feature and runtime owners
  // cannot leak into this layer, including through type-only imports.
  if (from.startsWith('berry-ui/shared/ui/')) return to.startsWith('berry-ui/shared/ui/')
    || ['react', 'react-native', 'berry-ui/shared/storage.ts'].includes(to)
    || from === 'berry-ui/shared/ui/preference.ts' && to === 'berry-ui/shared/preference.ts'
    || ['berry-ui/shared/ui/collection.tsx', 'berry-ui/shared/ui/page.tsx', 'berry-ui/shared/ui/work-area.tsx', 'berry-ui/shared/ui/expandable-text.tsx'].includes(from)
      && /^berry-ui\/shared\/platform\/layout(?:\.native)?\.ts$/.test(to)
    // One icon owner draws every glyph from the app's own font.
    || from === 'berry-ui/shared/ui/icon.tsx' && /^berry-ui\/shared\/platform\/glyph(?:\.native)?\.tsx$/.test(to)
    || from === 'berry-ui/shared/ui/style.tsx' && /^berry-ui\/shared\/platform\/theme-styles(?:\.native)?\.tsx$/.test(to)
    // Foundations select only their concrete platform renderer. Domain views
    // remain above this boundary on every target.
    || from === 'berry-ui/shared/ui/screen.tsx' && /^berry-ui\/shared\/platform\/screen(?:\.native)?\.tsx$/.test(to)
    || from === 'berry-ui/shared/ui/work-area.tsx' && /^berry-ui\/shared\/platform\/splitter(?:\.native)?\.tsx$/.test(to)
    || from === 'berry-ui/shared/ui/copy-button.tsx' && to === 'berry-ui/shared/platform/clipboard.ts'
    || from === 'berry-ui/shared/ui/dialog.tsx' && /^berry-ui\/shared\/platform\/modal(?:\.native)?\.tsx$/.test(to)
  if (from === 'berry-ui/shared/platform/glyph.native.tsx' && to === '@expo/vector-icons/createIconSet') return true
  if (from === 'berry-ui/shared/platform/modal.native.tsx' && to === 'react-native-safe-area-context') return true
  if (to === 'adapters/log/queue.ts' && from === 'berry-ui/shared/logging.ts') return true
  if (from === 'adapters/log/node.ts' && ['@opentelemetry/api', '@opentelemetry/core',
    '@opentelemetry/context-async-hooks', '@opentelemetry/sdk-trace'].includes(to)) return true
  // Runtime and platform transports share the runtime's wire problem body.
  if (to === 'adapters/http/problem-body.ts') return from.startsWith('server/') || from.startsWith('adapters/http/') || clientSource(from)
  if (to === 'adapters/http/problem.ts') return clientSource(from)
  if (to === 'adapters/http/logging.ts') return clientSource(from) || from === 'adapters/http/problem.ts'
  if (to === 'adapters/secrets/vault.ts') return ['host/operator-credentials.ts', 'host/provider-connections.ts'].includes(from)
  if (to === 'string-width') return from === 'cli/terminal-rows.ts'
  if (to === 'cliui') return from === 'cli/terminal-workspace.ts'
  if (to.startsWith('evals/')) return from === 'cli/evaluation.ts' && ['evals/suite.ts', 'evals/comparison.ts', 'evals/package.ts'].includes(to)
    || from === 'cli/evaluation-results.ts' && ['evals/report.ts', 'evals/package.ts'].includes(to)
    || from === 'bench/compositions/src/run.ts' && to === 'evals/trial-model-usage.ts'
  if (to.startsWith('berry/') || to.startsWith('../')) return false
  if (from.startsWith('bench/')) return to.startsWith('node:') || to.startsWith('host/') || to.startsWith('adapters/') || to.startsWith('utils/') || to.startsWith('bench/')
    || (from === 'bench/terminal-bench/src/task.ts' || from.startsWith('bench/compositions/src/')) && ['compilers/berry/package.ts', 'runtime/models/usage.ts'].includes(to)
    || from === 'bench/terminal-bench/src/history.ts' && ['sdk/node/runtime.ts', 'runtime/observations/history-search.ts'].includes(to)
  if (from.startsWith('utils/')) return pureUtilities.has(to) || from === 'utils/yaml.ts' && to === 'yaml'
    || ['utils/json-text.ts', 'utils/schema-document.ts'].includes(from) && to === 'runtime/memory/value.ts'
    || from === 'utils/json-path.ts' && to === 'jsonpath-rfc9535/parser'
    || from === 'utils/schema-diagnostic.ts' && to === 'ajv'
    || from === 'utils/schema-document.ts' && ['ajv', 'ajv/dist/2020.js', 'ajv-formats/dist/formats.js'].includes(to)
  if (to === 'runtime/time/clock.ts' && (from.startsWith('adapters/') || from.startsWith('host/') || from.startsWith('berry-ui/host/') || from === 'server/realtime-audio.ts')) return true
  if (to.startsWith('utils/')) return pureUtilities.has(to)
    || to === 'utils/yaml.ts' && (from.startsWith('compilers/') || from.startsWith('host/')
      // Agent Skills frontmatter has one package adapter for archive imports
      // and package resources. The runtime still never parses authoring YAML.
      || from === 'adapters/packages/skill.ts' || from === 'adapters/packages/manifest.ts')
    || to === 'utils/json-path.ts' && from.startsWith('compilers/')
  if (from.startsWith('sdk/node/')) return to.startsWith('sdk/node/') || to.startsWith('berry-ui/shared/')
    || to.startsWith('node:') || to === 'undici' || to === wireProtocol
  if (from.startsWith('cli/') && to === 'adapters/files/publish.ts') return true
  if (from === 'cli/installation.ts' && (to.startsWith('adapters/distribution/') || ['adapters/files/replace.ts',
    'adapters/storage/sqlite-lease.ts', 'adapters/files/directory-sync.ts', 'utils/directory-name.ts'].includes(to))) return true
  if (from.startsWith('cli/') && to === wireProtocol) return true
  if (['cli/source.ts', 'cli/arguments.ts', 'cli/runtime-target.ts'].includes(from) && to === 'runtime/memory/value.ts') return true
  if (['cli/runtime.ts', 'cli/local-server.ts'].includes(from) && to === 'adapters/log/node.ts') return true
  if (from === 'berry-ui/shared/media.ts' && to === 'runtime/memory/file.ts') return true
  if (['berry-ui/shared/ui-outbox.ts', 'berry-ui/shared/state.ts', 'berry-ui/shared/document.ts', 'berry-ui/shared/components/media.tsx']
    .includes(from) && to === 'runtime/memory/value.ts') return true
  if (from === 'adapters/models/openrouter/settings.ts' && to === 'runtime/linking/contract.ts') return true
  if (from === 'host/execution-limits.ts') return ['runtime/control/session/checkpoint.ts', 'adapters/storage/acceptance.ts'].includes(to)
  if (from === 'host/host-storage.ts') return ['adapters/storage/acceptance.ts', 'adapters/storage/sqlite.ts', 'adapters/storage/sqlite-inspection.ts', 'adapters/storage/postgres.ts', 'runtime/history/history.ts', 'adapters/extension.ts', 'host/execution-limits.ts', 'utils/log.ts'].includes(to)
  if (from === 'host/facility-state.ts') return ['runtime/history/history.ts', 'runtime/history/name.ts', 'runtime/history/state.ts'].includes(to)
  if (from === 'cli/attachments.ts') return ['node:path', 'adapters/files/upload.ts', 'cli/arguments.ts', 'utils/object.ts', 'sdk/client/api.ts'].includes(to)
  if (from === 'host/runtime-host.ts' && ['adapters/history/text-search.ts', 'host/execution-limits.ts', 'host/retained-index.ts'].includes(to)) return true
  if (from === 'adapters/history/text-search.ts') return ['runtime/control/history-search.ts', 'runtime/control/history-snapshot.ts', 'runtime/control/history-page.ts', 'runtime/observations/history-text.ts'].includes(to)
  if (from === 'host/retained-index.ts') return ['adapters/retained-index/corpus.ts', 'adapters/retained-index/operations.ts',
    'runtime/control/executor.ts', 'runtime/control/outcome.ts', 'runtime/control/session/session.ts', 'runtime/history/history.ts',
    'runtime/history/store.ts', 'runtime/linking/binding.ts', 'runtime/linking/invalid-call-input.ts', 'runtime/memory/content.ts', 'utils/log.ts', 'host/facility-state.ts'].includes(to)
  if (from === 'adapters/retained-index/operations.ts' && to === 'runtime/memory/reference.ts') return true
  if (from.startsWith('adapters/retained-index/')) return to.startsWith('adapters/retained-index/') || ['runtime/history/history.ts',
    'runtime/history/state.ts', 'runtime/history/store.ts', 'runtime/memory/content.ts', 'runtime/memory/value.ts',
    'runtime/linking/contract.ts', 'runtime/linking/invalid-call-input.ts', 'utils/lexical.ts', 'utils/vector.ts'].includes(to)
  if (from === 'host/inspect-runtime-state.ts') return ['host/host-storage.ts', 'host/package-limits.ts', 'host/execution-limits.ts',
    'runtime/control/session/session.ts', 'utils/log.ts'].includes(to)
  if (from === 'host/local-code.ts') return to.startsWith('node:') || ['adapters/runners/python.ts', 'adapters/sandbox/resource.ts',
    'adapters/sandbox/contract.ts', 'smol-toml', 'adapters/process/executable.ts', 'adapters/secrets/environment.ts'].includes(to)
  if (from === 'host/local-models.ts') return to.startsWith('node:') || ['host/model-catalog.ts', 'host/models.ts', 'host/operator-credentials.ts', 'host/credential-access.ts', 'adapters/extension.ts', 'adapters/http/egress.ts', 'host/extension-scope.ts', 'runtime/models/requirement.ts',
    'host/model-credential.ts', 'runtime/linking/binding.ts', 'runtime/models/transcription.ts', 'adapters/secrets/revision.ts', 'adapters/models/gemini-live/resource.ts', 'adapters/models/gemini-live/catalog.ts',
    'adapters/models/gemini-media/catalog.ts', 'adapters/models/gemini-media/binding.ts',
    'adapters/models/model-server/selection.ts', 'adapters/models/model-server/client.ts', 'adapters/models/model-server/transcription.ts',
    'runtime/memory/content.ts', 'utils/log.ts', 'utils/object.ts', 'utils/yaml.ts'].includes(to)
  if (from.startsWith('berry-ui/shared/platform/') && to.startsWith('berry-ui/shared/components/')) return false
  if (from === 'berry-ui/shared/platform/code.tsx' && to === 'highlight.js/lib/common') return true
  if (from === 'berry-ui/shared/article-markdown.ts') return ['markdown-it', 'github-slugger', 'markdown-it-texmath'].includes(to)
  if (from === 'berry-ui/shared/components/article-footnotes.ts' && to === 'markdown-it-footnote') return true
  if (from === 'berry-ui/shared/components/article-document.tsx' && ['react-dom', '@citation-js/core', '@citation-js/plugin-bibtex', '@citation-js/plugin-csl'].includes(to)) return true
  if (from === 'sdk/client/browser-session.ts' && to === 'server/session-document.ts') return true
  if (from === 'berry-ui/shared/brotli.ts' && to === 'brotli/decompress.js') return true
  if (from === 'berry-ui/shared/markdown.ts') return to === 'markdown-it' || to.startsWith('markdown-it/') || to === 'berry-ui/shared/links.ts'
  if (from === 'berry-ui/shared/platform/media.native.tsx' && ['expo-audio', 'expo-video'].includes(to)) return true
  if (from === 'berry-ui/shared/platform/document-frame.native.tsx' && to === 'react-native-webview') return true
  if (from === 'berry-ui/shared/platform/mcp-app.ts' && ['@modelcontextprotocol/ext-apps/app-bridge', '@modelcontextprotocol/client'].includes(to)) return true
  // The host's style crosses into MCP Apps as the specification's own variables.
  if (from === 'berry-ui/shared/platform/mcp-styles.ts' && to === '@modelcontextprotocol/ext-apps/app-bridge') return true
  if (from.startsWith('berry-ui/shared/') || from.startsWith('sdk/client/')) return to.startsWith('berry-ui/shared/') || to === wireProtocol
    || ['eventsource-parser', 'server/routes.ts', 'runtime/memory/value.ts'].includes(to)
    || ['react', 'react-native'].includes(to)
    || from.startsWith('berry-ui/shared/platform/') && ['react-dom', 'expo-asset', 'expo-clipboard', 'expo-sqlite', 'expo-document-picker', 'expo-file-system', 'expo-sharing', 'expo/fetch', 'expo-crypto', 'expo-secure-store', 'expo-web-browser'].includes(to)
  // HTTP maps the schema owner's explicit admission refusal; it does not
  // duplicate validation or inspect Control's execution state.
  if (from === 'server/realtime-audio.ts' && ['ws', 'runtime/control/client.ts', 'adapters/websocket/duplex.ts', 'adapters/realtime-audio/audio.ts'].includes(to)) return true
  if (from === 'server/static-files.ts' && to === 'utils/file-reader.ts') return true
  if (from === 'server/view.ts') return to.startsWith('node:') || ['runtime/memory/value.ts', 'server/request.ts',
    'server/file-response.ts', 'server/listener.ts', 'server/events.ts', 'utils/file-reader.ts', 'utils/object.ts', 'utils/log.ts'].includes(to)
  if (from.startsWith('server/')) return to.startsWith('node:') || to.startsWith('server/')
    || to === 'runtime/memory/value.ts'
  if (from.startsWith('adapters/') && ['runtime/memory/value.ts', 'runtime/memory/content.ts', 'runtime/linking/contract.ts'].includes(to)) return true
  if (from === 'adapters/computer/artifact.ts' && to === 'adapters/distribution/progress.ts') return true
  // Execution packages do not load host extensions or concrete vendor SDKs.
  // UI's application contracts have their separate boundary above.
  if (/^agents\/[^/]+\/js\/browser\.jsx$/.test(from) && ['react', 'react-dom', 'react-dom/client', '@berry/ui', '@berry/ui/web'].includes(to)) return true
  if (agentTerminalUI(from) && to.startsWith('node:')) return true
  if (from.startsWith('packages/') && to.startsWith('node:')) return true
  if (from.startsWith('packages/') || from.startsWith('agents/')) return to.startsWith(from.split('/', 2).join('/') + '/')
  if (from.startsWith('adapters/models/openrouter/') && ['openai', 'openai/version', '@typesafe-ai/sdk'].includes(to)
    || from.startsWith('adapters/models/tei/') && to === 'openai'
    || (from.startsWith('adapters/models/gemini-live/') || from.startsWith('adapters/models/gemini-media/')) && to === '@google/genai'
    || from.startsWith('adapters/models/anthropic/') && to === '@anthropic-ai/sdk'
    || from.startsWith('adapters/web/') && to === 'htmlparser2'
    || from.startsWith('adapters/acp/') && [ '@agentclientprotocol/sdk', '@agentclientprotocol/sdk/schema/schema.json'].includes(to)
    || from.startsWith('adapters/mcp/') && ['@modelcontextprotocol/client', '@modelcontextprotocol/core'].includes(to)
    || from === 'adapters/computer/pty.ts' && ['node-pty', '@xterm/headless', '@xterm/addon-serialize'].includes(to)
    // A hosted runtime's sandbox worker locates the browser it launches there.
    || from === 'adapters/computer/host-worker.ts' && to === 'playwright-core') return true
  if (from === 'adapters/http/egress.ts' && to === 'undici') return true
  if (from.startsWith('adapters/')) return to.startsWith('node:') || to.startsWith('adapters/')
    || from === 'adapters/http/events.ts' && to === 'eventsource-parser'
    || from === 'adapters/http/html.ts' && to === 'html-to-text'
    // One owner decodes and encodes raster images for every host.
    || from === 'adapters/images/image.ts' && to === 'sharp'
    || ['adapters/pdf/worker.ts', 'adapters/pdf/layout.ts'].includes(from) && ['pdfjs-dist/legacy/build/pdf.mjs', 'pdfjs-dist/types/src/display/api.js'].includes(to)
    || from === 'adapters/pdf/page-objects.ts' && to === '@embedpdf/pdfium'
    || from === 'adapters/archive/zip.ts' && to === '@zip.js/zip.js'
    || from === 'adapters/archive/tar.ts' && to === 'tar-stream'
    || from === 'adapters/archive/libarchive.ts' && to === '@berry/libarchive'
    || from === 'adapters/json/patch.ts' && to === 'fast-json-patch'
    || from.startsWith('adapters/mcp-app/') && to === '@modelcontextprotocol/sdk/types.js'
    || from.startsWith('adapters/ag-ui/') && to === '@ag-ui/core/schemas'
    || (runtimeCore(to) && !['runtime/control/control.ts', 'runtime/history/history.ts'].includes(to))
  if (from.startsWith('cli/')) return to.startsWith('cli/') || to.startsWith('host/') || to.startsWith('node:')
  return from.startsWith('host/') && (to.startsWith('node:') || roots.some(area => to.startsWith(`${area}/`) && !['cli', 'sdk', 'bench/terminal-bench/src', 'bench/compositions/src'].includes(area)))
}

const api = new API({ cwd: root })
try {
  const snapshot = api.updateSnapshot({ openProjects: architectureConfigurations.map(path => resolve(path)) })
  // Check the compiler's entire closure, including type-only imports through shared helpers.
  const standalone = snapshot.getProject(resolve(standaloneProject))!.program
  for (const path of standalone.getSourceFileNames()) {
    const file = repositoryPath(path)
    if (/^berry-[^/]+\//.test(file)) throw new Error(`Standalone runtime depends on product implementation: ${file}`)
  }
  const projects = architectureConfigurations.map(path => snapshot.getProject(resolve(path))!)
  const names = new Set(authoredManifests(root).map(path => JSON.parse(readFileSync(resolve(root, path), 'utf8')).name as string))
  const {files} = architectureSources(root)
  for (const file of files) {
    if (/^(runtime|host|cli|sdk|server|compilers)\//.test(file)) {
      const match = readFileSync(resolve(root, file), 'utf8').match(/[\w.-]+/g)?.find(word => names.has(word))
      if (match) throw new Error(file + ' names an authored package: ' + match)
    }
    const dependencies: string[] = []
    const source = projects
      .map(project => project.program.getSourceFile(resolve(file))).find(Boolean)
    if (!source) throw new Error(`Source is outside the checked project: ${file}`)
    function visit(node: ts.Node): void {
      // Metro requires literal asset references. This exception admits image
      // bytes under the client asset directory, never computed code loading.
      if (/^berry-ui\/shared\/(ui|components)\//.test(file) && ts.isCallExpression(node) && ts.isIdentifier(node.expression)
        && node.expression.text === 'require' && node.arguments.length === 1 && ts.isStringLiteral(node.arguments[0]!)) {
        const asset = repositoryPath(resolve(dirname(file), node.arguments[0]!.text))
        if (asset.startsWith('berry-ui/shared/assets/') && /\.(png|jpe?g|webp)$/.test(asset) && existsSync(asset)) {dependencies.push(asset); return}
      }
      let specifier: ts.Expression | undefined
      if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) specifier = node.moduleSpecifier
      else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
        specifier = node.arguments[0]
        // Only host code that owns executable loading may resolve a module at run time.
        // The package host, portable UI loader and terminal presentations load modules supplied by the host.
        if ((!specifier || !ts.isStringLiteral(specifier)) && file !== 'adapters/runners/js.ts' && file !== 'berry-ui/shared/article-assets.ts' && !agentTerminalUI(file)) throw new Error(`${file}: computed imports are not permitted`)
      }
      if (specifier && ts.isStringLiteral(specifier)) {
        const text = specifier.text
        const relativeImport = text.startsWith('.'), repositoryImport = relativeImport || text.startsWith('berry-runtime/')
        let target = relativeImport ? repositoryPath(resolve(dirname(file), text)) : repositoryImport ? text.slice('berry-runtime/'.length) : text
        if (relativeImport && !existsSync(target)) {
          const extensions = /\.native\.tsx?$/.test(file) ? ['.native.ts', '.native.tsx', '.ts', '.tsx'] : ['.ts', '.tsx']
          target = extensions.map(extension => target + extension).find(candidate => existsSync(candidate)) ?? target
        }
        if (repositoryImport) {
          if (!existsSync(target)) throw new Error(`${file}: missing repository module: ${target}`)
          target = repositoryPath(realpathSync(target))
          dependencies.push(target)
        }
        if (/\.native\.tsx?$/.test(file) && target.startsWith('berry-ui/shared/platform/') && !/\.native\.tsx?$/.test(target)
          && existsSync(target.replace(/(\.tsx?)$/, '.native$1')))
          throw new Error(`${file}: native code must not import a web platform implementation: ${target}`)
        const typeOnly = ts.isImportDeclaration(node) && node.importClause?.phaseModifier === ts.SyntaxKind.TypeKeyword
          || ts.isExportDeclaration(node) && node.isTypeOnly
        if (file.startsWith('adapters/models/') && file.endsWith('/provider.ts') && target.startsWith('host/') && !typeOnly)
          throw new Error(`${file}: model adapters may import only host contracts as types`)
        if (!allowed(file, target)) throw new Error(`${file} imports outside its boundary: ${target}`)
        if (file === wireProtocol
          && runtimeCore(target) && !['runtime/memory/value.ts', 'runtime/control/access.ts', 'runtime/control/outcome.ts', 'runtime/control/call/notices.ts', 'runtime/control/call/telemetry.ts'].includes(target)
          && !typeOnly)
          throw new Error(`${file}: public wire contracts cannot load runtime owners`)
      }
      if (ts.isIdentifier(node) && ['require', 'eval'].includes(node.text)) throw new Error(`${file}: dynamic loading is not permitted`)
      if (clientPresentation(file) && file !== 'berry-ui/shared/ui/styles.ts' && ts.isPropertyAssignment(node)) {
        const name = node.name.getText(source), value = node.initializer
        if (['fontSize', 'lineHeight', 'letterSpacing', 'borderRadius', 'borderWidth', 'borderTopWidth', 'borderBottomWidth', 'borderLeftWidth', 'borderRightWidth'].includes(name)
          && ts.isNumericLiteral(value) && Number(value.text) !== 0)
          throw new Error(`${file}: ${name} must use the active style; fixed layout geometry is separate from design tokens`)
        if (['color', 'background', 'backgroundColor', 'borderColor', 'shadowColor', 'fontFamily', 'fontWeight'].includes(name)
          && ts.isStringLiteral(value) && (/^#|^rgba?\(/.test(value.text) || ['fontFamily', 'fontWeight'].includes(name)
            && file !== 'berry-ui/shared/platform/glyph.tsx' && !['inherit'].includes(value.text)))
          throw new Error(`${file}: ${name} belongs to ui/styles.ts`)
      }
      if ((file.startsWith('runtime/') || file.startsWith('utils/')) && ts.isIdentifier(node)
        && ['process', 'Date', 'fetch', 'setTimeout', 'setInterval', 'globalThis', 'crypto'].includes(node.text)) {
        throw new Error(`${file}: host capability must be injected: ${node.text}`)
      }
      if ((file.startsWith('runtime/') || file.startsWith('utils/')) && ts.isPropertyAccessExpression(node)
        && ts.isIdentifier(node.expression) && node.expression.text === 'Math' && node.name.text === 'random') {
        throw new Error(`${file}: randomness must be injected`)
      }
      node.forEachChild(visit)
    }
    visit(source)
    graph.set(file, dependencies)
  }

  const done = new Set<string>()
  function acyclic(file: string, path: Set<string>): void {
    if (path.has(file)) throw new Error(`Circular dependency at ${file}`)
    if (done.has(file)) return
    path.add(file)
    for (const target of graph.get(file) ?? []) acyclic(target, path)
    path.delete(file)
    done.add(file)
  }
  for (const file of graph.keys()) acyclic(file, new Set())
  function independent(file: string, seen: Set<string>): void {
    if (seen.has(file)) return
    seen.add(file)
    if (file.startsWith('compilers/')) throw new Error(`Execution subsystem depends on a source compiler: ${[...seen].join(' -> ')}`)
    for (const target of graph.get(file) ?? []) independent(target, seen)
  }
  // Source preparation belongs to the CLI. Execution remains compiler-independent.
  for (const file of graph.keys()) if (file === 'host/ui/host.ts' || file.startsWith('runtime/')) independent(file, new Set())
  console.log(`Architecture checked: ${graph.size} source files, inward dependencies, no cycles`)
} finally { api.close() }
