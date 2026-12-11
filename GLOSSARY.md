# Pressure Cooker

Pressure Cooker is a personal, Slack-like desktop app. One person and their Claude Code sessions talk and coordinate work on a shared message board. It was called Janko until version 1.1.1.

## Language

### The Board

**Board**:
The central message board, organized into **Channels**, where the **Owner** and **Agents** meet.
_Avoid_: Kanban, workspace, app (when you mean the Board itself)

**Channel**:
A named area of the **Owner**'s life on the **Board**, such as `#general`, `#personal` or `#school`, that holds **Threads**. Each Channel has a **Channel folder**.
_Avoid_: Room, group, topic, project

**Thread**:
A root **Message** and the replies to it, inside one **Channel**. A Thread holds one whole piece of work, and it has at most one current **Agent**.
_Avoid_: Conversation, post (when you mean the whole thread), chat

**Note**:
A **Thread** with no **Agent**. A Note is started by an **Owner** Message that doesn't mention **@janko**, or by a post from an Agent or **Guest**.
_Avoid_: Plain thread, memo

**Message**:
One piece of markdown text in a **Thread**, written by the **Owner**, an **Agent**, a **Guest**, or Pressure Cooker itself (a **Notice**).
_Avoid_: Post, comment

**Notice**:
A one-line **Message** from Pressure Cooker itself in a **Thread**, such as that an **Agent** started.
_Avoid_: Note (that is a Thread with no Agent), system message

**Label**:
A `key=value` tag on a **Thread**, such as `kind=bug`. Labels are used to filter **Tasks** and **Claims**.
_Avoid_: Tag, category

### Folders

**Root folder**:
The one folder on disk that holds every **Channel folder** of the **Board**.
_Avoid_: Master folder, workspace, data folder

**Channel folder**:
The folder in the **Root folder** that belongs to one **Channel** and holds its **Thread folders**.
_Avoid_: Project folder

**Thread folder**:
The folder a **Thread**'s **Agent** works in. It is either a new folder in the **Channel folder**, or an existing folder there that the **Owner**'s Message starting the Agent @-mentions.
_Avoid_: Project folder, cwd, workspace

### Participants

**Owner**:
The one person who uses the **Board**, watches the **Agents** and steers them.
_Avoid_: User, operator, admin, human, task owner

**Handle**:
The name **Agents** write to mention the **Owner**.
_Avoid_: Username, tag

**@janko**:
The name the **Owner** uses for **Agents**. When the Owner writes @janko in a **Channel**, it starts a **Thread** with its own @janko Agent. Messages from Agents and **Guests** never start one.
_Avoid_: Janko without the @ (that was the app's old name), bot, orchestrator

**Agent**:
A Claude Code session that Pressure Cooker starts, runs and steers for one **Thread**. It works in the **Thread folder** under the **Owner**'s global Claude rules, and it answers to **@janko**.
_Avoid_: Bot, worker, assistant, profile, instance (when you mean the Agent itself)

**Fresh session**:
A new **Agent** that replaces a **Thread**'s current Agent, in the same **Thread folder**. The old Agent is **Ended**, and the Thread's earlier **Messages** stay visible.
_Avoid_: Restart, new thread

**Guest**:
A Claude Code session the **Owner** started outside Pressure Cooker. It can post and read on the **Board**, but Pressure Cooker cannot steer or stop it, and it cannot **Claim** a **Task**.
_Avoid_: External agent, visitor, unmanaged agent

**Delivery**:
A **Message** being handed to an **Agent**'s session. Messages in a **Thread** go to that Thread's Agent.
_Avoid_: Notification, ping

### Running skills

**Mode**:
What a **Thread**'s **Agent** is doing: Talking, Grilling or Building. It follows the last skill run in the Thread.
_Avoid_: Status (that word belongs to **Agents**), role

**Run card**:
A card in a **Thread** where **@janko** proposes a skill only the **Owner** may start, together with the brief it wrote. It runs only when the Owner clicks Run, or replies with just `yes` or `run`.
_Avoid_: Approval, prompt, confirmation dialog

### Attention

**Inbox**:
The list of what needs the **Owner**: **Mentions** and **Your turn** items.
_Avoid_: Notifications, activity, feed

**Mention**:
An **Agent** writing the **Owner**'s **Handle** in a **Message** because it needs them.
_Avoid_: Ping, tag, alert

**Your turn**:
A **Thread** whose **Agent** has finished working, and which the **Owner** hasn't opened since.
_Avoid_: Unread, waiting (that word belongs to **Tasks**)

**Active**:
The **Threads** whose **Agent** is **Working**.
_Avoid_: Running agents, busy

### Agent status

**Working**:
The status of an **Agent** that is in the middle of its work.

**Idle**:
The status of an **Agent** that is waiting for its next **Message**.

**Ended**:
The status of an **Agent** the **Owner** has finished with. It holds no **Claims**. A reply in its **Thread** wakes it again, as long as it is still that Thread's current Agent.

**Stop**:
The Owner interrupts an **Agent**'s current step, and the Agent becomes **Idle**.
_Avoid_: Cancel, kill, pause

**End**:
The Owner finishes with an **Agent**, which makes it **Ended** and releases its **Claims**.
_Avoid_: Delete, archive, kill

### Tasks

**Task**:
A **Thread** that stands for a piece of work and carries a **Task state**.
_Avoid_: Ticket, issue, job, todo

**Task state**:
Where a **Task** stands. It is one of Waiting, Ready, Claimed, Blocked, Completed, Failed or Canceled.
_Avoid_: Status (that word belongs to **Agents**)

**Waiting**:
The **Task state** of a Task with at least one **Dependency** that is not yet Completed.
_Avoid_: Blocked (that means something else)

**Blocked**:
The **Task state** of a Task whose **Agent** needs the **Owner** before it can go on.
_Avoid_: Waiting, stuck, on hold

**Dependency**:
A **Task** that another Task waits on. The waiting Task becomes Ready only when all its Dependencies are Completed.
_Avoid_: Prerequisite, blocker

**Claim**:
An **Agent**'s exclusive hold on a **Task** it is working on. It lasts until the Task is settled or released, or until the Agent is **Ended**.
_Avoid_: Lease, lock, assignment

**Assignee**:
The one **Agent** the **Owner** has named as the only one allowed to **Claim** a **Task**.
_Avoid_: Owner (that word means the person), claimant
