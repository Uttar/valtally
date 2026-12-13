# Valtally

A self-hosted web app for tracking accounts, spending, income and budgets.

[**Try the demo**](https://valtally.app/demo/) · [Run locally](#run-locally) · [Use with ChatGPT](#use-with-chatgpt) · [Browse screenshots](.github/screenshots/README.md)

The interactive demo opens without signing in. To explore five more profiles,
[sign in to the hosted demo](https://app.valtally.app/login?demo=1).

- **Username** — `demo1`, `demo2`, `demo3`, `demo4` or `demo5`
- **Password for all five accounts** — `demo`

Both demos use fictional data and are read-only.

[![Valtally overview with six months of net worth, spending by category and upcoming payments](.github/screenshots/overview.png)](.github/screenshots/README.md#overview)

[Spending by category](.github/screenshots/README.md#spending-by-category) · [Monthly cash flow](.github/screenshots/README.md#monthly-cash-flow) · [Annual cash flow](.github/screenshots/README.md#annual-cash-flow) · [All six screenshots →](.github/screenshots/README.md)

## Run locally

[Install and start Docker](https://docs.docker.com/compose/install/).

- **Windows and macOS** — Docker Desktop with Linux containers
- **Linux** — Docker Engine with Buildx and Compose

Clone or unzip this repository. In PowerShell or a terminal, run this command
from the folder containing `compose.yaml`.

```sh
docker compose up --build -d --wait
```

When it finishes, open <http://127.0.0.1:8080> and sign in with **`admin` / `admin`**.
Complete setup, then choose **Accounts → Add account**.

Stop with `docker compose down`. Repeat the start command to resume.
**Adding `--volumes` to `down` deletes your data.**

Keep this default login on localhost. [Change the port](docs/operations/configuration.md#if-port-8080-is-busy)
or [configure a private installation](docs/operations/configuration.md#configure-your-own-installation).

## Use with ChatGPT

Connect your own space with the [Valtally app for ChatGPT](https://chatgpt.com/plugins/plugin_asdk_app_6ace7f462c748191b2bb4b7d7c2e7ce5)
or [set up MCP for a self-hosted instance](docs/operations/self-hosted-mcp.md#chatgpt-and-oauth-capable-clients).

[View ChatGPT examples](.github/screenshots/README.md#chatgpt-import-preview)

[Docs](docs/README.md) · [Connect an AI assistant](docs/operations/self-hosted-mcp.md) · [Contribute](CONTRIBUTING.md) · [MIT license](LICENSE)
