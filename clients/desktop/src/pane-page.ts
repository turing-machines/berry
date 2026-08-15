/**
 * The pane's START PAGE — what a freshly hosted attach pane shows
 * before anyone navigates it. A blank pane over a dark window read as
 * a BLACK DEAD SCREEN on a live desktop; the pane must state its own
 * readiness and give the HUMAN a hand (the agent has the drive wire;
 * the human has no URL bar — this page is their way in). Fully
 * self-contained data: URL: no network, nothing to break.
 */

const PAGE = `<!doctype html><meta charset="utf-8"><title>Berry pane</title>
<style>
  body { margin: 0; height: 100vh; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 14px; font: 14px system-ui, sans-serif; background: #ffffff; color: #3a4150; }
  form { display: flex; gap: 8px; width: min(480px, 84vw); }
  input { flex: 1; font: inherit; padding: 9px 12px; border: 1px solid #c9cedb; border-radius: 6px; outline-color: #1d6ef2; }
  button { font: inherit; padding: 9px 16px; border: 0; border-radius: 6px; background: #1d6ef2; color: #fff; cursor: pointer; }
  p { max-width: min(480px, 84vw); text-align: center; color: #8790a0; font-size: 12.5px; margin: 0; }
</style>
<form id="go"><input id="q" placeholder="Search or enter address" autofocus><button>Go</button></form>
<p>The agent can drive this pane, and so can you — everything you do here is native and never lands on the record.</p>
<script>
  document.getElementById("go").onsubmit = (event) => {
    event.preventDefault()
    const value = document.getElementById("q").value.trim()
    if (value === "") return
    location.href = /^https?:\\/\\//.test(value)
      ? value
      : value.includes(".") && !value.includes(" ")
        ? "https://" + value
        : "https://duckduckgo.com/?q=" + encodeURIComponent(value)
  }
</script>`

export const START_PAGE_URL = `data:text/html;charset=utf-8,${encodeURIComponent(PAGE)}`
