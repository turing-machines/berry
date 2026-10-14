import {execFile} from 'node:child_process'
import {promisify} from 'node:util'

// The SHA-256 code directory seals executable pages, resources and metadata.
// This identifies the signed code; publisher trust is a separate release check.
export function codeDirectoryIdentity(output) {
  const hashes = [...output.matchAll(/^CandidateCDHashFull sha256=([a-f0-9]{64})$/gm)]
  if (hashes.length !== 1) throw new Error('The macOS application has no unique SHA-256 code directory')
  return 'codesign:sha256:' + hashes[0][1]
}

export async function macArtifact(app) {
  const {stderr} = await promisify(execFile)('/usr/bin/codesign', ['--display', '--verbose=4', app], {
    encoding: 'utf8', timeout: 10000, maxBuffer: 65536, env: {PATH: '/usr/bin:/bin:/usr/sbin:/sbin'}})
  return codeDirectoryIdentity(stderr)
}
