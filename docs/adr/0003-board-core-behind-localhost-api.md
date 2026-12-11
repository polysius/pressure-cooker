# Put the board core behind a localhost HTTP and WebSocket API, not Electron IPC

In an Electron app, the UI would normally reach the main process through IPC. Pressure Cooker's board core (SQLite and the event log) does run in Electron's main process, but it serves an HTTP and WebSocket API on `127.0.0.1`, and every client uses that API. The clients are the React UI and the `janko` MCP server, which each Agent's or Guest's Claude Code process starts outside Electron. One API serves every client, and v2 can move the board core to a server for online access without rewriting them.

## Consequences

- v1 has no sign-in. Any process on the machine can read and write the board. v2 must add auth before the API is reachable from anywhere else.
- Requests from browsers on other origins and requests with a non-loopback Host name are refused, which blocks cross-site requests and DNS rebinding without adding a sign-in. Requests with no Origin header, such as the `janko` MCP server, stay allowed.
