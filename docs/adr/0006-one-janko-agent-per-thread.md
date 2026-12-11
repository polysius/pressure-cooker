# One @janko Agent per Thread, instead of Home threads, Starters and Hand off

v1 spread one piece of work across several Threads. An Agent had its own Home thread, a Task kept a separate Task thread, and a Hand off started a new Agent with a new Home thread in another Channel. Channel Starters set up stage Channels such as `#grill-me` and `#build`. Using v1, the Owner wanted everything about one piece of work in one Thread, and one Agent to talk to, the way one talks to a bot in Slack. So when the Owner writes a Message with `@janko` in a Channel, it starts a Thread with its own @janko Agent, a single Claude Code session. Grilling and building happen one after the other in that Thread. Only the Owner's Messages start Agents. Agents and Guests posting through the MCP server never do, so an Agent can't start more Agents on the Owner's plan. Starters, Hand off, Home threads and the stage Channels are removed. Tasks are hidden from the UI until Agents divide work among themselves again, with the later PR automation.

## Considered Options

- **Keep v1's split, with a Home thread and a Task thread.** It avoided Messages reaching the wrong Agent when a Task changed hands, but the Owner had to follow two Threads for one piece of work.
- **One Channel per project.** The Owner organizes Channels by area of life (`#general`, `#personal`, `#school`). Projects live in Threads and their folders ([ADR 0008](0008-root-folder-layout-made-by-code.md)).
- **The Owner types every slash command, with no orchestrating Agent.** This works, but the Owner wants to ask @janko in words and let it pick the skill ([ADR 0007](0007-owner-only-skills-through-a-run-card.md)).

## Consequences

- A Thread can hold several Agents over time, because a Fresh session Ends the current Agent and starts a new one in the same Thread, but only one at a time. Delivery stays simple: a reply goes to the Thread's current Agent.
- Every Agent is called @janko, so the earlier plan to message a specific Agent by writing `@agent-name` in any Thread is dropped.
