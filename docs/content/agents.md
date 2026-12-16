---
title: Read Berry docs from an agent
description: Fetch any page as Markdown or search the docs through MCP.
---

Use [llms.txt](/llms.txt) to find a page. Open **Read Markdown** or add `/markdown` before its path. For example, [read the quickstart as Markdown](/markdown/quickstart).

The [runtime skill](/quickstart#set-up-with-your-coding-agent) gives coding agents instructions for writing and evaluating Berry routines.

## Connect through MCP

Point a streamable HTTP MCP client at `/api/mcp` on this site. Call `search` to find a topic, `get_page` to read it and `list_pages` for the index. These tools have read-only access to the docs.

For runtime questions, start with the [execution model](/overview#runtime-primitives). Use [native tools](/tools) for session and call operations and [external tools](/external-tools) for host resources. Check live availability through `operation_list` in the target routine.

Use the [authoring reference](/routines) to write a routine and the [troubleshooting guide](/troubleshooting#check-source-before-running-it) to fix it. Each page includes the [source revision](/publication.json) it describes.
