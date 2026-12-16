import {execFileSync} from 'node:child_process'

export const repository = 'turing-machines/berry'
const git = (...args: string[]) => execFileSync('git', args, {cwd: new URL('..', import.meta.url), encoding: 'utf8', timeout: 10000}).trim()

// The public Git history starts after build 10195 of the original trunk.
function buildAt(revision: string) {
  return 10195 + Number(git('rev-list', '--count', revision))
}

// Every release consumer uses the same complete source history for ordering.
// A package label, this build position and its content digest are distinct.
export function releaseSource() {
  if (git('rev-parse', '--is-shallow-repository') !== 'false') throw new Error('Release builds require the complete source history')
  const revision = git('rev-parse', 'HEAD')
  return {revision, build: buildAt(revision)}
}

// Reused packages retain their producer when later releases qualify the same bytes.
export function requireReleaseAncestor(source: Readonly<{revision: string; build: number}>, revision = git('rev-parse', 'main')) {
  if (!/^[a-f0-9]{40}$/.test(source.revision) || !/^[a-f0-9]{40}$/.test(revision)
    || !Number.isSafeInteger(source.build) || source.build < 1
    || buildAt(source.revision) !== source.build
    || git('merge-base', source.revision, revision) !== source.revision)
    throw new Error('Package source must be an ancestor of its qualification with its original build position')
}

export function requireReleaseJob(revision: string, environment: NodeJS.ProcessEnv = process.env) {
  if (!/^[a-f0-9]{40}$/.test(revision) || environment.GITEA_ACTIONS !== 'true' || environment.GITHUB_REPOSITORY !== repository
    || environment.GITHUB_REF !== 'refs/heads/main' || environment.GITHUB_SHA !== revision)
    throw new Error('Release publication belongs to the main CI runner for this exact source')
}
