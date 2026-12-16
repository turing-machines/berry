import {relative, resolve} from 'node:path'
import {API} from 'typescript/unstable/sync'
import {fingerprint, type FileDigest} from './file-fingerprint.ts'
import {contentDigest} from '../adapters/files/digest.ts'

// TypeScript owns graph invalidation and retained diagnostics. The build-info
// file is an optimization hint; a changed project still invokes the compiler.
export function typecheckCommand(project: string, buildInfo: string) {
  return ['node_modules/typescript/bin/tsc', '--project', project, '--noEmit',
    '--incremental', '--tsBuildInfoFile', buildInfo]
}

// The compiler owns includes, references, extension resolution and type imports.
// Do not maintain a second directory list that can silently omit a new source.
// A syntactic checker can supply the exact inventory it owns, while compiler
// configuration and options still come from the actual projects.
export function projectFingerprint(root: string, configurations: readonly string[], sourceFiles?: readonly string[], digest: FileDigest = contentDigest): string {
  const api = new API({cwd: root})
  try {
    const snapshot = api.updateSnapshot({openProjects: configurations.map(path => resolve(root, path))})
    const projects = configurations.map(path => {
      const project = snapshot.getProject(resolve(root, path))
      if (!project || project.program.getConfigFileParsingDiagnostics().length) throw new Error('Invalid compiler project: ' + path)
      return project
    })
    const files = [...configurations, ...(sourceFiles ?? projects.flatMap(project => [...project.program.getSourceFileNames()]))]
      .map(path => {
        const absolute = resolve(root, path), local = relative(root, absolute).replaceAll('\\', '/')
        return local.startsWith('../') ? absolute : local
      })
    return fingerprint(root, files, undefined, digest) + JSON.stringify(projects.map(project => project.compilerOptions)).replaceAll(root, '<root>')
  } finally {api.close()}
}
