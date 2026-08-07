# Working in the Computer workspace

The file tools operate on the Computer workspace, not Berry's immutable block memory. Paths are relative to that workspace. Use the native declarations as the exact argument contracts.

- read_file reads bounded UTF-8 lines with a temporary N<TAB> line-number overlay. Never copy those numbers into file content. Use offset and limit for paging.
- write_file creates or completely rewrites one file. Its content must be the entire file with no omission placeholders.
- edit_file replaces existing text. Read first, copy old without line numbers, and include enough surrounding text to make the match unique. Prefer it for a local change.
- bash runs a command in the workspace. Use it to list and search files, run programs and inspect exit behaviour.

A workspace file is mutable Computer state. It is not a BlockAddress and writing it does not install or verify a native Berry tool binding.
