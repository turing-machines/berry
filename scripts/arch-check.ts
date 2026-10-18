import { existsSync } from 'node:fs'
import { dirname, relative, resolve } from 'node:path'
import { API } from 'typescript/unstable/sync'
import * as ts from 'typescript/unstable/ast'
import {desktopSources} from '../clients/desktop/sources.ts'
import {architectureRoots as roots, architectureConfigurations, architectureSources} from './architecture-sources.ts'

const root = process.cwd()
const graph = new Map<string, string[]>()
const pureUtilities = new Set(['utils/object.ts', 'utils/string.ts', 'utils/template.ts', 'utils/media-type.ts',
  'utils/base64.ts', 'utils/error.ts', 'utils/utf8.ts', 'utils/html.ts', 'utils/markdown.ts', 'utils/log.ts', 'utils/deadlines.ts', 'utils/mp4.ts', 'utils/semaphore.ts', 'utils/node-arguments.ts'])
const nativeIntegrations = new Set(['composition/build.ts',
  'composition/native.ts', 'composition/development.ts', 'composition/package.ts'])
const languageIndependent = ['composition/context.ts', 'composition/ui-host.ts', 'composition/ui-actions.ts',
  'composition/ui-responses.ts', 'composition/hosting.ts', 'composition/session.ts',
  'composition/compose.ts', 'composition/communication.ts', 'composition/service-connections.ts',
  'composition/component-resource.ts']

