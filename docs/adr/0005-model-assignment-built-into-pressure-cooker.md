# Pressure Cooker sets each Agent's model and tells it which model its subagents use

The Owner assigns models by role. An agent that makes decisions runs on Opus at xhigh effort, and a coding agent runs on Sonnet at medium effort. pstack's poteto-mode already follows this assignment through the Owner's global rules. The v1 design had Pressure Cooker leave models to Claude Code's default and repeat none of the Owner's rules, so the assignment held only for Agents that ran pstack, and only while the global rules said so.

Pressure Cooker now carries the assignment itself. An Agent with no model chosen starts on Opus at xhigh effort, and Pressure Cooker's appended system prompt tells every Agent that subagents which write, fix or test code run on Sonnet at medium effort, and subagents which decide, review or check run on Opus at xhigh effort. A skill that sets its own subagent models, as pstack's poteto-mode does through the Owner's pstack rules, keeps them, because the Owner wants a pstack run to follow pstack's assignment. The four values live in Pressure Cooker's settings, so the Owner changes them in one place. A Starter can still set its own model and effort, and the new-Agent form can override both.

## Considered Options

- **Keep Claude Code's default and rely on the global rules.** This holds only when an Agent runs pstack, and a plain Agent would run on whatever the Owner's default is that day.
- **Pick the model from the Channel.** A Channel such as `#build` holds an Agent that decides and plans, while its subagents write the code. The Channel cannot tell those apart, but the Agent can, at the moment it starts a subagent.

## Consequences

- This is the one place where Pressure Cooker repeats a rule from the Owner's global setup. A change to the assignment belongs in both places: the global pstack rules for pstack runs, and Pressure Cooker's settings for everything else.
- Opus at xhigh effort uses more of the Owner's plan than the Claude Code default did. An Agent's model and effort can be changed from its Home thread, and the change applies at the next Message.
