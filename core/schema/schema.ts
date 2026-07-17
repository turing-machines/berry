import { canonical } from '../std/index.ts';

// core/schema — conformance of a VALUE to a DECLARED JSON Schema: does
// this input match the contract the tool published? One function, one
// answer — a list of named mismatches, empty when the value conforms.
//
// The doctrine is REFLEX, NEVER AUTHORITY (§7's shape at the contract
// plane: the machine adjudicates what it can PROVE; the model phrases
// the correction). This module implements exactly the subset the MCP
// tool contract speaks in practice — type, enum, const, properties /
// required / additionalProperties, items, allOf / anyOf / oneOf — and
// every keyword it does not implement PASSES: $ref, format, pattern,
// bounds, whatever a server dreams up. The server remains the final
// judge of its own inputs; a valid call is never refused over an exotic
// schema, because the check that cannot prove a mismatch says nothing.
// (Fail-open is what makes the reflex safe to put in front of EVERY
// dispatch: a validator stricter than the authority would refuse calls
// the server accepts — a wall where the canon wants glass.)
//
// oneOf is deliberately read as anyOf — proving "exactly one branch"
// requires implementing every keyword of every branch, and a false
// "two matched" would refuse a valid call. Any-match is the fail-open
// reading of both.
//
// Schemas are JSON values (acyclic by construction), so the walk needs
// no cycle guard; a $ref — the one indirection JSON Schema has — passes
// unresolved, per the doctrine.

// The JSON kind of a value, in the schema's own vocabulary. integer is
// a real kind here (Number.isInteger), and `number` accepts it — the
// one subsumption JSON Schema defines.
export function kindOf(value: any): string {
    if (value === null) return 'null';
    if (Array.isArray(value)) return 'array';
    if (typeof value === 'number') return Number.isInteger(value) ? 'integer' : 'number';
    return typeof value; // 'string' | 'boolean' | 'object' | ...
}

const accepts = (declared: any, kind: string) => declared === kind || (declared === 'number' && kind === 'integer');

// A value shown in a mismatch — clipped, so a fault line stays a line.
const shown = (value: any) => {
    const text = JSON.stringify(value) ?? String(value);
    return text.length > 40 ? text.slice(0, 40) + '…' : text;
};

// The READING half of the reflex — lossless normalization of
// representation before conformance judges meaning. A model without
// constrained decoding habitually writes scalars in the wrong JSON
// dress — "6" for a number, "true" for a boolean, 42 for a string —
// and each is the SAME VALUE in another wire representation, not a
// mismatch — refusing it burns a full
// burst on the refusal round-trip. coerce re-reads exactly the
// unambiguous scalar cases toward the declared type and touches nothing
// else: "6.5" never becomes an integer, "six" never becomes a number,
// an object never becomes anything. What it cannot read equivalently it
// returns untouched — conform then names the real mismatch. This is a
// dispatch-boundary transform, the blob plane's precedent ("the wire
// rehydrates refs to bytes"): M keeps the model's words verbatim, only
// the arguments on the wire normalize. Lossless and deterministic, so
// it is not a §5 loss and is deliberately not narrated.
export function coerce(value: any, schema: any): any {
    if (schema === null || typeof schema !== 'object' || Array.isArray(schema) || '$ref' in schema) return value;
    const branches = Array.isArray(schema.anyOf) ? schema.anyOf : Array.isArray(schema.oneOf) ? schema.oneOf : null;
    if (branches !== null) {
        if (conform(value, schema).length === 0) return value; // already fits some branch — never touched
        for (const branch of branches) {
            const read = coerce(value, branch);
            if (read !== value && conform(read, branch).length === 0) return read;
        }
        return value;
    }
    const declared = typeof schema.type === 'string' ? [schema.type] : Array.isArray(schema.type) ? schema.type : [];
    const kind = kindOf(value);
    if (declared.length > 0 && !declared.some((type: any) => accepts(type, kind))) {
        // the scalar re-readings — exact or nothing
        for (const target of declared) {
            if (target === 'string' && (kind === 'integer' || kind === 'number' || kind === 'boolean')) return String(value);
            if ((target === 'number' || target === 'integer') && kind === 'string') {
                const text = (value as string).trim();
                // a plain JSON-number spelling only: no "0x10", no "Infinity",
                // no empty string (Number() reads all three too eagerly)
                if (/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(text)) {
                    const read = Number(text);
                    if (Number.isFinite(read) && (target === 'number' || Number.isInteger(read))) return read;
                }
            }
            if (target === 'boolean' && (value === 'true' || value === 'false')) return value === 'true';
        }
        return value; // not equivalently readable — conform names the mismatch
    }
    // the kind already matches — normalize INSIDE the declared shape
    if (kind === 'object') {
        const properties = schema.properties !== null && typeof schema.properties === 'object' ? schema.properties : {};
        const extras = schema.additionalProperties !== null && typeof schema.additionalProperties === 'object' ? schema.additionalProperties : null;
        let changed = false;
        const read: Record<string, any> = {};
        for (const [name, held] of Object.entries(value)) {
            const inner = name in properties ? coerce(held, properties[name]) : extras !== null ? coerce(held, extras) : held;
            if (inner !== held) changed = true;
            read[name] = inner;
        }
        return changed ? read : value; // identity when nothing moved — the common path stays free
    }
    if (kind === 'array' && schema.items !== null && typeof schema.items === 'object' && !Array.isArray(schema.items)) {
        const read = (value as any[]).map(item => coerce(item, schema.items));
        return read.some((item, index) => item !== value[index]) ? read : value;
    }
    return value;
}