function allowed(from: string, to: string): boolean {
  if (from.startsWith('clients/desktop/')) return to.startsWith('clients/desktop/') || to.startsWith('node:')
    || ['electron', 'ws'].includes(to)
    || from === 'clients/desktop/main.mjs' && Object.values(desktopSources).some(source => source === to)
  if (from.startsWith('clients/ui-kit/')) return to.startsWith('clients/ui-kit/')
    || ['react', 'react-dom/client', '@json-render/react', '@json-render/react/schema', '@json-render/core', '@json-render/shadcn', '@json-render/shadcn/catalog', 'zod', 'mermaid'].includes(to)
    // Installed catalog cards draw with the app's own reference chip and agent
    // tile; these visual leaves import no runtime owner and send nothing.
    || from === 'clients/ui-kit/client.jsx' && ['clients/app/src/ui/reference-chip.tsx', 'clients/app/src/ui/agent-tile.tsx'].includes(to)
    || from === 'clients/ui-kit/build.mjs' && (to.startsWith('node:') || ['esbuild', 'scripts/build-cache.ts', 'scripts/workload.ts'].includes(to))
  // Visual primitives compose values and callbacks; feature and machine owners
  // cannot leak into this layer, including through type-only imports.
  if (from.startsWith('clients/app/src/ui/')) return to.startsWith('clients/app/src/ui/')
    || ['react', 'react-native', 'clients/shared/storage.ts'].includes(to)
    // One icon owner draws every glyph from the app's own font.
    || from === 'clients/app/src/ui/icon.tsx' && ['@expo/vector-icons/createIconSet', 'clients/app/assets/icons/lucide.ttf'].includes(to)
    || from === 'clients/app/src/ui/style.tsx' && /^clients\/app\/src\/platform\/theme-styles(?:\.native)?\.tsx$/.test(to)
  if (from.startsWith('clients/app/src/platform/') && to.startsWith('clients/app/src/components/')) return false
  // The two concrete WebRTC owners share the same finite candidate snapshot rule.
  if (to === 'adapters/log/queue.ts' && from === 'clients/shared/logging.ts') return true
  if (to === 'adapters/webrtc/gathering.ts') return ['components/webrtc/worker.ts', 'clients/shared/browser-audio.ts'].includes(from)
  // The authenticated application transport borrows Services' public endpoint
  // use and typed refusal. Composition alone supplies the lifecycle owner.
  if (['server/channel.ts', 'server/service-proxy.ts'].includes(from) && to === 'machine/services.ts') return true
  if (['server/protocol.ts', 'server/presentation.ts', 'server/observations.ts', 'server/account.ts', 'server/harnesses.ts'].includes(from)) return to.startsWith('server/')
    || ['machine/memory/json.ts', 'machine/control/call.ts', 'machine/control/execution.ts', 'machine/control/limits.ts', 'machine/installations.ts', 'machine/package.ts',
      'machine/ports/port.ts', 'machine/ports/content.ts', 'machine/updates.ts', 'machine/ui/components.ts', 'machine/ui/content.ts', 'machine/services.ts', 'machine/schedules.ts',
      'machine/components.ts', 'machine/agents.ts', 'machine/agent-welcome.ts', 'machine/icon.ts', 'machine/secrets.ts', 'machine/ui/input.ts', 'machine/ui/interaction.ts', 'machine/retrieval.ts'].includes(to) || from === 'server/account.ts' && ['@berry/cloud-client/mailboxes', '@berry/cloud-client/machines'].includes(to)
  if (from.startsWith('clients/app/') && to === 'machine/secret-names.ts') return true
  if (from === 'clients/app/src/browser-account.ts' && to === '@berry/cloud-client/machines') return true
  // The Cloud API table is the one source of account service paths (cloud/docs/API.md).
  if (['composition/cloud-account.ts', 'clients/app/src/browser-account.ts', 'clients/shared/account-session.ts', 'clients/shared/connection.ts'].includes(from)
    && to === '@berry/cloud-client/api') return true
  if (['composition/cloud-account.ts', 'adapters/models/cloud-operation.ts', 'components/models/account.ts', 'components/openrouter/component.ts', 'components/openrouter/cloud-generation.ts',
    'components/openrouter/cloud-classification.ts', 'components/openrouter/cloud-media.ts', 'components/mail/cloud.ts', 'components/mail/cloud-component.ts',
    'components/gemini-live/cloud.ts', 'components/gemini-live/component.ts'].includes(from) && to === '@berry/cloud-client/gateway') return true
  if (['composition/cloud-account.ts', 'composition/serve.ts', 'composition/components.ts', 'composition/host-pool-server.ts'].includes(from) && to === '@berry/cloud-client/machines') return true
  if (from === 'composition/cloud-account.ts' && to === '@berry/cloud-client') return true
  if (from === 'components/gemini-live/cloud.ts' && to === '@berry/cloud-client/live') return true
  if (from === 'components/webrtc/component.ts' && to === '@berry/cloud-client/turn') return true
  if (from === 'components/openrouter/cloud-generation.ts' && to === '@berry/cloud-client/chat') return true
  if (from === 'components/openrouter/cloud-classification.ts' && to === '@berry/cloud-client/classification') return true
  if (from === 'components/openrouter/cloud-media.ts' && to === '@berry/cloud-client/files') return true
  if (['composition/cloud-account.ts', 'server/account.ts', 'clients/app/src/components/account-mail.tsx', 'components/mail/cloud.ts'].includes(from)
    && to === '@berry/cloud-client/mailboxes') return true
  if (from === 'machine/resource.ts') return false
  if (from === 'machine/browser.ts') return ['machine/resource.ts', 'machine/control/tool.ts', 'machine/control/step.ts'].includes(to)
  if (to === 'components/secrets/vault.ts') return from === 'components/secrets/component.ts'
  if (to === 'adapters/secrets/vault.ts' || to === 'composition/secrets.ts') return false
  if (from.startsWith('composition/') && to.startsWith('native/') && !nativeIntegrations.has(from)) return false
  if (from === 'composition/session.ts' && (to.startsWith('composition/ui-') || to.startsWith('machine/ui/') || to.startsWith('server/'))) return false
  if (to.startsWith('evals/')) return false
  if (to.startsWith('berry/') || to.startsWith('../')) return false
  if (from.startsWith('bench/')) return to.startsWith('node:') || to === 'yaml' || to.startsWith('composition/')
    || to.startsWith('adapters/') || to.startsWith('components/computer/') || to.startsWith('utils/')
    || ['machine/machine.ts', 'machine/control/step.ts', 'components/openrouter/component.ts', 'machine/models/cost.ts'].includes(to)
  if (from.startsWith('utils/')) return pureUtilities.has(to) || from === 'utils/yaml.ts' && to === 'yaml'
    || from === 'utils/json-path.ts' && to === 'jsonpath-rfc9535/parser'
  if (to.startsWith('utils/')) return pureUtilities.has(to)
    || to === 'utils/yaml.ts' && (from.startsWith('native/') || from.startsWith('composition/') || from === 'components/descriptor.ts' || from === 'components/models/descriptions.ts' || from === 'components/gemini-media/provider.mjs')
    || to === 'utils/json-path.ts' && (from.startsWith('native/') || ['composition/execution-data.ts', 'composition/machine-description.ts', 'composition/user-profile.ts'].includes(from))
  if (from.startsWith('clients/shared/')) return to.startsWith('clients/shared/') || ['eventsource-parser', 'server/protocol.ts', 'server/observations.ts', 'machine/memory/value.ts', 'machine/ports/destination.ts'].includes(to)
    || from === 'clients/shared/connection.ts' && to === '@berry/cloud-client/machines'
  if (from.startsWith('clients/app/')) {
    // Read-only Port output profiles; neither exposes runtime owners or ACP.
    if (['machine/ports/report.ts', 'machine/ports/commands.ts', 'machine/ports/settings.ts', 'machine/ports/activity.ts', 'machine/ports/transcript.ts', 'machine/ui/navigation.ts', 'machine/memory/reference.ts'].includes(to)) return true
    if (['server/protocol.ts', 'server/presentation.ts', 'server/account.ts', 'server/observations.ts', 'server/harnesses.ts'].includes(to)) return true
    if (to.startsWith('clients/app/') || to.startsWith('clients/shared/')) return true
    if (['machine/machine.ts', 'machine/agents.ts', 'machine/services.ts', 'machine/schedules.ts', 'machine/components.ts', 'machine/component-capabilities.ts', 'machine/secrets.ts', 'machine/control/tool-definition.ts', 'machine/memory/value.ts', 'machine/memory/json.ts', 'machine/ports/content.ts', 'machine/ports/annotation.ts', 'machine/ports/destination.ts', 'machine/ui/content.ts', 'machine/ui/input.ts', 'machine/ui/interaction.ts', 'machine/ui/components.ts', 'machine/icon.ts'].includes(to)) return true
    if (from === 'clients/app/src/platform/mcp-app.ts') return ['@modelcontextprotocol/ext-apps/app-bridge', '@modelcontextprotocol/client'].includes(to)
    // The host's style crosses into MCP Apps as the specification's own variables.
    if (from === 'clients/app/src/platform/mcp-styles.ts') return to === '@modelcontextprotocol/ext-apps/app-bridge'
    if (from === 'clients/app/src/markdown.ts') return to === 'markdown-it' || to.startsWith('markdown-it/')
    if (from === 'clients/app/src/platform/code.tsx' && to === 'highlight.js/lib/common') return true
    // A selection's frame and its comment field render inside the content they comment on.
    if (from === 'clients/app/src/platform/selection-comment.tsx' && to === 'react-dom') return true
    if (from.startsWith('clients/app/src/platform/') && (to.startsWith('expo/') || to.startsWith('expo-') || to === '@react-native-async-storage/async-storage' || to === 'react-native-webview')) return true
    return ['react', 'react-native', 'react-native-safe-area-context'].includes(to) || from === 'clients/app/index.ts' && to === 'expo'
  }
  if (from.startsWith('machine/memory/')) return to.startsWith('machine/memory/') || to === 'node:crypto'
  if (from.startsWith('machine/history/')) return to.startsWith('machine/history/') || to.startsWith('machine/memory/')
  if (from === 'machine/control/schema-document.ts' && ['ajv', 'ajv/dist/2020.js', 'ajv-formats/dist/formats.js'].includes(to)) return true
  if (from.startsWith('machine/control/')) return to.startsWith('machine/history/') || to.startsWith('machine/memory/') || to.startsWith('machine/control/') || to.startsWith('machine/ports/')
  if (from.startsWith('machine/ports/')) return to.startsWith('machine/ports/') || ['machine/memory/value.ts', 'machine/memory/reference.ts'].includes(to)
  if (from.startsWith('machine/ui/')) return to.startsWith('machine/ui/') || to.startsWith('machine/memory/')
    || ['machine/history/state.ts', 'machine/control/clock.ts', 'machine/control/tool-definition.ts', 'machine/control/limits.ts'].includes(to)
  if (from.startsWith('machine/context/')) return to.startsWith('machine/context/')
    || to.startsWith('machine/memory/')
    || ['machine/models/generation.ts', 'machine/models/classification.ts', 'machine/models/constraints.ts', 'machine/models/usage.ts', 'machine/memory/value.ts', 'machine/memory/memory.ts', 'machine/ports/port.ts', 'machine/ports/content.ts', 'machine/ports/annotation.ts'].includes(to)
  if (from.startsWith('machine/models/')) return to.startsWith('machine/models/') || to.startsWith('machine/memory/') || [
    'machine/resource.ts', 'machine/audio-attachment.ts', 'machine/money.ts',
    'machine/control/tool.ts', 'machine/control/tool-definition.ts', 'machine/control/step.ts', 'machine/control/bindings.ts',
    'machine/control/call.ts', 'machine/control/limits.ts', 'machine/control/clock.ts', 'machine/memory/value.ts', 'machine/ports/port.ts',
  ].includes(to)
  if (from.startsWith('machine/')) return to.startsWith('machine/')
  if (from.startsWith('server/')) return to.startsWith('node:') || to.startsWith('server/')
    || ['machine/machine.ts', 'machine/agents.ts', 'machine/memory/value.ts', 'machine/memory/bundle.ts', 'machine/control/clock.ts', 'machine/control/limits.ts', 'machine/ports/port.ts', 'machine/content-resources.ts', 'machine/files.ts'].includes(to)
  if (from.startsWith('native/')) return from === 'native/parse.ts' && to === 'acorn' || to.startsWith('native/')
    || (to.startsWith('machine/') && !['machine/machine.ts', 'machine/endpoint.ts', 'machine/services.ts', 'machine/schedules.ts', 'machine/observations.ts', 'machine/agents.ts', 'machine/control/control.ts', 'machine/control/execution.ts', 'machine/history/history.ts'].includes(to))
  if ((from.startsWith('adapters/models/') || from.startsWith('components/openrouter/') && from !== 'components/openrouter/component.ts') && (to.startsWith('adapters/minimax/') || to.startsWith('adapters/deepseek/'))) return false
  if (from === 'components/module.ts' && to === 'components/package.ts') return true
  if (from.startsWith('components/computer/') && ['components/sandbox/component.ts', 'components/sandbox/contract.ts', 'components/sandbox/resource.ts'].includes(to)) return true
  if (from === 'components/ffmpeg/component.ts' && to === 'components/computer/contract.ts') return true
  if (from === 'components/sandbox/component.ts' && to === 'components/computer/contract.ts') return true
  if (from === 'components/sdk.ts' && ['components/computer/contract.ts', 'components/mail/component.ts', 'components/web/search-component.ts'].includes(to)) return true
  // Integrations reuse the protocol owners; the generic MCP component does not
  // import concrete consumers or acquire their vendor configuration.
  if (from.startsWith('components/') && ['components/mcp/connections.ts', 'components/mcp/authorization.ts'].includes(to)) return true
  if (from.startsWith('components/')) return to.startsWith('node:') || to.startsWith('adapters/') || to.startsWith('server/')
    || to.startsWith('components/' + from.split('/')[1] + '/')
    || ['components/contracts.ts', 'components/host.ts', 'components/descriptor.ts', 'components/profile.ts', 'components/models/provider.ts', 'components/models/credential.ts', 'components/models/descriptions.ts', 'components/models/account.ts'].includes(to)
    || from === 'components/host.ts' && to === 'components/sandbox/contract.ts'
    || from.startsWith('components/openrouter/') && ['components/anthropic/dialect.ts', 'components/anthropic/output.ts'].includes(to)
    || from.startsWith('components/openrouter/') && ['openai', '@typesafe-ai/sdk'].includes(to)
    || from.startsWith('components/tei/') && to === 'openai'
    || from.startsWith('components/higgsfield/') && to === '@higgsfield/client/v2'
    || from.startsWith('components/openai-realtime/') && ['openai/realtime/ws', 'openai/resources/realtime/realtime'].includes(to)
    || (from.startsWith('components/gemini-live/') || from.startsWith('components/gemini-media/')) && to === '@google/genai'
    || from.startsWith('components/anthropic/') && to === '@anthropic-ai/sdk'
    || from.startsWith('components/web/') && ['htmlparser2', 'html-to-text'].includes(to)
    || from.startsWith('components/mcp/') && ['components/computer/contract.ts'].includes(to)
    || from.startsWith('components/acp/') && ['components/computer/contract.ts', '@agentclientprotocol/sdk'].includes(to)
    || from.startsWith('components/mcp/') && ['@modelcontextprotocol/client', '@modelcontextprotocol/core'].includes(to)
    || from === 'components/computer/pty.ts' && ['node-pty', '@xterm/headless', '@xterm/addon-serialize'].includes(to)
    || from.startsWith('components/browser/') && (['@playwright/mcp', 'playwright-core'].includes(to) || to.startsWith('@modelcontextprotocol/sdk/'))
    // A hosted machine's sandbox worker locates the browser it launches there.
    || from === 'components/computer/host-worker.ts' && to === 'playwright-core'
    || (to.startsWith('machine/') && !['machine/machine.ts', 'machine/control/control.ts', 'machine/control/execution.ts', 'machine/history/history.ts'].includes(to))
  if (from === 'adapters/http/egress.ts' && to === 'undici') return true
  if (from.startsWith('adapters/')) return to.startsWith('node:') || to.startsWith('adapters/')
    || from === 'adapters/http/events.ts' && to === 'eventsource-parser'
    || from === 'adapters/oauth/client.ts' && ['@modelcontextprotocol/client', '@modelcontextprotocol/core'].includes(to)
    || from === 'adapters/packages/archive.ts' && to === 'yauzl'
    // One owner decodes and encodes raster images for every host.
    || from === 'adapters/images/image.ts' && to === 'sharp'
    || from.startsWith('adapters/code/') && to === 'quickjs-emscripten'
    || from.startsWith('adapters/mcp-app/') && to === '@modelcontextprotocol/sdk/types.js'
    || from.startsWith('adapters/mcp/') && ['@modelcontextprotocol/client', '@modelcontextprotocol/core', '@modelcontextprotocol/server', '@modelcontextprotocol/server/stdio', '@modelcontextprotocol/node'].includes(to)
    || from.startsWith('adapters/ag-ui/') && to === '@ag-ui/core/schemas'
    || (from.startsWith('adapters/a2ui/') || from.startsWith('adapters/json-render/')) && ['ajv/dist/2020.js', 'ajv-formats/dist/formats.js'].includes(to)
    || (to.startsWith('machine/') && !['machine/machine.ts', 'machine/control/control.ts', 'machine/control/execution.ts', 'machine/history/history.ts'].includes(to))
  if (from.startsWith('bundles/')) return to.startsWith('bundles/') || [
    'machine/control/tool.ts', 'machine/control/tool-definition.ts', 'machine/control/step.ts',
    'machine/control/call.ts', 'machine/memory/value.ts',
    'machine/models/catalog.ts', 'machine/models/resource.ts', 'machine/models/classification.ts', 'machine/models/generation.ts', 'machine/models/request.ts',
    'machine/ports/port.ts',
  ].includes(to)
  if (from.startsWith('clients/')) return to.startsWith('clients/') || to.startsWith('composition/')
    || ['machine/memory/bundle.ts', 'machine/memory/value.ts'].includes(to) || to.startsWith('node:')
  return from.startsWith('composition/') && (to.startsWith('node:') || roots.some(area => to.startsWith(`${area}/`) && !area.startsWith('clients/') && !area.startsWith('bench/')))
}

