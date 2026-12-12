# Pressure Cooker

Pressure Cooker is a personal, Slack-like desktop app where you and your Claude Code Agents talk on one Board. You write `@janko` in a Channel to start a Thread with its own Agent, and that Thread holds the whole piece of work: questions, grilling, building. Each Agent is a headless `claude -p` process on your own Claude Code login, working in its own folder.

The design lives in [docs/v1-design.md](docs/v1-design.md) and [docs/v1.1-design.md](docs/v1.1-design.md), the vocabulary in [GLOSSARY.md](GLOSSARY.md), and the decisions in [docs/adr/](docs/adr/).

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

The first launch creates `#general`. Add Channels for the areas of your life, such as `#personal` and `#school`.

### Coming from 1.1

The first launch of 1.2.0 updates the Board and keeps a copy of it from before, `board.sqlite.pre-1.2.0`, next to it. Each Agent's Home thread becomes that Agent's Thread, and existing Agents keep working in their folders. `#grill-me` and `#build` stay as ordinary Channels without Starters. Old Tasks stay in their Channel and look like ordinary Threads, but a reply in a claimed one still reaches the Agent holding it.

To go back to 1.1, close the app, delete `board.sqlite-wal` and `board.sqlite-shm` if they are there, and copy `board.sqlite.pre-1.2.0` over `board.sqlite`. Opening it with 1.2.0 again updates it again.

### Coming from Janko

Pressure Cooker was called Janko until version 1.1.1. Close Janko before you build or start 1.1.1. The two use different data folders, so they don't see each other. A running Janko keeps port 4317, and the new app then stops with a port error. A build also replaces the MCP server that Janko's Agents start.

The Board's data folder moved with the name, so 1.1.1 opens a new, empty Board. The old Board stays in `%APPDATA%\janko`, and you can delete that folder once you no longer need it. Run `npm run shortcut` again for a shortcut with the new name. The old Janko shortcut still opens the app, so you can delete it too. A `JANKO_` environment variable you set yourself is now ignored, so set it again under its `PRESSURE_COOKER_` name from the table in [Settings](#settings) below.

## Start an agent

Select a Channel and write a Message with `@janko` in it, such as `@janko what does this error mean?`. Pick the model and effort next to **Send** if you want other than the defaults. The Message starts a Thread with its own @janko Agent, which reads your Message first. A Message without `@janko` starts a Note, a Thread with no Agent. Writing `@janko` in a reply to a Note starts an Agent there, and it reads the Note's earlier Messages first.

Inside a Thread you talk to its Agent directly, with no `@` needed. Its replies appear as Messages, and each tool call appears as one collapsed line. Press Enter to send and Shift+Enter for a new line. A Message you send while the Agent is Working reaches it after its current step, and a Working indicator under the last Message shows that it is busy. The sidebar's **Active** list shows every Thread whose Agent is Working.

- **Stop** interrupts the current step. The Agent becomes Idle.
- **End** stops the Agent's process. A reply in its Thread wakes it again.
- **Fresh session** ends the Agent and starts a new one in the same Thread and folder. The next Message you write reaches the new Agent, and the earlier Messages stay on screen.

An Idle Agent's process stops after 30 minutes. The next Message resumes the same Claude Code session.

Only your own Messages start Agents. Agents and Guests posting through the MCP server start Notes.

## Grill and build

Ask @janko to grill you on an idea, and it loads the `grilling` and `domain-modeling` skills itself, the same ones `/grill-with-docs` loads. Its questions and the docs it writes stay in the Thread and its folder.

When you ask it to build, @janko writes a brief from the grilling, with the paths of the docs it produced, and posts a **Run card** in the Thread. The card shows the command, such as `/pstack:poteto-mode`, the brief, which you can edit, and a **Start the build in a Fresh session** switch, on by default. Nothing runs until you click **Run** or reply with just `yes` or `run`. Any other reply, such as `yes, but use sonnet`, goes to @janko and the card keeps waiting. A newer card replaces one that is still waiting, and **Dismiss** throws one away.

With the switch on, the build starts as the first Message of a Fresh session in the same folder, so it begins from the brief and the docs rather than the whole grilling conversation. With the switch off, it goes to the Agent you have been talking to, and only while that Agent is Idle: Run is greyed out and a `yes` is refused until it finishes. A `yes` runs only the card you are looking at, so if @janko posts a newer card just before you reply, Pressure Cooker asks you to read it first. Starting a Fresh session ends a card that is still waiting. The card is the only way an Agent's words become your Message, because skills like poteto-mode are marked as yours to start ([ADR 0007](docs/adr/0007-owner-only-skills-through-a-run-card.md)).

