# Agent teams and compositions

A standalone, static, interactive explanation for a nontechnical audience.
The same illustrative booking-page request is shown passing through a team of
simple agents with a coordinator and one agent with connected internal stages.

Two advanced, inspectable designs extend the comparison:

- A Plaud-style meeting agent combines ASR, speaker diarization, timestamp
  alignment, language-model extraction, independent review and document tools.
- A music-video agent combines optional music generation, audio understanding,
  direction prompts, image generation, multiple video models, editing tools and
  visual/audio review.

The examples are interactive SVG flowcharts with parallel forks, explicit joins,
asynchronous dispatch/completion, decisions and repair arrows. Highlight modes
show parallel branches, a ready/pending snapshot or repair paths. Every work
block opens a dialog explaining its resource, input, output, check and next step.
The music flow allows draft editing while other shots remain pending, with a
separate completion gate before final review. These are proposed Berry designs, not
implemented agents or claims about Plaud's internal architecture. No model
provider or universal substitution capability is implied.

A separate architecture diagram shows external bundles and development inside
Berry feeding the same preparation/install/run path. Agent applications sit
above machine execution/resource control and configured model, channel and tool
connections. It distinguishes composition policy from machine enforcement and
uses email and search as examples of granted capabilities, not a promise that
every connection is installed.

The example is authored teaching material, not a live model trace, benchmark or
claim that one architecture guarantees better results. Both approaches can be
combined. The source note on the page identifies the local Berry contracts and
definitions used to ground the explanation.

Open `dist/index.html` directly or serve `dist/` with any static HTTP server.
The page has five manual steps, optional playback, responsive diagrams, keyboard
controls, diagram size controls, a reduced-motion preference and print styling. It makes no model calls
and does not connect to a Berry machine. Font loading is optional; system font
fallbacks are included.

Site identity and static publishing configuration live in `.openai/hosting.json`.
