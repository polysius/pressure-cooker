# Skills only the Owner may start run through a Run card

`grill-with-docs`, `grill-me` and `pstack:poteto-mode` are marked `disable-model-invocation: true`, so an Agent cannot start them through the Skill tool. A slash command sent as a user Message does run them in a headless session, as tested on 2026-12-10. For grilling, @janko loads `grilling` and `domain-modeling` itself. Neither is marked, and they are exactly what `/grill-with-docs` loads. For a skill only the Owner may start, such as poteto-mode, @janko proposes the command and the brief it wrote in a Run card. Pressure Cooker sends that as an Owner Message only when the Owner clicks Run, or when the Owner's whole reply is `yes` or `run`. Any other reply goes to the Agent, and the card keeps waiting. By default the build starts in a fresh session, so poteto-mode begins with the brief and the docs and not the whole grilling conversation.

## Considered Options

- **Let @janko read the skill's SKILL.md and follow it.** This goes around the skill author's choice, and the skill would never load as itself.
- **Send the command whenever @janko asks.** The Agent alone would then decide to start a long build with full permissions on the Owner's plan.
- **Have the Owner type the slash commands.** This works, but the Owner wants to talk to @janko in words.

## Consequences

- The Run card is the only path by which an Agent's words become an Owner Message, so it must never run without the Owner's click or reply.
