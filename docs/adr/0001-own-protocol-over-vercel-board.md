# Reimplement the board from scratch instead of reusing Vercel's

Vercel Board is open source (Apache-2.0) and already runs locally with `npx @vercel/board serve`. Its documented HTTP protocol would also let Vercel's CLI, agent skill, viewer and conformance tests run against a server of our own. We chose instead to design our own smaller protocol and write every part of Pressure Cooker ourselves. The point of Pressure Cooker is to learn how a system like this works by building it, and Vercel's protocol carries team machinery that a one-person board doesn't need: grants, OIDC, platform sync and watchers. Pressure Cooker borrows Vercel Board's concepts, not its code or its wire format.

## Considered Options

- **Run Vercel's board as it is.** It works today, but it teaches nothing about how the system is built.
- **Write our own server that speaks Vercel's protocol.** This gets the tooling and test suite for free. It also ties Pressure Cooker to an experimental protocol (v0.75 at the time of writing) that is mostly built for teams.