// The conformance walk. `path` names where a fault sits, in the
// caller's coordinates ("input.file", "input.items[2].id") — the
// refusal quotes it verbatim, so the reader lands on the exact field.
export function conform(value: any, schema: any, path = 'input'): string[] {
    // Boolean schemas are JSON Schema's own degenerate forms: true
    // accepts everything, false accepts nothing. Anything that is not
    // an object carries no checkable claim — pass, per the doctrine.
    if (schema === false) return [`${path}: the schema declares no value is accepted here`];
    if (schema === null || typeof schema !== 'object' || Array.isArray(schema)) return [];
    if ('$ref' in schema) return []; // unresolved indirection — the server adjudicates

    const faults: string[] = [];
    if (Array.isArray(schema.allOf)) {
        for (const branch of schema.allOf) faults.push(...conform(value, branch, path));
    }
    const branches = Array.isArray(schema.anyOf) ? schema.anyOf : Array.isArray(schema.oneOf) ? schema.oneOf : null;
    if (branches !== null && branches.length > 0 && !branches.some((branch: any) => conform(value, branch, path).length === 0)) {
        faults.push(`${path}: ${shown(value)} matches none of the ${branches.length} declared variants`);
    }
    if (Array.isArray(schema.enum) && !schema.enum.some((allowed: any) => canonical(allowed) === canonical(value))) {
        faults.push(`${path}: expected one of ${schema.enum.map(shown).join(', ')}, got ${shown(value)}`);
    }
    if ('const' in schema && canonical(schema.const) !== canonical(value)) {
        faults.push(`${path}: expected exactly ${shown(schema.const)}, got ${shown(value)}`);
    }

    const kind = kindOf(value);
    const declared = typeof schema.type === 'string' ? [schema.type] : Array.isArray(schema.type) ? schema.type : null;
    if (declared !== null && !declared.some((type: any) => accepts(type, kind))) {
        faults.push(`${path}: expected ${declared.join(' | ')}, got ${kind} ${shown(value)}`);
        return faults; // the shape checks below presume the declared kind
    }

    if (kind === 'object') {
        const properties = schema.properties !== null && typeof schema.properties === 'object' ? schema.properties : {};
        if (Array.isArray(schema.required)) {
            for (const name of schema.required) {
                if (typeof name === 'string' && !(name in value)) faults.push(`${path}.${name}: required but absent`);
            }
        }
        for (const [name, held] of Object.entries(value)) {
            if (name in properties) faults.push(...conform(held, properties[name], `${path}.${name}`));
            else if (schema.additionalProperties === false) faults.push(`${path}.${name}: not declared, and the tool declares no additional properties`);
            else if (schema.additionalProperties !== null && typeof schema.additionalProperties === 'object') {
                faults.push(...conform(held, schema.additionalProperties, `${path}.${name}`));
            }
        }
    }
    if (kind === 'array' && schema.items !== null && typeof schema.items === 'object' && !Array.isArray(schema.items)) {
        (value as any[]).forEach((item, index) => faults.push(...conform(item, schema.items, `${path}[${index}]`)));
    }
    return faults;
}
