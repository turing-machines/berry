---
name: browser
description: The machine's browser, shipped as a record — a #! shim that stands the ecosystem's @playwright/mcp over the computer's OWN Chromium. Not a wire tool (no schema on purpose) — the body is a server for the connect door. connect("browser") stands it, a kit line "browser/*" wears it; lookup("browser-skill") teaches when the browser is worth its price and how to drive it.
metadata:
  identity: browser/1
---
#!/bin/sh
B="$(command -v chromium || command -v chromium-browser || command -v google-chrome || true)"
[ -z "$B" ] && [ -x /opt/google/chrome/chrome ] && B=/opt/google/chrome/chrome
[ -z "$B" ] && [ -x "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" ] \
  && B="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
[ -z "$B" ] && { echo "no browser stands on this computer: chromium/google-chrome absent. A jail's browser is IMAGE hardware — only the operator can add it (rebuild infra/exec); playwright install cannot cure a rootless jail, its browsers need system libraries no call may install. Tell the user instead of retrying." >&2; exit 1; }
exec npx -y @playwright/mcp@latest --headless --no-sandbox \
  --user-data-dir "$PWD/profile" --executable-path "$B" \
  ${HTTPS_PROXY:+--proxy-server "$HTTPS_PROXY"} \
  ${HTTPS_PROXY:+--proxy-bypass "localhost,127.0.0.1,::1"} "$@"
