import {readFileSync} from 'node:fs'
import type {RuntimeProfile} from '../discovery/executables.ts'
import {executable, npmPackage, mergeLocations, type Distribution} from '../discovery/distributions.ts'
import type {Location} from '../discovery/search-paths.ts'
import type {AgentWelcome} from '../../host/ui/agent-welcome.ts'
import type {Icon} from '../../host/ui/icon.ts'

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
type Profile = Readonly<{
  id: string
  title: string
  description: string
  commands: readonly string[]
  distributions: readonly Distribution[]
  icon?: IconFile | null
  bridge?: Readonly<{package: string; version: string; executableVariable: string}>
  args?: readonly string[]
  embeddedResources?: readonly ('text' | 'blob')[]
}>

export const harnessProfiles = Object.freeze(([
  {
    id: 'codex',
    title: 'Codex',
    description: 'Codex from OpenAI writes, runs and fixes code in your working folder.',
    commands: ['codex'],
    // The standalone installer honours CODEX_INSTALL_DIR (default ~/.local/bin;
    // Windows %LOCALAPPDATA%\Programs\OpenAI\Codex\bin). The bridge starts the
    // Windows npm shim through its own shell.
    distributions: [executable({linux: [variable('CODEX_INSTALL_DIR')], darwin: [variable('CODEX_INSTALL_DIR')],
      win32: [variable('CODEX_INSTALL_DIR'), {folder: 'localappdata', path: ['Programs', 'OpenAI', 'Codex', 'bin']}]}), npmPackage('@openai/codex')],
    bridge: {package: '@agentclientprotocol/codex-acp', version: '2.1.1', executableVariable: 'CODEX_PATH'},
  },
  {
    id: 'claude',
    title: 'Claude Code',
    description: 'Claude Code from Anthropic writes, runs and fixes code in your working folder.',
    commands: ['claude'],
    // The native installer writes ~/.local/bin/claude (Windows %USERPROFILE%\.local\bin\claude.exe).
    distributions: [executable(), npmPackage('@anthropic-ai/claude-code', ['bin'])],
    bridge: {package: '@agentclientprotocol/claude-agent-acp', version: '0.88.0', executableVariable: 'CLAUDE_CODE_EXECUTABLE'},
    // This exact bridge advertises embeddedContext but drops opaque blobs.
    // Narrow its supported input instead of silently losing an attachment.
    embeddedResources: ['text'] as const,
  },
  {
    id: 'opencode',
    title: 'OpenCode',
    description: 'OpenCode writes, runs and fixes code in your working folder.',
    commands: ['opencode'],
    // Both the version 1 and version 2 install scripts write ~/.opencode/bin.
    distributions: [executable({linux: [home('.opencode', 'bin')], darwin: [home('.opencode', 'bin')], win32: [home('.opencode', 'bin')]}),
      npmPackage('opencode-ai', ['bin']), npmPackage('@opencode/cli', ['bin'])],
    args: ['acp'],
  },
  {
    id: 'gemini',
    title: 'Gemini CLI',
    description: 'Gemini CLI from Google writes, runs and fixes code in your working folder.',
    commands: ['gemini'],
    distributions: [npmPackage('@google/gemini-cli')],
    args: ['--acp'],
  },
  {
    id: 'qwen',
    title: 'Qwen Code',
    description: 'Qwen Code from Alibaba writes, runs and fixes code in your working folder.',
    commands: ['qwen'],
    distributions: [npmPackage('@qwen-code/qwen-code'), {locations: {linux: [variable('QWEN_INSTALL_BIN_DIR'), variable('QWEN_INSTALL_ROOT', 'bin')],
      darwin: [variable('QWEN_INSTALL_BIN_DIR'), variable('QWEN_INSTALL_ROOT', 'bin')]}}],
    args: ['--acp', '--experimental-skills'],
  },
  {
    id: 'copilot',
    title: 'GitHub Copilot',
    description: 'GitHub Copilot writes, runs and fixes code in your working folder.',
    commands: ['copilot'],
    distributions: [npmPackage('@github/copilot'), executable()],
    args: ['--acp'],
  },
  {
    id: 'cursor',
    title: 'Cursor',
    description: 'The Cursor agent writes, runs and fixes code in your working folder.',
    // The installer links both `agent` and `cursor-agent`; only the latter names Cursor.
    commands: ['cursor-agent'],
    distributions: [],
    args: ['acp'],
  },
  {
    id: 'goose',
    title: 'Goose',
    description: 'Goose works on engineering tasks with you in your working folder.',
    commands: ['goose'],
    distributions: [executable({linux: [variable('GOOSE_BIN_DIR')], darwin: [variable('GOOSE_BIN_DIR')],
      win32: [variable('GOOSE_BIN_DIR'), home('goose')]})],
    args: ['acp'],
  },
  {
    id: 'kimi',
    title: 'Kimi Code',
    description: 'Kimi Code from Moonshot AI writes, runs and fixes code in your working folder.',
    commands: ['kimi'],
    // Kimi Code's installer honours KIMI_INSTALL_DIR (default ~/.kimi-code); the
    // archived Python Kimi CLI it replaces was a uv tool with the same command.
    distributions: [executable({linux: [variable('KIMI_INSTALL_DIR', 'bin'), home('.kimi-code', 'bin')], darwin: [variable('KIMI_INSTALL_DIR', 'bin'), home('.kimi-code', 'bin')],
      win32: [variable('KIMI_INSTALL_DIR', 'bin'), home('.kimi-code', 'bin')]}), npmPackage('@moonshot-ai/kimi-code'), executable()],
    args: ['acp'],
  },
  {
    id: 'vibe',
    title: 'Mistral Vibe',
    description: 'Mistral Vibe writes, runs and fixes code in your working folder.',
    // Vibe serves ACP from its own `vibe-acp` entry point.
    commands: ['vibe-acp'],
    distributions: [executable()],
  },
  {
    id: 'hermes',
    title: 'Hermes Agent',
    description: 'Hermes Agent from Nous Research works on your tasks and remembers what it learns.',
    icon: {file: 'hermes.png', tile: false},
    commands: ['hermes'],
    // The installer keeps launchers in its checkout (POSIX) or HERMES_HOME\bin
    // (Windows, default %LOCALAPPDATA%\hermes) and links ~/.local/bin. Earlier
    // installers left them in the checkout's virtual environment.
    distributions: [executable({
      linux: [variable('HERMES_HOME', 'hermes-agent', '.hermes', 'bin'), home('.hermes', 'hermes-agent', '.hermes', 'bin'), home('.hermes', 'hermes-agent', 'venv', 'bin')],
      darwin: [variable('HERMES_HOME', 'hermes-agent', '.hermes', 'bin'), home('.hermes', 'hermes-agent', '.hermes', 'bin'), home('.hermes', 'hermes-agent', 'venv', 'bin')],
      win32: [variable('HERMES_HOME', 'bin'), {folder: 'localappdata', path: ['hermes', 'bin']}, {folder: 'localappdata', path: ['hermes', 'hermes-agent', 'venv', 'Scripts']}]})],
    args: ['acp'],
  },
  {
    id: 'openclaw',
    title: 'OpenClaw',
    description: 'OpenClaw, your personal assistant, answers through the OpenClaw gateway on your computer.',
    commands: ['openclaw'],
    // `openclaw acp` bridges to a running OpenClaw Gateway. The local-prefix
    // installer writes <OPENCLAW_PREFIX or ~/.openclaw>/bin/openclaw.
    distributions: [npmPackage('openclaw'), {locations: {linux: [variable('OPENCLAW_PREFIX', 'bin'), home('.openclaw', 'bin')],
      darwin: [variable('OPENCLAW_PREFIX', 'bin'), home('.openclaw', 'bin')]}}],
    args: ['acp'],
  },
  {
    id: 'droid',
    title: 'Factory Droid',
    description: 'Droid from Factory writes, runs and fixes code in your working folder.',
    commands: ['droid'],
    // The Windows installer writes %USERPROFILE%\bin\droid.exe.
    distributions: [executable({win32: [home('bin')]}), npmPackage('droid')],
    args: ['exec', '--output-format', 'acp'],
  },
  {
    id: 'auggie',
    title: 'Auggie',
    description: 'Auggie from Augment Code writes, runs and fixes code in your working folder.',
    commands: ['auggie'],
    distributions: [npmPackage('@augmentcode/auggie')],
    args: ['--acp'],
  },
  {
    id: 'cline',
    title: 'Cline',
    description: 'Cline writes, runs and fixes code in your working folder.',
    commands: ['cline'],
    distributions: [npmPackage('cline')],
    args: ['--acp'],
  },
  {
    id: 'kilo',
    title: 'Kilo Code',
    description: 'Kilo Code writes, runs and fixes code in your working folder.',
    commands: ['kilo'],
    distributions: [executable({linux: [home('.kilo', 'bin')], darwin: [home('.kilo', 'bin')], win32: [home('.kilo', 'bin')]}), npmPackage('@kilocode/cli')],
    args: ['acp'],
  },
  {
    id: 'junie',
    title: 'Junie',
    description: 'Junie from JetBrains writes, runs and fixes code in your working folder.',
    commands: ['junie'],
    // Unix gets a ~/.local/bin launcher; Windows gets only a batch launcher, so
    // the installed version's own executable is started there.
    distributions: [executable({win32: [
      {variable: 'JUNIE_DATA_DIR', path: ['versions'], versions: ['junie']}, {folder: 'home', path: ['.local', 'share', 'junie', 'versions'], versions: ['junie']}]})],
    args: ['--acp=true'],
  },
  {
    id: 'kiro',
    title: 'Kiro',
    description: 'Kiro from AWS writes, runs and fixes code in your working folder.',
    icon: null,
    commands: ['kiro-cli'],
    distributions: [executable({win32: [{folder: 'programfiles', path: ['Kiro-Cli']}]})],
    args: ['acp'],
  },
  {
    id: 'openhands',
    title: 'OpenHands',
    description: 'OpenHands writes, runs and fixes code in your working folder.',
    icon: {file: 'openhands.svg', tile: false},
    commands: ['openhands'],
    // OpenHands supports Windows through WSL only.
    distributions: [],
    args: ['acp'],
  },
  {
    id: 'codebuddy',
    title: 'CodeBuddy',
    description: 'CodeBuddy Code from Tencent writes, runs and fixes code in your working folder.',
    commands: ['codebuddy'],
    distributions: [npmPackage('@tencent-ai/codebuddy-code'), executable({win32: [{folder: 'localappdata', path: ['codebuddy', 'bin']}]})],
    args: ['--acp'],
  },
  {
    id: 'devin',
    title: 'Devin',
    description: 'Devin from Cognition writes, runs and fixes code in your working folder.',
    commands: ['devin'],
    distributions: [executable({win32: [{folder: 'localappdata', path: ['devin', 'cli', 'bin']}]})],
    args: ['acp'],
  },
  {
    id: 'grok',
    title: 'Grok Build',
    description: 'Grok Build from xAI writes, runs and fixes code in your working folder.',
    commands: ['grok'],
    distributions: [npmPackage('@xai-official/grok')],
    args: ['agent', 'stdio'],
  },
  {
    id: 'bob',
    title: 'IBM Bob',
    description: 'Bob from IBM writes, runs and fixes code in your working folder.',
    commands: ['bob'],
    distributions: [npmPackage('@ibm/bob')],
    args: ['acp'],
  },
  {
    id: 'stakpak',
    title: 'Stakpak',
    description: 'Stakpak works on infrastructure and operations tasks in your working folder.',
    commands: ['stakpak'],
    distributions: [executable()],
    args: ['acp'],
  },
] satisfies readonly Profile[]).map(({args = [], embeddedResources = ['text', 'blob'], bridge, icon, ...profile}: Profile) => {
  const windowsCommands = [...new Set(profile.commands.flatMap(command => profile.distributions.flatMap(item => item.suffix ? [command + item.suffix] : [])))]
  // A bridge receives its entrypoint unchanged; direct launches resolve npm shims.
  const packages = bridge ? [] : [...new Set(profile.distributions.flatMap(item => item.package ? [item.package] : []))]
  const locations = mergeLocations(profile.distributions)
  return Object.freeze({...profile, args, embeddedResources, bridge, windowsCommands,
    get icons(): readonly Icon[] | undefined {return icon === null ? undefined : profileIcons(icon ?? {file: profile.id + '.svg', tile: true})},
    get welcome(): AgentWelcome {
      return {text: `${profile.title} is ready. What should we make?`, suggestions: [
        'Make a simple web page about my favorite recipes',
        'Write a small script that renames my photos by date',
        'Explain what is in my working folder',
      ]}
    },
    get discovery(): RuntimeProfile {
      return {id: profile.id, title: profile.title, args, commands: {linux: profile.commands, darwin: profile.commands, win32: windowsCommands},
        ...(packages.length ? {packages} : {}), ...(Object.keys(locations).length ? {locations} : {})}
    },
  })
}))

export type HarnessProfile = typeof harnessProfiles[number]
