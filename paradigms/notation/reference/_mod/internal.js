/**
 * Reached as "#internal" from anywhere inside this package — a SUBPATH
 * IMPORT. The point: `#`-prefixed specifiers are private to the package
 * (no consumer can reach them), and the mapping lives in package.json, so
 * a file move is one edit instead of forty relative paths.
 */
export const secretHelper = () => 'resolved through the package\'s own #internal alias'
export const PLATFORM = 'node'
