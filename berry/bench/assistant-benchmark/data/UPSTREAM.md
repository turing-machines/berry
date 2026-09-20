# Vendored from upstream

`tasks.json` and `categories.json` are byte-for-byte copies from
[dpawlan/ai-assistant-benchmark](https://github.com/dpawlan/ai-assistant-benchmark),
"Assistant Benchmark" by David Pawlan, https://assistantbenchmark.com/ .

- `data/tasks.json`: version `0.2`, scale `1-10`, last changed upstream in commit
  `d61bd7d848402fe483a5733522da8a94e4fe6db7` (2026-09-18), unchanged at `main`
  `83b75cdd5f1ef4a5de1cff6a4f4f603fc69f0ff7` (2026-09-19); git blob
  `92a55d518906088cda8a2eca0c1cf057b4f38029`; sha256
  `922b48e65c0e89740b950e06529c02ef6ac398ba7a4c99a7fe50f7d54a8d8ce3`.
- `data/categories.json`: same commit; git blob `4ec8e37f90cc584678a062329fd92d8f2ccde577`.

The pin lives in `run.py` (`PIN`); the harness refuses a `tasks.json` whose
version or bytes differ until the pin, the scenarios and the capability table
are reviewed and re-pinned together. To re-pin:

```sh
curl -fsSL https://raw.githubusercontent.com/dpawlan/ai-assistant-benchmark/<commit>/data/tasks.json -o data/tasks.json
sha256sum data/tasks.json   # then edit PIN in run.py, and read the diff of prompts, criteria and anchors
```

`leaderboard.json` is our own note of the public leaderboard's top rows on the
date it names, for context in summaries; it is not upstream's file.

Upstream's licence, as its README states it: MIT. Upstream ships no LICENSE file
and names no copyright line; the MIT terms cover these copies:

> Permission is hereby granted, free of charge, to any person obtaining a copy
> of this software and associated documentation files (the "Software"), to deal
> in the Software without restriction, including without limitation the rights
> to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
> copies of the Software, and to permit persons to whom the Software is
> furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in all
> copies or substantial portions of the Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
> IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
> FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
> AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
> LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
> OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
> SOFTWARE.

Copyright (c) David Pawlan and the ai-assistant-benchmark contributors.
