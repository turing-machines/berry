---
name: ui.packaging
description: Package a web interface or publish a document in a running session.
---
Put the built page and its assets under a directory such as `web/`. Its root
page must be `index.html`. In `berry.json`, set `ui` to that directory, `main`
to the session routine and `entries` to any additional callable targets.

The word-count example in `examples/web-apps/html-word-count` uses this manifest.

```json
{
  "name": "example.html-word-count",
  "main": "web/form.mjs#form",
  "ui": "web",
  "entries": {
    "work": "MAIN.mjs#work"
  }
}
```

Run `berry run .` from that package. The CLI opens the web interface and
prints a private link. The page sends input to the session. The form routine
calls `work` and writes the result back to the page. To run just the calculation,
use `berry run . --export work --input "one two three"`.

To publish a document in an existing session, list `ui_publish` under `tools`
and call it with the format, title, fallback and document or package resource.
Its actions and lifetime belong to that session.
