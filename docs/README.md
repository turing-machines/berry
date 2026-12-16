# Documentation

Edit the guides in [content/](content/). [generate.ts](generate.ts) builds the
[CLI](../cli/help.ts), [HTTP](http-reference.ts), [SDK](sdk-reference.ts),
[native tool](tools-reference.ts) and [external tool](external-tools-reference.ts)
references. The [native catalog](../runtime/native-operations.ts) supplies the
names, descriptions and schemas. The [pattern guides](../packages/authoring/patterns/)
also ship in the authoring package. The generator prepares the
[quickstart](quickstart.md), [sandbox guide](sandboxes.md), [evaluation guide](evaluations.md)
and [runtime skill](../.agents/skills/runtime/SKILL.md) for publication.

Edit the [quickstart](quickstart.md) and run `node docs/generate.ts` to refresh
the source setup and Shell walkthrough in the root README.

## Preview and verify the site

Follow the [source setup](../CONTRIBUTING.md) to install the pinned toolchain and root dependencies. The `berry-ui` submodule supplies the theme, fonts and artwork. From the repository root, run

```sh
git submodule update --init -- berry-ui
npm run dependencies:install -- docs berry-ui/shared berry-ui/renderers
npm run docs:dev -- --port 4300
```

Open [the local preview](http://127.0.0.1:4300/overview). Restart the preview
after changes to generated sources. The ignored files in `content/reference/`
and the generated `content/tools.md` reflect the last generation. Check `/publication.json`
against `git rev-parse HEAD` when comparing the site with source.

Run `npm run docs:build` to regenerate the standalone site and SDK downloads.
Then run `npm run docs:check` to verify repository links and Markdown headings, navigation,
examples, tool IDs, HTTP routes, downloads, search and MCP. [Publication workflow](../.gitea/workflows/documentation.yml)

## Write a guide

Start with a task, list its prerequisites, then show the commands and expected
result. Link to the executable example and the source of each API contract.
Update a guide alongside the behavior it describes.
