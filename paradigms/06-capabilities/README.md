# 06 — Object capabilities (ocaps)

**Berry status: IS.** A spawned agent holds exactly the cells it was
handed; the rule is stated at the gesture — *"you can only grant what you
hold, so spawning still amplifies no authority."*

## The idea

Authority is not a permission checked at a gate. Authority **is** a
reference: if you hold it, you can use it; if you do not hold it, there is
nothing to ask. Three consequences:

1. **No ambient authority.** No `import fs`, no globals, no `process.env`
   reachable by default. Power arrives as an argument or not at all.
2. **Designation = authorization.** Naming the thing IS being allowed to
   use it. There is no separate ACL that can drift from the reference.
3. **Attenuation.** You hand out a *narrower* reference, never the raw
   one: read-only, one path, one call, one hour.

This is the answer to the confused-deputy problem, and it is the only
security model that composes — which matters enormously for a machine that
spawns sub-agents from untrusted text.

## Tree

```
06-capabilities/
  caps.js       a raw power, three attenuators, a revoker, a sealed pair
  caps.test.js  witnesses: no ambient reach, attenuation, revocation, amplification refused
```

## The four patterns you actually use

| Pattern | Shape | Why |
|---|---|---|
| **Attenuation** | `readOnly(fileCap)` | least authority: hand a narrower thing |
| **Revocable forwarder** | `const [cap, revoke] = revocable(raw)` | you cannot un-give a reference, so give a proxy you can kill |
| **Membrane** | wrap every object crossing a boundary | transitive attenuation for whole object graphs |
| **Sealer/unsealer** | `seal(v)` → an opaque box only the matching unsealer opens | pass a secret THROUGH untrusted code without exposing it |

In JavaScript the hard part is that the language hands out ambient
authority everywhere. That is what Hardened JavaScript (SES) exists for:
`lockdown()` freezes the primordials, `Compartment` evaluates code with
*only* what you endow it with. Agoric and MetaMask use it to run
third-party plugins in one process. If you ever run model-authored JS
in-process, this is the tool, not a `vm` sandbox.

## Where berry already does this, exactly

- `sys_spawn(tools: [...])` grants from the **caller's own table** — the
  lookup fails if the caller does not hold it. Amplification is impossible
  by construction, not by check.
- A grant is *a reference, never a copy*: the granted cell resolves
  through the granter's cell, so re-binding upgrades the callee too.
- A callee's table is sealed at the binding: cells laid after the seal
  never reach it. That is a membrane drawn in time rather than in space.

## The honest limit, worth writing down

Capabilities stop *amplification*; they do not stop the **confused
deputy** when the deputy is a language model. Berry says so plainly in
`docs/concept.md`:

> a model holding `sys_set` while reading hostile text can still be talked
> into calling it — the confused deputy; reading untrusted content with a
> narrowed image is policy above the waist.

That sentence is the correct architecture: the *mechanism* (grants) stays
in the kernel; the *policy* (read hostile text with a narrowed table) is a
userland decision. Do not try to fix prompt injection in the capability
layer — narrow the agent that touches the text instead.

## Trade-offs

| Buys | Costs |
|---|---|
| Least authority that composes | Every power must be threaded through call sites |
| No ACL drift — the reference is the truth | No convenient global "current user" |
| Safe third-party/model-authored code | Revocation needs a forwarder, planned up front |
