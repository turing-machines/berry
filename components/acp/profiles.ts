import {readFileSync} from 'node:fs'
import type {RuntimeProfile} from '../../adapters/discovery/executables.ts'
import {Binary, NpmPackage, PythonPackage, UnixLauncher, mergeLocations, type Distribution} from '../../adapters/discovery/distributions.ts'
import type {Location} from '../../adapters/discovery/search-paths.ts'
import type {AgentWelcome} from '../../machine/agent-welcome.ts'
import type {Icon} from '../../machine/icon.ts'
import {claudeAuthCorrection, type BridgeCorrection} from './bridges/release.ts'

// An agent's own icon file. A glyph from the ACP registry (agentclientprotocol/
// registry, Apache-2.0, d12ae29) is drawn on a light and a dark tile as MCP Icon
// themes; a vendor's finished app icon is used as it is.
type IconFile = Readonly<{file: string; tile: boolean}>
function profileIcons({file, tile}: IconFile): readonly Icon[] {
  const bytes = readFileSync(new URL(`./icons/${file}`, import.meta.url))
  const mimeType = file.endsWith('.png') ? 'image/png' : 'image/svg+xml'
  if (!tile) return [{mimeType, src: `data:${mimeType};base64,` + bytes.toString('base64')}]
  const svg = bytes.toString('utf8'), viewBox = /<svg[^>]*\sviewBox="([^"]+)"/u.exec(svg)?.[1]
  if (!viewBox) throw new Error('Agent icon has no view box: ' + file)
  const body = svg.replace(/^[\s\S]*?<svg[^>]*>/u, '').replace(/<\/svg>\s*$/u, '')
  const tiled = (theme: 'light' | 'dark', ground: string, ink: string): Icon => ({theme, mimeType, src: 'data:image/svg+xml;base64,'
    + Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="19" fill="${ground}"/><svg x="16" y="16" width="32" height="32" viewBox="${viewBox}" color="${ink}">${body}</svg></svg>`).toString('base64')})
  return [tiled('light', '#F1F1F3', '#18181B'), tiled('dark', '#2C2C30', '#F4F4F5')]
}
const home = (...path: string[]): Location => ({folder: 'home', path})
const variable = (name: string, ...path: string[]): Location => ({variable: name, path})

// These describe integrations shipped in this exact distribution. They are not
// a second inventory of installed agents, and scanning never executes them.
// Each speaks ACP itself with `args`, or through a shipped bridge. Commands,
// install locations and ACP arguments follow each vendor's own installer and
// documentation and the ACP registry (d12ae29), as checked on 2026-10-16.
export abstract class HarnessProfile {
  abstract readonly id: string
  abstract readonly title: string
  // What the person reads about the agent and how its first conversation opens.
  abstract readonly description: string
  get icon(): IconFile | undefined {return {file: this.id + '.svg', tile: true}}
  get icons(): readonly Icon[] | undefined {return this.icon && profileIcons(this.icon)}
  get welcome(): AgentWelcome {
    return {text: `${this.title} is ready. What should we make?`, suggestions: [
      'Make a simple web page about my favorite recipes',
      'Write a small script that renames my photos by date',
      'Explain what is in my working folder',
    ]}
  }
  abstract readonly commands: readonly string[]
  // How this agent is installed; discovery derives entrypoints and locations.
  abstract readonly distributions: readonly Distribution[]
  readonly bridge: Readonly<{package: string; version: string; executableVariable: string}> | undefined = undefined
  readonly bridgeCorrection: BridgeCorrection | undefined = undefined
  readonly args: readonly string[] = []
  readonly embeddedResources: readonly ('text' | 'blob')[] = ['text', 'blob']
  get windowsCommands(): readonly string[] {
    return [...new Set(this.commands.flatMap(command => this.distributions.flatMap(item => item.windowsCommands(command))))]
  }
  get discovery(): RuntimeProfile {
    // A bridge receives the entrypoint path and starts it itself, so only a
    // directly launched agent resolves a Windows npm shim to its Node script.
    const packages = this.bridge ? [] : [...new Set(this.distributions.flatMap(item => item.packages))]
    const locations = mergeLocations(this.distributions)
    return {id: this.id, title: this.title, args: this.args, commands: {
      linux: this.commands, darwin: this.commands,
      win32: this.windowsCommands,
    }, ...(packages.length ? {packages} : {}), ...(Object.keys(locations).length ? {locations} : {})}
  }
}

export class CodexProfile extends HarnessProfile {
  readonly id = 'codex'
  readonly title = 'Codex'
  readonly description = 'Codex from OpenAI writes, runs and fixes code in your working folder.'
  readonly commands = ['codex']
  // The standalone installer honours CODEX_INSTALL_DIR (default ~/.local/bin;
  // Windows %LOCALAPPDATA%\Programs\OpenAI\Codex\bin). The bridge starts the
  // Windows npm shim through its own shell.
  readonly distributions = [new Binary({linux: [variable('CODEX_INSTALL_DIR')], darwin: [variable('CODEX_INSTALL_DIR')],
    win32: [variable('CODEX_INSTALL_DIR'), {folder: 'localappdata', path: ['Programs', 'OpenAI', 'Codex', 'bin']}]}), new NpmPackage('@openai/codex')]
  override readonly bridge = {package: '@agentclientprotocol/codex-acp', version: '2.1.1', executableVariable: 'CODEX_PATH'}
}

export class ClaudeCodeProfile extends HarnessProfile {
  readonly id = 'claude'
  readonly title = 'Claude Code'
  readonly description = 'Claude Code from Anthropic writes, runs and fixes code in your working folder.'
  readonly commands = ['claude']
  // The native installer writes ~/.local/bin/claude (Windows %USERPROFILE%\.local\bin\claude.exe).
  readonly distributions = [new Binary(), new NpmPackage('@anthropic-ai/claude-code', ['bin'])]
  override readonly bridge = {package: '@agentclientprotocol/claude-agent-acp', version: '0.88.0', executableVariable: 'CLAUDE_CODE_EXECUTABLE'}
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
  // Both the version 1 and version 2 install scripts write ~/.opencode/bin.
  readonly distributions = [new Binary({linux: [home('.opencode', 'bin')], darwin: [home('.opencode', 'bin')], win32: [home('.opencode', 'bin')]}),
    new NpmPackage('opencode-ai', ['bin']), new NpmPackage('@opencode/cli', ['bin'])]
  override readonly args = ['acp']
}

export class GeminiCLIProfile extends HarnessProfile {
  readonly id = 'gemini'
  readonly title = 'Gemini CLI'
  readonly description = 'Gemini CLI from Google writes, runs and fixes code in your working folder.'
  readonly commands = ['gemini']
  readonly distributions = [new NpmPackage('@google/gemini-cli')]
  override readonly args = ['--acp']
}

export class QwenCodeProfile extends HarnessProfile {
  readonly id = 'qwen'
  readonly title = 'Qwen Code'
  readonly description = 'Qwen Code from Alibaba writes, runs and fixes code in your working folder.'
  readonly commands = ['qwen']
  readonly distributions = [new NpmPackage('@qwen-code/qwen-code'), new UnixLauncher({linux: [variable('QWEN_INSTALL_BIN_DIR'), variable('QWEN_INSTALL_ROOT', 'bin')],
    darwin: [variable('QWEN_INSTALL_BIN_DIR'), variable('QWEN_INSTALL_ROOT', 'bin')]})]
  override readonly args = ['--acp', '--experimental-skills']
}

export class CopilotProfile extends HarnessProfile {
  readonly id = 'copilot'
  readonly title = 'GitHub Copilot'
  readonly description = 'GitHub Copilot writes, runs and fixes code in your working folder.'
  readonly commands = ['copilot']
  readonly distributions = [new NpmPackage('@github/copilot'), new Binary()]
  override readonly args = ['--acp']
}

export class CursorProfile extends HarnessProfile {
  readonly id = 'cursor'
  readonly title = 'Cursor'
  readonly description = 'The Cursor agent writes, runs and fixes code in your working folder.'
  // The installer links both `agent` and `cursor-agent`; only the latter names Cursor.
  readonly commands = ['cursor-agent']
  readonly distributions = [new UnixLauncher()]
  override readonly args = ['acp']
}

export class GooseProfile extends HarnessProfile {
  readonly id = 'goose'
  readonly title = 'Goose'
  readonly description = 'Goose works on engineering tasks with you in your working folder.'
  readonly commands = ['goose']
  readonly distributions = [new Binary({linux: [variable('GOOSE_BIN_DIR')], darwin: [variable('GOOSE_BIN_DIR')],
    win32: [variable('GOOSE_BIN_DIR'), home('goose')]})]
  override readonly args = ['acp']
}

export class KimiProfile extends HarnessProfile {
  readonly id = 'kimi'
  readonly title = 'Kimi Code'
  readonly description = 'Kimi Code from Moonshot AI writes, runs and fixes code in your working folder.'
  readonly commands = ['kimi']
  // Kimi Code's installer honours KIMI_INSTALL_DIR (default ~/.kimi-code); the
  // archived Python Kimi CLI it replaces was a uv tool with the same command.
  readonly distributions = [new Binary({linux: [variable('KIMI_INSTALL_DIR', 'bin'), home('.kimi-code', 'bin')], darwin: [variable('KIMI_INSTALL_DIR', 'bin'), home('.kimi-code', 'bin')],
    win32: [variable('KIMI_INSTALL_DIR', 'bin'), home('.kimi-code', 'bin')]}), new NpmPackage('@moonshot-ai/kimi-code'), new PythonPackage()]
  override readonly args = ['acp']
}

export class MistralVibeProfile extends HarnessProfile {
  readonly id = 'vibe'
  readonly title = 'Mistral Vibe'
  readonly description = 'Mistral Vibe writes, runs and fixes code in your working folder.'
  // Vibe serves ACP from its own `vibe-acp` entry point.
  readonly commands = ['vibe-acp']
  readonly distributions = [new PythonPackage(), new Binary()]
}

export class HermesProfile extends HarnessProfile {
  readonly id = 'hermes'
  readonly title = 'Hermes Agent'
  readonly description = 'Hermes Agent from Nous Research works on your tasks and remembers what it learns.'
  override get icon() {return {file: 'hermes.png', tile: false}}
  readonly commands = ['hermes']
  // The installer keeps launchers in its checkout (POSIX) or HERMES_HOME\bin
  // (Windows, default %LOCALAPPDATA%\hermes) and links ~/.local/bin. Earlier
  // installers left them in the checkout's virtual environment.
  readonly distributions = [new PythonPackage({
    linux: [variable('HERMES_HOME', 'hermes-agent', '.hermes', 'bin'), home('.hermes', 'hermes-agent', '.hermes', 'bin'), home('.hermes', 'hermes-agent', 'venv', 'bin')],
    darwin: [variable('HERMES_HOME', 'hermes-agent', '.hermes', 'bin'), home('.hermes', 'hermes-agent', '.hermes', 'bin'), home('.hermes', 'hermes-agent', 'venv', 'bin')],
    win32: [variable('HERMES_HOME', 'bin'), {folder: 'localappdata', path: ['hermes', 'bin']}, {folder: 'localappdata', path: ['hermes', 'hermes-agent', 'venv', 'Scripts']}]})]
  override readonly args = ['acp']
}

export class OpenClawProfile extends HarnessProfile {
  readonly id = 'openclaw'
  readonly title = 'OpenClaw'
  readonly description = 'OpenClaw, your personal assistant, answers through the OpenClaw gateway on your computer.'
  readonly commands = ['openclaw']
  // `openclaw acp` bridges to a running OpenClaw Gateway. The local-prefix
  // installer writes <OPENCLAW_PREFIX or ~/.openclaw>/bin/openclaw.
  readonly distributions = [new NpmPackage('openclaw'), new UnixLauncher({linux: [variable('OPENCLAW_PREFIX', 'bin'), home('.openclaw', 'bin')],
    darwin: [variable('OPENCLAW_PREFIX', 'bin'), home('.openclaw', 'bin')]})]
  override readonly args = ['acp']
}

export class DroidProfile extends HarnessProfile {
  readonly id = 'droid'
  readonly title = 'Factory Droid'
  readonly description = 'Droid from Factory writes, runs and fixes code in your working folder.'
  readonly commands = ['droid']
  // The Windows installer writes %USERPROFILE%\bin\droid.exe.
  readonly distributions = [new Binary({win32: [home('bin')]}), new NpmPackage('droid')]
  override readonly args = ['exec', '--output-format', 'acp']
}

export class AuggieProfile extends HarnessProfile {
  readonly id = 'auggie'
  readonly title = 'Auggie'
  readonly description = 'Auggie from Augment Code writes, runs and fixes code in your working folder.'
  readonly commands = ['auggie']
  readonly distributions = [new NpmPackage('@augmentcode/auggie')]
  override readonly args = ['--acp']
}

export class ClineProfile extends HarnessProfile {
  readonly id = 'cline'
  readonly title = 'Cline'
  readonly description = 'Cline writes, runs and fixes code in your working folder.'
  readonly commands = ['cline']
  readonly distributions = [new NpmPackage('cline')]
  override readonly args = ['--acp']
}

export class KiloProfile extends HarnessProfile {
  readonly id = 'kilo'
  readonly title = 'Kilo Code'
  readonly description = 'Kilo Code writes, runs and fixes code in your working folder.'
  readonly commands = ['kilo']
  readonly distributions = [new Binary({linux: [home('.kilo', 'bin')], darwin: [home('.kilo', 'bin')], win32: [home('.kilo', 'bin')]}), new NpmPackage('@kilocode/cli')]
  override readonly args = ['acp']
}

export class JunieProfile extends HarnessProfile {
  readonly id = 'junie'
  readonly title = 'Junie'
  readonly description = 'Junie from JetBrains writes, runs and fixes code in your working folder.'
  readonly commands = ['junie']
  // Unix gets a ~/.local/bin launcher; Windows gets only a batch launcher, so
  // the installed version's own executable is started there.
  readonly distributions = [new UnixLauncher(), new Binary({win32: [
    {variable: 'JUNIE_DATA_DIR', path: ['versions'], versions: ['junie']}, {folder: 'home', path: ['.local', 'share', 'junie', 'versions'], versions: ['junie']}]})]
  override readonly args = ['--acp=true']
}

export class KiroProfile extends HarnessProfile {
  readonly id = 'kiro'
  readonly title = 'Kiro'
  readonly description = 'Kiro from AWS writes, runs and fixes code in your working folder.'
  override get icon() {return undefined}
  readonly commands = ['kiro-cli']
  readonly distributions = [new Binary({win32: [{folder: 'programfiles', path: ['Kiro-Cli']}]})]
  override readonly args = ['acp']
}

export class OpenHandsProfile extends HarnessProfile {
  readonly id = 'openhands'
  readonly title = 'OpenHands'
  readonly description = 'OpenHands writes, runs and fixes code in your working folder.'
  override get icon() {return {file: 'openhands.svg', tile: false}}
  readonly commands = ['openhands']
  // OpenHands supports Windows through WSL only.
  readonly distributions = [new UnixLauncher()]
  override readonly args = ['acp']
}

export class CodeBuddyProfile extends HarnessProfile {
  readonly id = 'codebuddy'
  readonly title = 'CodeBuddy'
  readonly description = 'CodeBuddy Code from Tencent writes, runs and fixes code in your working folder.'
  readonly commands = ['codebuddy']
  readonly distributions = [new NpmPackage('@tencent-ai/codebuddy-code'), new Binary({win32: [{folder: 'localappdata', path: ['codebuddy', 'bin']}]})]
  override readonly args = ['--acp']
}

export class DevinProfile extends HarnessProfile {
  readonly id = 'devin'
  readonly title = 'Devin'
  readonly description = 'Devin from Cognition writes, runs and fixes code in your working folder.'
  readonly commands = ['devin']
  readonly distributions = [new Binary({win32: [{folder: 'localappdata', path: ['devin', 'cli', 'bin']}]})]
  override readonly args = ['acp']
}

export class GrokProfile extends HarnessProfile {
  readonly id = 'grok'
  readonly title = 'Grok Build'
  readonly description = 'Grok Build from xAI writes, runs and fixes code in your working folder.'
  readonly commands = ['grok']
  readonly distributions = [new NpmPackage('@xai-official/grok')]
  override readonly args = ['agent', 'stdio']
}

export class BobProfile extends HarnessProfile {
  readonly id = 'bob'
  readonly title = 'IBM Bob'
  readonly description = 'Bob from IBM writes, runs and fixes code in your working folder.'
  readonly commands = ['bob']
  readonly distributions = [new NpmPackage('@ibm/bob')]
  override readonly args = ['acp']
}

export class StakpakProfile extends HarnessProfile {
  readonly id = 'stakpak'
  readonly title = 'Stakpak'
  readonly description = 'Stakpak works on infrastructure and operations tasks in your working folder.'
  readonly commands = ['stakpak']
  readonly distributions = [new Binary()]
  override readonly args = ['acp']
}

export const harnessProfiles: readonly HarnessProfile[] = Object.freeze([
  new CodexProfile(), new ClaudeCodeProfile(), new OpenCodeProfile(), new GeminiCLIProfile(), new QwenCodeProfile(), new CopilotProfile(),
  new CursorProfile(), new GooseProfile(), new KimiProfile(), new MistralVibeProfile(), new HermesProfile(), new OpenClawProfile(),
  new DroidProfile(), new AuggieProfile(), new ClineProfile(), new KiloProfile(), new JunieProfile(), new KiroProfile(),
  new OpenHandsProfile(), new CodeBuddyProfile(), new DevinProfile(), new GrokProfile(), new BobProfile(), new StakpakProfile(),
])
