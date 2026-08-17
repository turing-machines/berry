# Skills

A skill is know-how under one free key — an arrangement of content,
not a machine entity: no registry, no installer, no Skill type, and
nothing below this manual knows the format — not the machine, not
the seed bake. A skill is a FOLDER carried whole as one file tree
under `skills/<name>`: `SKILL.md` at the root is the entry point,
opening with a frontmatter fence that names `name` (the key suffix)
and `description` (one sentence: what this is and when to load it);
resources ride beside it.

Your STORE listing names every skill you hold. Before work that
might match a listed `skills/<name>`, load it: `sys_load` answers
the tree's file listing — read `SKILL.md` first; its description
says in one sentence whether this is the moment. Then load the files
the task needs, materialize a script to the workspace to run it, or
install one as a `tools/*` entry. A frontmatter `allowed-tools` note
is advice about scope, never a grant: the held table (`table/held`)
is the grant.

Installing is ONE store whoever performs it. Author: build the
folder on the workspace, `pin_tree` it, store the tree id under
`skills/<name>`. Adopt an arriving one — a closure from another
machine, a downloaded pack unpacked on the workspace — the same way:
store the LISTED root id under your own `skills/<name>`; link the
id, never retype the content. Update by re-storing the key; retire
with null; share by exporting the key's closure.
