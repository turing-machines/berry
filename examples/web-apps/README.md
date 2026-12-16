# Apps with agent routines

From the repository root, choose an example directory and run the package. Open the private link the CLI prints.

```sh
cd examples/web-apps/react-initials
berry run .
```

| Example | App implementation |
| --- | --- |
| [Word count](html-word-count) | Handwritten HTML |
| [Initials](react-initials) | React and JSX |
| [URL slug](vue-slug) | Vue |
| [Reading time](jinja-reading-time) | Python and Jinja, rendered at build time |
| [Word sorter](erb-sort) | Ruby and ERB, rendered at build time |
| [Word frequency](express-frequency) | Node.js and Express |
| [Headline](hono-headline) | TypeScript and Hono |
| [Acronyms](flask-acronym) | Python and Flask |
| [Unique words](webrick-unique) | Ruby and WEBrick |
| [Character count](java-length) | Java and JDK HttpServer |

The manifest selects a session routine and exposes the example's calculation as `work`. A browser submission sends input to the open session and reads its matching output. Word count and character count use JavaScript. The other eight examples require a configured generation model. For a one-off calculation from the command line, run `berry run . --export work --input "Ada Byron Lovelace"` in the initials example.

The UI directory contains the built page. The server examples also include their original backend sources. The [web chat](../web-chat/README.md) uses the same session API for conversations and attachments.

## Verify the apps

From a [development checkout](../../CONTRIBUTING.md) with the root dependencies installed, run the following at the Berry root.

```sh
npm run browser:install
node examples/web-apps/verify.mjs
```

The check runs the forms and chat in Chromium with a controlled provider. To use a configured provider for the model-backed forms, add `--live` to the last command. The provider may charge for each request.

## Rebuild the pages

Use a POSIX shell with Ruby, Python and uv. Start at the Berry root. The following commands regenerate the checked-in assets.

```sh
cd examples/web-apps
npm ci
uv venv --python 3.12
uv pip install -r requirements.txt
. .venv/bin/activate
node prepare.mjs
```
