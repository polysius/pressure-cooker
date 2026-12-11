# One root folder with a folder per Channel and per Thread, made by code

The Owner wants the whole board to live in one folder, divided into one folder per Channel and one per Thread. Pressure Cooker keeps a root folder, by default `%USERPROFILE%\Pressure Cooker`, and makes `root\<channel>\<thread>` folders itself, in code: when a Channel is created or a Thread's Agent starts, and again at startup or after the root changes, to repair anything missing. Each Thread's Agent works in its Thread folder. An existing project is copied into a Channel folder, and a Thread adopts it when the Owner's Message that starts its Agent @-mentions it. Folder names are fixed when the folder is created, because renaming a folder under a running Claude Code session breaks the session.

## Considered Options

- **A Haiku or Sonnet Agent that rebuilds the folder structure when it's missing.** That was the Owner's first idea. Pressure Cooker already knows every Channel and Thread, so code does the same job instantly, for free, and the same way every time.
- **v1's Project folders, chosen anywhere on disk per Channel or Agent.** This scatters the Owner's work, and it needed a typed path.
- **Folder names that follow renamed labels.** This breaks any session running in the folder.

## Consequences

- Every Thread with an Agent gets a folder, even a quick question.
- Changing the root offers to move the existing folders, and only while no Agent is Working. Moved Threads keep their sessions: on 2026-12-11, a Claude Code session resumed by its ID from a different folder kept its conversation.
