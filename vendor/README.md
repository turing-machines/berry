# Public Cloud client

`berry-cloud-client-0.1.0.tgz` contains only the public Node client package from
`turing-machines/berry-cloud`, public contract commit
`b1bbc8a`. Its SHA-256 is
`79b9cfd26005d2f2395fc09b74bc4a6b77e511713ee582ac217f1f2acf8b8ec1`.
The root lockfile also pins npm's archive integrity. Server code and credentials
are not included. Cloud implementation is reviewed in its own worktree and then
integrated into the submodule's `main`; Berry pins that reviewed commit.

Rebuild from a reviewed Cloud worktree with `npm pack ./client --pack-destination
/absolute/berry/vendor`, then install that exact archive and retain the resulting
lockfile. Coordinate both repositories' public contract tests before updating it.
Desktop construction copies the archive into its isolated runtime before `npm ci`.
Evaluation captures the installed public package and resolves that captured copy,
including Live and TURN exports, instead of following a mutable worktree link.