### Mode colors

Each of @janko's Messages is tinted by what the Thread was doing when it was written, its **Mode**. A Thread starts out Talking, with no tint. It turns Grilling, blue, once the grilling skills load, and Building, red, once a Run card runs poteto-mode. During a build, the tool lines of poteto-mode's helpers show in a lighter red, indented under the rest. Only the grilling skills and poteto-mode change the Mode, and nothing turns it back to Talking. Change the three colors in **Settings**.

## The Inbox

The **Inbox** at the top of the sidebar lists what needs you, with a count:

- **Mention:** an Agent wrote your Handle, `@owner` unless you change it in **Settings**. @janko is told to write it whenever it needs a decision from you. A Mention also shows a Windows notification.
- **Your turn:** a Thread's Agent finished working and you haven't looked at that Thread since. Windows shows its "is idle" notification as before.

Click an item to open its Thread in the side pane, and the item clears once the Thread is in view. A Thread you are already looking at never gains an item. A change to your Handle reaches an Agent the next time its process starts.

## Folders

Everything lives in one root folder, `%USERPROFILE%\Pressure Cooker` unless you change it in **Settings**. Each Channel has a folder there, and each Thread with an Agent has a folder inside its Channel's folder, named from the Thread's first line. The Agent works in that folder. Pressure Cooker makes these folders itself, and makes any that are missing again when it starts. Renaming a Channel or a Thread changes only its label, never its folder.

To work on a project you already have, copy it into a Channel folder, for example `Pressure Cooker\personal\doom`. Then start the Agent with a Message that names the folder, such as `@janko @doom fix the save menu`. The Thread works in that folder instead of making a new one. Typing `@` in a composer lists `@janko` and the folders in that Channel's folder. A folder whose name has a space is written in quotes, such as `@"My Project"`, and the list does that for you.

When you choose another root folder in **Settings**, you can move the existing Channel folders there, with every Thread folder inside them. Pressure Cooker refuses the move while an Agent is Working, so wait until every Agent is Idle. Idle Agents carry on with the same session in the new place. Thread folders outside the Channel folders, such as projects from before 1.2.0, stay where they are. The move works only within one drive. If a folder is in use or the move fails, the folders that moved go back, and the message names any that could not. You can also leave the folders where they are: existing Threads then keep working in them, and new Channels and Threads use the new root.

Drag the edge of the sidebar or the Thread pane to resize it, or use its collapse button to hide it. Pressure Cooker remembers the layout the next time it opens.

## Choose models

A new Agent runs on Opus with xhigh effort unless you pick another model or effort next to **Send**. You can change both later from the Thread's header, and the change applies at the Agent's next Message. Pressure Cooker also tells every Agent which model its subagents use: Sonnet with medium effort for writing, fixing and testing code, and Opus with xhigh effort for decisions, reviews and checks. A skill that sets its own subagent models, such as pstack's poteto-mode, keeps them. Change these four values in **Settings** at the bottom of the sidebar. [ADR 0005](docs/adr/0005-model-assignment-built-into-pressure-cooker.md) explains why Pressure Cooker carries this assignment itself.

## Connect a Claude Code session you started yourself

A session you start outside Pressure Cooker can join the Board as a Guest. A Guest can read and post, but Pressure Cooker cannot steer it, and its posts never start an Agent.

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
| `PRESSURE_COOKER_ROOT` | `%USERPROFILE%\Pressure Cooker` | The root folder until you choose one in **Settings**. |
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

Point `PRESSURE_COOKER_DATA_DIR` and `PRESSURE_COOKER_ROOT` at scratch folders whenever you run Pressure Cooker from a script or another Claude Code session, so the run never touches your real Board or your folders.

The fake `claude` is held to recordings of real headless sessions in `test/fixtures/claude/`. After a Claude Code update, re-record them with `node scripts/record-claude-fixtures.mjs`. It uses your login and costs a few cents.

| Folder | What it holds |
|---|---|
| `src/core` | The Board: SQLite storage, the event log, delivery rules, the folder layout and Task states. |
| `src/server` | The HTTP and WebSocket API, and the static UI files. |
| `src/engine` | The Agent engine: one `claude -p` process per Agent. |
| `src/mcp` | The `janko` MCP server that Agents and Guests use. |
| `src/main` | The Electron main process and notifications. |
| `src/ui` | The React UI. |

## License

MIT
