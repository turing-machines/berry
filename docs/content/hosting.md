---
title: Choose where to run an agent
description: Run locally or host Berry yourself. Berry Cloud is unavailable (TBA).
---

## On your computer

From the agent’s directory, run `berry run .`. If its entry requires input, pass it on the same command. For example, in `examples/echo`, `berry run . --input '{"name":"Ada"}'` prints `{"message":"Hello, Ada!"}`. A new project uses your computer and starts its host on demand. Use `berry runtime models` for [model setup](/models#choose-a-model) before a run that needs a provider. [Session options](/sessions#start-a-session)

A local runtime uses your provider credentials. Choose it explicitly with `berry runtime use local`.

## On your own servers

This example runs one CLI host under a dedicated Linux user with a persistent filesystem. The CLI serves loopback HTTP. Use SSH forwarding for a remote backend. The example uses a single writer and a cold backup. Multi-host failover needs separate storage replication, fencing and restore qualification.

1. Follow the [source setup](/quickstart#run-from-source) on the server and [define the `berry` command](/quickstart#use-berry-in-your-own-project). Create the [Echo starter](/reference/echo) or use `examples/echo` in a source checkout. Run the following commands in the project directory, keeping the private profile on a persistent disk.

   ```sh
   umask 077
   export BERRY_CONFIG_DIR="$HOME/berry-host"
   mkdir -p "$BERRY_CONFIG_DIR"
   export BERRY_SERVER_TOKEN="$(python3 -c 'import secrets; print(secrets.token_urlsafe(32))')"
   export BERRY_MANAGEMENT_TOKEN="$(python3 -c 'import secrets; print(secrets.token_urlsafe(32))')"
   berry runtime start --port 7810 --store "$BERRY_CONFIG_DIR/runtime.sqlite"
   berry deploy . --json
   ```

   Check the loopback URL printed at startup. If the CLI selected a different port, substitute that port for `7810` on both sides of the tunnel and in the client URL. Check it again after each restart. Use the deployed name `example.echo` as the session binding. Keep both credentials in your service’s secret store and supply them on each start. Give the application only the session credential. Under a service supervisor, add `--foreground` to the same start command.

2. On the backend machine, open `ssh -N -L 7810:127.0.0.1:7810 USER@SERVER` with your SSH account and hostname. Keep the same local and remote port so the HTTP host header matches the runtime listener. Leave that terminal open. In another terminal set `BERRY_RUNTIME_URL=http://127.0.0.1:7810`, supply the session token as `BERRY_SERVER_TOKEN` and Echo’s binding as `BERRY_BINDING`. Run the [SDK sample](/sdk#start-a-session). Expect `Hello, Ada!` and keep the session ID.
3. On the server, run `berry runtime stop`. With the writer stopped, back up the entire private profile, including SQLite sidecars, retained files and vault custody, to protected storage. Also back up separately configured stores, workspace directories, host configuration and the credentials from step 1. Preserve permissions, original paths and any OS-bound key protection. A session history export is useful for inspection and cannot start a restored runtime.

   For the self-contained profile above, choose a **new** backup directory on a protected backup volume and run these commands while the host is stopped. In this example the volume is mounted at `/mnt/private-backups`; substitute your mount point.

   ```sh
   backup_dir="$(mktemp -d /mnt/private-backups/berry.XXXXXX)"
   tar -C "$BERRY_CONFIG_DIR" -czf "$backup_dir/profile.tar.gz" .
   tar -tzf "$backup_dir/profile.tar.gz" >/dev/null
   ```
4. Restart with the same `berry runtime start --port 7810 --store "$BERRY_CONFIG_DIR/runtime.sqlite"` command. Read the saved greeting with `berry session read SESSION_ID --json`, using the ID from step 2. To update from source, stop the host, take the cold backup, check out the new revision and rerun `npm run dependencies:install` at the Berry root before restarting. [Worker compatibility](/recovery)
5. To exercise restore, use a separate host or isolated account with the matching CLI, workers and key protection. Restore the cold profile and external directories with the original ownership before starting a writer. Keep the old writer stopped while transferring ownership. Start with the original store and confirm Echo’s saved result. [Troubleshooting](/troubleshooting)

   With the archive privately mounted on the restore host and `backup_dir` set to its directory, use a new empty profile. This example stored SQLite inside the profile.

   ```sh
   export BERRY_CONFIG_DIR="$HOME/berry-host"
   mkdir -m 700 "$BERRY_CONFIG_DIR" &&
     tar -C "$BERRY_CONFIG_DIR" -xzf "$backup_dir/profile.tar.gz" &&
     berry runtime start --port 7810 --store "$BERRY_CONFIG_DIR/runtime.sqlite"
   berry session read SESSION_ID --json
   ```

## Berry Cloud (TBA)

Berry Cloud is unavailable in this release. This includes managed runtimes, Cloud Console, workspaces, integration keys, Berry Gateway and managed tools. You can deploy packages to a local runtime or your own server with [the CLI](/packages#check-build-and-deploy).
