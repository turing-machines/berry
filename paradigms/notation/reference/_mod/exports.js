import { secretHelper } from '#internal'

/** Named exports: the default choice — greppable, renameable, tree-shakeable. */
export const NAME = 'exports.js'
/** @param {string} who @returns {string} */
export const greet = (who) => `hello ${who}`

/** Export a binding under another name at the site of declaration. */
const internal = () => 'the internal one'
export { internal as renamed }

/**
 * A LIVE BINDING, not a copy. Importers see the current value — this is the
 * single biggest difference from CommonJS `module.exports = {...}`, and the
 * reason ESM cycles can work at all (see cycle-a.js).
 */
export let counter = 0
export const bump = () => ++counter

/** A default export. One per module; the importer picks the name, which is
 *  exactly why default exports are harder to grep and to refactor. */
export default { kind: 'default export', via: secretHelper() }
