# Public Cloud client

`berry-cloud-client-0.1.0.tgz` contains only the public Node client package from
`turing-machines/berry-cloud`, public contract commit
`3977e213f66d85b1e7fb4bf5e576f798c64af33d`. Its SHA-256 is
`8b880f4947ebdc20a342b4ff426fc74ee8ec908dd56c09a29bc5bc2185cfa8fe`.
The root lockfile also pins npm's archive integrity. Server code and credentials
are not included. Cloud implementation is reviewed in its own worktree and then
integrated into the submodule's `main`; Berry pins that reviewed commit.

Rebuild from a reviewed Cloud worktree with `npm pack ./client --pack-destination
/absolute/berry/vendor`, then install that exact archive and retain the resulting
lockfile. Coordinate both repositories' public contract tests before updating it.
Desktop construction copies the archive into its isolated runtime before `npm ci`.
Evaluation captures the installed public package and resolves that captured copy,
including Live and TURN exports, instead of following a mutable worktree link.
