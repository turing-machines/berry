# Select tools and deploy

List the tool names a Markdown routine can call under `tools`. Choose a local routine, a dependency entry, a runtime operation or a facility supplied by the host. The tool must be available and the caller must have the required grant. Read the offered schema before constructing arguments. [Runtime operations](/tools) · [Host operations](/external-tools)

To deploy through the CLI, run `berry deploy DIRECTORY --json`. On hosts offering operator tools, `package_deploy` accepts `name` and `source`. The source is a directory or archive accessible to that host, or a stored digest. Inspect the active package with `package_read`. Start a separate session with `package_run` using its name, optional entry and input. Use `package_history` to find a deployment ID for `package_rollback`. [Deployment history](/packages)
