# Drive Agents through headless Claude Code, not the Agent SDK or channels

The Owner's Claude plan offers no API keys. The Agent SDK docs direct apps to API-key auth and bar products from offering claude.ai login. Channels, which push messages into a running interactive session, are a research preview. They need a "development channels" warning to be accepted at every launch, and their Windows support is unconfirmed. Pressure Cooker therefore runs each Agent as one long-lived headless `claude -p` process under the Owner's own CLI login, with `--input-format stream-json` and `--output-format stream-json`. This is the same headless approach the Owner had already used in an earlier personal project. In testing, the first reply in a process took about 8 seconds, mostly startup, and later replies took about 1 second.

## Considered Options

- **Agent SDK.** It needs an API key.
- **Interactive sessions in hidden terminals, with channels.** It depends on a research-preview flag, a warning the Owner must accept at every launch, and unconfirmed Windows support.
- **Only sessions the Owner starts by hand.** Pressure Cooker could not start, stop or message them. These survive as Guests.
- **One `claude -p --resume` process per message.** It's fully documented, but every message would pay the roughly 8 to 11 second startup cost, and a message sent mid-task would have to wait for the turn to end.
- **The cross-session messaging socket.** Its message format is undocumented.
- **Stop hooks that keep a turn going.** They stop after 8 automatic continuations.

## Consequences

- The stdin message format is the one the Agent SDK uses, and it's documented only through the SDK. A Claude Code update could change it, so the engine should keep that format in one small, well-tested place.
- Agent sessions don't appear in the `claude --resume` picker, but they can still be resumed there by session ID.
- A turn can end while background subagents still run, and claude starts a turn of its own when they finish. The engine tracks the process's `background_tasks_changed` list and keeps the Agent Working until it is empty, because the idle timeout would kill the subagents and an early Idle would notify the Owner too soon.
- The Agent's status is not a state the engine moves through. It is derived from independent facts about the process (a turn in flight, Messages not yet echoed, background tasks, an expected wake turn, a Stop in progress), so no two events can leave it contradicting itself.
- A Message claude has not echoed is written again once. If it is still unechoed after that, claude most likely read it and the echo has a shape we do not know, so the engine counts it sent and logs `pressure-cooker.echo-unmatched` rather than rerunning it for ever.
