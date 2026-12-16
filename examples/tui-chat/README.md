# Terminal chat

Choose a generation model with `berry runtime models`. Run `berry run .` in this directory for the fullscreen chat. Enter sends a message. To leave a draft on screen, press Ctrl+]. From any directory on the same computer, run `berry session open SESSION_ID` to return to the live chat. Ctrl+D exits the chat interface. The [entrypoint](MAIN.mjs) reads session input and publishes replies from the [chat prompt](chat.md). The [terminal app](ui/chat.mjs) displays both ports.

## Continue after a restart

Use a local test profile with a configured generation model. Restarting its host affects all sessions in that profile. Deploy the package and start a persistent session using its name.

```sh
berry runtime start
berry deploy . --json
session=$(berry run example.tui-chat --persist --background)
berry session open "$session"
```

Type `Remember that my project is called Cedar.` After the reply, press Ctrl+] to leave the viewer. Restart the local host with the same profile and reopen the session.

```sh
berry runtime stop
berry runtime start
berry session open "$session"
```

Ask `What is my project called?` The answer should recall **Cedar**. `berry session messages "$session"` shows the conversation. To change the local model later, use `berry runtime models`.
