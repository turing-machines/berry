---
name: agent-skill-authoring
description: Author, structure, validate, and package portable Agent Skills (SKILL.md) following the Agent Skills specification, with progressive disclosure and zero-drift references.
---

# Agent Skill Authoring Specification

An Agent Skill is a self-contained directory containing a `SKILL.md` file (with strict YAML frontmatter) and optional companion reference files (`references/`, `scripts/`, `templates/`). Reading a skill's description or body never grants ambient privileges — tools remain governed strictly by the calling agent's runtime grants.

## Required `SKILL.md` contract

- Directory name MUST equal frontmatter `name`: e.g. `.agents/skills/my-skill/SKILL.md` has `name: my-skill`.
- `name`: 1–64 chars matching `^[a-z0-9]+(?:-[a-z0-9]+)*$` (lowercase letters, digits, single hyphens).
- `description`: non-empty string, <= 1024 chars, stating BOTH what the skill does AND when an agent should load it.
- Allowed optional frontmatter keys ONLY: `license`, `compatibility` (<= 500 chars), `metadata` (string->string map), `allowed-tools` (informational only; never grants privileges). Unknown frontmatter keys fail validation.

## Authoring workflow using `berry.skills` tools

1. `skill_author({name, description, body, root?})` — scaffolds a spec-compliant `SKILL.md` under `.agents/skills/<name>/SKILL.md` (or custom `root`).
2. Put bulky schemas, examples, or checklists into `references/<topic>.md` inside the skill directory and index them from `SKILL.md` (progressive disclosure).
3. `skill_check({path: ".agents/skills/<name>/SKILL.md"})` — validates the exact Agent Skills contract before committing.
4. A routine that offers `skill_list` and `skill_read` can discover and read the new skill.