const api = new API({ cwd: root })
try {
  const snapshot = api.updateSnapshot({ openProjects: architectureConfigurations.map(path => resolve(path)) })
  const project = snapshot.getProject(resolve('tsconfig.json'))!
  const client = snapshot.getProject(resolve('clients/app/tsconfig.json'))!
  const desktop = snapshot.getProject(resolve('clients/tsconfig.architecture.json'))!
  const {javascript, files} = architectureSources(root)
  for (const file of files) {
    const dependencies: string[] = []
    const source = (file.startsWith('clients/app/') ? client : javascript.includes(file) ? desktop : project).program.getSourceFile(resolve(file))
    if (!source) throw new Error(`Source is outside the checked project: ${file}`)
    function visit(node: ts.Node): void {
      if (file === 'clients/desktop/preload.cjs' && ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'require') {
        if (node.arguments.length !== 1 || !ts.isStringLiteral(node.arguments[0]!) || node.arguments[0]!.text !== 'electron')
          throw new Error(`${file}: preload may only require its Electron bridge`)
        return
      }
      // Metro requires literal asset references. This exception admits image
      // bytes under the client asset directory, never computed code loading.
      if (file.startsWith('clients/app/') && ts.isCallExpression(node) && ts.isIdentifier(node.expression)
        && node.expression.text === 'require' && node.arguments.length === 1 && ts.isStringLiteral(node.arguments[0]!)) {
        const asset = relative(root, resolve(dirname(file), node.arguments[0]!.text))
        if (asset.startsWith('clients/app/assets/') && /\.(png|jpe?g|webp)$/.test(asset) && existsSync(asset)) {dependencies.push(asset); return}
      }
      let specifier: ts.Expression | undefined
      if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) specifier = node.moduleSpecifier
      else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
        specifier = node.arguments[0]
        if ((!specifier || !ts.isStringLiteral(specifier)) && !['components/module.ts', 'composition/distribution.ts'].includes(file)) throw new Error(`${file}: computed imports are not permitted`)
      }
      if (specifier && ts.isStringLiteral(specifier)) {
        const text = specifier.text
        let target = text.startsWith('.') ? relative(root, resolve(dirname(file), text)) : text
        if (target.startsWith('clients/desktop/generated/')) {
          const name = target.slice('clients/desktop/generated/'.length)
          if (!Object.hasOwn(desktopSources, name)) throw new Error(`${file}: Unknown desktop generated source: ${target}`)
          target = desktopSources[name as keyof typeof desktopSources]
          if (!existsSync(target)) throw new Error(`${file}: Missing canonical desktop source: ${target}`)
        }
        if (text.startsWith('.') && !existsSync(target)) {
          const extensions = /\.native\.tsx?$/.test(file) ? ['.native.ts', '.native.tsx', '.ts', '.tsx'] : ['.ts', '.tsx']
          target = extensions.map(extension => target + extension).find(candidate => existsSync(candidate)) ?? target
        }
        if (/\.native\.tsx?$/.test(file) && target.startsWith('clients/app/src/platform/') && !/\.native\.tsx?$/.test(target)
          && existsSync(target.replace(/(\.tsx?)$/, '.native$1')))
          throw new Error(`${file}: native code must not import a web platform implementation: ${target}`)
        if (file.startsWith('clients/') && ['machine/machine.ts', 'machine/agents.ts', 'machine/services.ts', 'machine/schedules.ts', 'machine/components.ts', 'machine/control/tool-definition.ts', 'machine/memory/value.ts'].includes(target)
          && !(ts.isImportDeclaration(node) && node.importClause?.phaseModifier === ts.SyntaxKind.TypeKeyword)) throw new Error(`${file}: machine implementation imports must be type-only`)
        if (!allowed(file, target)) throw new Error(`${file} imports outside its boundary: ${target}`)
        if (['server/protocol.ts', 'server/presentation.ts', 'server/observations.ts', 'server/account.ts', 'server/harnesses.ts'].includes(file)
          && target.startsWith('machine/') && !['machine/memory/json.ts', 'machine/ports/content.ts', 'machine/ui/content.ts', 'machine/ui/interaction.ts', 'machine/agent-welcome.ts', 'machine/icon.ts'].includes(target)
          && !(ts.isImportDeclaration(node) && node.importClause?.phaseModifier === ts.SyntaxKind.TypeKeyword))
          throw new Error(`${file}: public wire contracts cannot load machine owners`)
        if (text.startsWith('.')) dependencies.push(target)
      }
      if (ts.isIdentifier(node) && ['require', 'eval'].includes(node.text)) throw new Error(`${file}: dynamic loading is not permitted`)
      if ((file.startsWith('machine/') || file.startsWith('native/') || file.startsWith('utils/')) && ts.isIdentifier(node)
        && ['process', 'Date', 'fetch', 'setTimeout', 'setInterval', 'globalThis'].includes(node.text)) {
        throw new Error(`${file}: host capability must be injected: ${node.text}`)
      }
      if ((file.startsWith('machine/') || file.startsWith('native/') || file.startsWith('utils/')) && ts.isPropertyAccessExpression(node)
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
    if (file.startsWith('native/')) throw new Error(`Language-independent subsystem depends on native implementation: ${[...seen].join(' -> ')}`)
    for (const target of graph.get(file) ?? []) independent(target, seen)
  }
  for (const file of languageIndependent) independent(file, new Set())
  console.log(`Architecture checked: ${graph.size} source files, inward dependencies, no cycles`)
} finally { api.close() }
