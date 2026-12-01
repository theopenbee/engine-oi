# openbee oi engine

An [openbee](https://github.com/theopenbee/openbee) engine plugin that runs tasks with [oi](https://oi.egoist.dev), a coding agent in one native binary. It talks to oi over the [Agent Client Protocol](https://agentclientprotocol.com) (version 2) and is built on [`@theopenbee/engine-sdk`](https://www.npmjs.com/package/@theopenbee/engine-sdk).

## Requirements

You install oi 0.1.15 or newer and connect a model provider yourself. The plugin only starts it.

```sh
curl -fsSL https://oi.egoist.dev/install.sh | sh
oi secret set deepseek
```

Instead of `oi secret set`, you can give oi a provider key as an environment variable in openbee's **Env** settings (for example `DEEPSEEK_API_KEY`), or sign in with a subscription (`oi login codex`). openbee passes its environment, including these settings, to oi.

The plugin itself needs Node.js 20 or newer (or Bun).

## Install

```sh
openbee plugin install oi
```

Or from npm by package name:

```sh
openbee plugin install @theopenbee/engine-oi
```

Or from a local checkout:

```sh
git clone https://github.com/theopenbee/engine-oi.git
cd engine-oi
npm install
openbee plugin install "$(pwd)"
```

Then enable the plugin, and pick `oi` as the default engine or per worker.

## Settings

| Setting | Description |
|---|---|
| `path` | Path to the `oi` executable. Leave empty to use `oi` from `PATH`, or `~/.local/bin/oi` (Windows: `%LOCALAPPDATA%\Programs\oi\oi.exe`) where the install script puts it. |

The plugin checks the setting when it is enabled: it runs `oi --version` and shows the version, or the reason it failed (for example `oi not found on PATH`, or a version older than 0.1.15).

## Choosing a model

Set the worker's **Model** field in oi's `provider/model` form (for example `deepseek/deepseek-v4-flash`). The suggested models come from `oi models`, which lists the providers oi has a key or login for, so set the provider key first.

`-m provider/model` in the worker's engine arguments wins over the Model field. The plugin sets the model on every run, so a changed model also applies to a conversation that already exists. Without either, a new conversation uses the `model` from oi's config, and an existing one keeps the model it last used.

## Sessions

Each openbee conversation maps to one oi session; the mapping is kept in `~/.openbee/.oi/sessions/`. Sessions live in oi's own store (`~/.local/share/oi/`) and show up in `oi sessions`. When oi no longer has a session, the next message starts a new one.

Token usage is read with `oi checkpoint export` and summed per `provider/model`, sub-agents included. oi counts cached tokens inside its input count; the plugin reports them separately, so they are not counted twice.

## How it runs oi

```
oi rpc --yolo [extra args]
```

- `--yolo` lets oi run every tool call without asking, because nobody is there to answer. oi still applies your deny rules and keeps credential stores off limits.
- The prompt is sent over ACP; the run ends when oi is idle and no background sub-agent is still working. The reply is oi's last message.
- When openbee provides its MCP server, the plugin passes it in the session's `mcpServers`, with the API key in the `Authorization` header. oi keeps it to that session and redacts the key from tool output. The key never appears on the command line, in a file or in the run's log.
- Auto-update is disabled for runs started by openbee (`OI_NO_UPDATE=1`).
- Every message oi sends is written to the run's log file, which also feeds openbee's execution process view.

## Development

```sh
npm install
npm test
```

`npm install` also builds `dist/`; run `npm run build` after changing `src/`. The tests run the plugin against a fake `oi` that speaks ACP.

## License

MIT
