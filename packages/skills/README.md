# Berry Agent Skills

The `berry.skills` package discovers and reads [Agent Skills](https://agentskills.io). Built-in skills live in [skills/](skills/). The same routines can read workspace skills under `.agents/skills`, `.claude/skills` or a supplied root.

| Entry | Use |
| --- | --- |
| `skill_list` | Discover names and descriptions. |
| `skill_read` | Read the named skill or one of its companion files with `topic`. |
| `skill_author` | Create a workspace skill with its name, description and body. |
| `skill_check` | Validate a workspace `SKILL.md`. |

Declare the package directory in `dependencies` and list the entries the calling routine needs under `tools`. [Berry Code's manifest](../../agents/code/berry.json) shows the relative path from the Berry Code package. Edit a built-in skill in its own directory. [Authoring packages](/packages)
