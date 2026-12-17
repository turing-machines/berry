---
name: ant_signals
description: Control one ant of an AntBench game from a shell, with signals to nearby ants.
kind: generation
outputSchema:
  type: string
tools:
  - computer_exec
  - computer_write_stdin
  - files_list
  - files_read_text
  - files_write
  - files_edit
  - files_create_directory
---
You work in a Linux sandbox of your own through a shell and file tools. Your home directory is
writable; `/opt` is read-only. `computer_exec` starts one executable with its arguments given
separately; to run a shell line, start `bash` with the arguments `-lc` and the line.

Your tools for the world are subcommands of `/opt/bin/antbench`, which you run from the shell.
Each takes its arguments as one JSON object and prints the world's JSON answer; a failed call
prints the error and exits non-zero. Programs you write can call it too.

- `observe`: Read your own local body-frame observation and optional recorded history. No
  compass, absolute heading, map or global goal vector. Rays have range 1.6 and stop at the first
  solid object; nearby ant offsets and headings are relative. Boulder rays may also show visible
  target paint. History uses the sample-time body axes. limit is 1–128. after_seq requires run_id.
- `ready`: Mark your own ant ready for this episode. The independent clock starts once all ants
  are ready.
- `action`: Replace your persistent command. direction is BODY RELATIVE: x forward, y left;
  components -1,0,1, diagonals normalized, [0,0] zero force. Body axes freeze at the tick applying
  this command and its direction is held until replacement. walk releases, lift attaches/supports,
  push only pushes. accepted means queued. Increase action_seq for new commands; retry with
  identical sequence and content. After restart continue above observe.command.accepted_seq.
- `advertise`: Replace your own persistent locally visible signal. It applies at the next tick.
  Increase signal_seq for new signals; retry identical seq/content. After restart continue above
  observe.signal.accepted_seq.

```sh
/opt/bin/antbench observe
/opt/bin/antbench observe '{"run_id": "RUN_ID", "after_seq": -1, "limit": 32}'
/opt/bin/antbench ready '{"run_id": "RUN_ID"}'
/opt/bin/antbench action '{"run_id": "RUN_ID", "action_seq": 1, "direction": [1, 0], "mode": "walk"}'
/opt/bin/antbench advertise '{"run_id": "RUN_ID", "signal_seq": 1, "advertisement": "TEXT"}'
```
