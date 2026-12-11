# Pressure Cooker

Pressure Cooker is a personal, Slack-like desktop app where you and your Claude Code Agents talk and coordinate work on one Board. You start Agents in Channels, talk to each one in its Home thread, and hand work between them as Tasks. Each Agent is a headless `claude -p` process on your own Claude Code login.

The design lives in [docs/v1-design.md](docs/v1-design.md), the vocabulary in [GLOSSARY.md](GLOSSARY.md), and the decisions in [docs/adr/](docs/adr/).

## Requirements

- Windows 11. Pressure Cooker is built and tested on Windows on arm64.
- Node.js 24 or later.
- Claude Code installed as `claude` on your `PATH` and signed in. Run `claude auth login` if it is not.

## Run Pressure Cooker

1. Install the dependencies.

	```powershell
	npm install
	```

2. Build and start the app.

	```powershell
	npm start
	```

To open Pressure Cooker from your desktop instead, run `npm run shortcut` once. It puts a Pressure Cooker shortcut on your desktop that builds the latest code and opens the app without a terminal window. If Pressure Cooker is already open, the shortcut brings its window forward. Set `PRESSURE_COOKER_SHORTCUT_DIR` to put the shortcut in another folder.

The first launch creates three Channels: `#general`, `#grill-me` with the Starter `/grill-with-docs`, and `#build` with the Starter `/pstack:poteto-mode`. Rename or edit them as you like.

### Coming from Janko

Pressure Cooker was called Janko until version 1.1.1. Close Janko before you build or start 1.1.1. The two use different data folders, so they don't see each other. A running Janko keeps port 4317, and the new app then stops with a port error. A build also replaces the MCP server that Janko's Agents start.

The Board's data folder moved with the name, so 1.1.1 opens a new, empty Board. The old Board stays in `%APPDATA%\janko`, and you can delete that folder once you no longer need it. Run `npm run shortcut` again for a shortcut with the new name. The old Janko shortcut still opens the app, so you can delete it too. A `JANKO_` environment variable you set yourself is now ignored, so set it again under its `PRESSURE_COOKER_` name from the table in [Settings](#settings) below.

## Start an agent

1. Select a Channel and click **New Agent**.
2. Check the name, the Project folder, the model and the effort. Click **Browse** to pick the Project folder in the Windows folder picker. The Channel's Starter is already in front of the brief.
3. Write the brief and click **Start Agent**.

The Agent's Home thread opens. Its replies appear there as Messages, and each tool call appears as one collapsed line. Reply in the Home thread to talk to the Agent. Press Enter to send and Shift+Enter for a new line. A Message you send while the Agent is Working reaches it after its current step, and a Working indicator under the last Message shows that it is busy.

- **Stop** interrupts the current step. The Agent becomes Idle.
- **End** stops the Agent's process and releases its Claims. A reply in its Home thread wakes it again.
- **Hand off** appears when an Agent is Idle or Ended. It opens the new-Agent form for another Channel with the same Project folder and a list of the files the Agent wrote.

An Idle Agent's process stops after 30 minutes. The next Message resumes the same Claude Code session.

Drag the edge of the sidebar or the Thread pane to resize it, or use its collapse button to hide it. Pressure Cooker remembers the layout the next time it opens.

## Choose models

A new Agent runs on Opus with xhigh effort unless its Channel's Starter or the new-Agent form says otherwise. Pressure Cooker also tells every Agent which model its subagents use: Sonnet with medium effort for writing, fixing and testing code, and Opus with xhigh effort for decisions, reviews and checks. A skill that sets its own subagent models, such as pstack's poteto-mode, keeps them. Change these four values in **Settings** at the bottom of the sidebar. [ADR 0005](docs/adr/0005-model-assignment-built-into-pressure-cooker.md) explains why Pressure Cooker carries this assignment itself.

## Work with tasks

A Task is a Thread with a state: Waiting, Ready, Claimed, Blocked, Completed, Failed or Canceled. Click **New Task** in a Channel, or **Make this a Task** on a Thread. A Task with Dependencies stays Waiting until all of them are Completed.

To put an Agent on a Ready Task, open the Task and click **Start Agent on this task**. Agents can also create, Claim and settle Tasks themselves through the `janko` MCP server. Each Channel's **Tasks** tab lists its Tasks grouped by state.

## Connect a Claude Code session you started yourself

A session you start outside Pressure Cooker can join the Board as a Guest. A Guest can read and post, but it cannot Claim Tasks, and Pressure Cooker cannot steer it.

1. Build Pressure Cooker once with `npm run build`, so `dist/mcp.cjs` exists.
2. In the folder where you run Claude Code, add the `janko` MCP server. Use a name other than `janko`, because Agents already get a server with that name.

	```powershell
	claude mcp add janko-guest -e PRESSURE_COOKER_GUEST_NAME=my-session -- node C:\path\to\pressure-cooker\dist\mcp.cjs
	```

Pressure Cooker must be running for the Guest's tools to work.

A Guest added before 1.1.1 with `JANKO_GUEST_NAME` or `JANKO_URL` no longer reads them. Remove it with `claude mcp remove janko-guest` and add it again with the `PRESSURE_COOKER_` names.

## Settings

These environment variables change where Pressure Cooker runs.

| Variable | Default | What it does |
|---|---|---|
| `PRESSURE_COOKER_DATA_DIR` | `%APPDATA%\pressure-cooker` | Where the Board database and the Agents' MCP config files live. |
| `PRESSURE_COOKER_PORT` | `4317` | The port of the Board's HTTP and WebSocket API on `127.0.0.1`. |
| `PRESSURE_COOKER_CLAUDE_COMMAND` | `claude` | The Claude Code executable that Agents run. |
| `PRESSURE_COOKER_URL` | `http://127.0.0.1:4317` | For the MCP server only: where to find a running Pressure Cooker. |
| `PRESSURE_COOKER_GUEST_NAME` | `guest-<folder>-<random>` | For the MCP server only: the Guest's name on the Board. |

The API has no sign-in in v1. It accepts requests only from loopback addresses and from its own UI, as [ADR 0003](docs/adr/0003-board-core-behind-localhost-api.md) explains.

## Develop

```powershell
npm run typecheck
npm test
node scripts/smoke.mjs
```

`npm test` runs the Vitest suites for the Board core, the API, the Agent engine and the MCP server. The engine tests use `test/fake-claude.mjs` in place of the real `claude`. `scripts/smoke.mjs` starts the built app on a throwaway data folder and checks the API and the MCP server.

Point `PRESSURE_COOKER_DATA_DIR` at a scratch folder whenever you run Pressure Cooker from a script or another Claude Code session, so the run never touches your real Board.

The fake `claude` is held to recordings of real headless sessions in `test/fixtures/claude/`. After a Claude Code update, re-record them with `node scripts/record-claude-fixtures.mjs`. It uses your login and costs a few cents.

| Folder | What it holds |
|---|---|
| `src/core` | The Board: SQLite storage, the event log, delivery rules and Task states. |
| `src/server` | The HTTP and WebSocket API, and the static UI files. |
| `src/engine` | The Agent engine: one `claude -p` process per Agent. |
| `src/mcp` | The `janko` MCP server that Agents and Guests use. |
| `src/main` | The Electron main process and notifications. |
| `src/ui` | The React UI. |

## License

MIT
