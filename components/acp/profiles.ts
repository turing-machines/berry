import {readFileSync} from 'node:fs'
import type {RuntimeProfile} from '../../adapters/discovery/executables.ts'
import type {AgentWelcome} from '../../machine/agent-welcome.ts'
import type {Icon} from '../../machine/icon.ts'

// Each agent's own icon from the ACP registry (agentclientprotocol/registry,
// Apache-2.0, b97b762), drawn on a light and a dark tile as MCP Icon themes.
function registryIcons(id: string): readonly Icon[] {
  const svg = readFileSync(new URL(`./icons/${id}.svg`, import.meta.url), 'utf8')
  const viewBox = /<svg[^>]*\sviewBox="([^"]+)"/u.exec(svg)?.[1]
  if (!viewBox) throw new Error('Agent icon has no view box: ' + id)
  const body = svg.replace(/^[\s\S]*?<svg[^>]*>/u, '').replace(/<\/svg>\s*$/u, '')
  const tile = (theme: 'light' | 'dark', ground: string, ink: string): Icon => ({theme, mimeType: 'image/svg+xml', src: 'data:image/svg+xml;base64,'
    + Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="19" fill="${ground}"/><svg x="16" y="16" width="32" height="32" viewBox="${viewBox}" color="${ink}">${body}</svg></svg>`).toString('base64')})
  return [tile('light', '#F1F1F3', '#18181B'), tile('dark', '#2C2C30', '#F4F4F5')]
}
import {claudeAuthCorrection, type BridgeCorrection} from './bridges/release.ts'

// These describe integrations shipped in this exact distribution. They are not
// a second inventory of installed agents, and scanning never executes them.
export abstract class HarnessProfile {
  abstract readonly id: string
  abstract readonly title: string
  // What the person reads about the agent and how its first conversation opens.
  abstract readonly description: string
  get icons(): readonly Icon[] {return registryIcons(this.id)}
  get welcome(): AgentWelcome {
    return {text: `${this.title} is ready. What should we make?`, suggestions: [
      'Make a simple web page about my favorite recipes',
      'Write a small script that renames my photos by date',
      'Explain what is in my working folder',
    ]}
  }
  abstract readonly commands: readonly string[]
  abstract readonly bridge: Readonly<{package: string; version: string; executableVariable: string}> | undefined
  readonly bridgeCorrection: BridgeCorrection | undefined = undefined
  readonly args: readonly string[] = []
  readonly embeddedResources: readonly ('text' | 'blob')[] = ['text', 'blob']
  get windowsCommands(): readonly string[] {return this.commands.map(command => command + '.exe')}
  get discovery(): RuntimeProfile {
    return {id: this.id, title: this.title, args: this.args, commands: {
      linux: this.commands, darwin: this.commands,
      win32: this.windowsCommands,
    }}
  }
}

export class CodexProfile extends HarnessProfile {
  readonly id = 'codex'
  readonly title = 'Codex'
  readonly description = 'Codex from OpenAI writes, runs and fixes code in your working folder.'
  readonly commands = ['codex']
  readonly bridge = {package: '@agentclientprotocol/codex-acp', version: '2.1.1', executableVariable: 'CODEX_PATH'}
  override get windowsCommands() {return ['codex.exe', 'codex.cmd']}
}

export class ClaudeCodeProfile extends HarnessProfile {
  readonly id = 'claude'
  readonly title = 'Claude Code'
  readonly description = 'Claude Code from Anthropic writes, runs and fixes code in your working folder.'
  readonly commands = ['claude']
  readonly bridge = {package: '@agentclientprotocol/claude-agent-acp', version: '0.88.0', executableVariable: 'CLAUDE_CODE_EXECUTABLE'}
  override readonly bridgeCorrection = claudeAuthCorrection
  // This exact bridge advertises embeddedContext but drops opaque blobs.
  // Narrow its supported input instead of silently losing an attachment.
  override readonly embeddedResources = ['text'] as const
}

export class OpenCodeProfile extends HarnessProfile {
  readonly id = 'opencode'
  readonly title = 'OpenCode'
  readonly description = 'OpenCode writes, runs and fixes code in your working folder.'
  readonly commands = ['opencode']
  readonly bridge = undefined
  override readonly args = ['acp']
}

export class GeminiCLIProfile extends HarnessProfile {
  readonly id = 'gemini'
  readonly title = 'Gemini CLI'
  readonly description = 'Gemini CLI from Google writes, runs and fixes code in your working folder.'
  readonly commands = ['gemini']
  readonly bridge = undefined
  override readonly args = ['--acp']
}

export const harnessProfiles: readonly HarnessProfile[] = Object.freeze([
  new CodexProfile(), new ClaudeCodeProfile(), new OpenCodeProfile(), new GeminiCLIProfile(),
])
