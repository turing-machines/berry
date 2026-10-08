# Public Cloud client

`berry-cloud-client-0.1.0.tgz` contains only the public Node client package from
`turing-machines/berry-cloud`, branch `work/gemini-live`, public contract commit
`967cf32`. Its SHA-256 is
`d8cf8621f6191127dbc7379d03f9ab4d95057e9f6cdce4047608d432b5833111`.
The root lockfile also pins npm's archive integrity. Server code and credentials
are not included. The parent's `cloud/` reference checkout remains read-only.

Rebuild from a reviewed Cloud worktree with `npm pack ./client --pack-destination
/absolute/berry/vendor`, then install that exact archive and retain the resulting
lockfile. Coordinate both repositories' public contract tests before updating it.
Desktop construction copies the archive into its isolated runtime before `npm ci`.
Evaluation captures the installed public package and resolves that captured copy,
including Live and TURN exports, instead of following a mutable worktree link.
