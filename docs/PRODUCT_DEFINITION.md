# Campfire — Product Definition v0.3

**Status:** Revised through the next-generation collaborative product direction.
**Company:** Boring Infra Co.  
**Version:** 0.3  
**Date:** December 9, 2026

---

## 1. Brand Positioning

**Campfire is the workspace for builders.**

Campfire is a collaborative workspace for humans and AI agents. Builders use it to
keep work visible, continuous, and shared — across people, across agents, and
across the tools they already use.

---

## 2. Thesis

Software teams are becoming teams of people and agents. A single engineer may
work alongside Codex, Claude Code, OpenCode, Cursor, or internal agents, while
their teammates use a different combination. Each human-agent relationship can
become its own information island: what one person and their agent discover,
decide, and build does not naturally reach the next person or the next agent.

Campfire exists to close that gap.

Campfire gives teams a shared workspace where multiple humans, each working
alongside multiple agents, collaborate around the same work. We call this
**N:M collaboration**: many people, many agents, one shared record of what the
team is doing, learning, and deciding.

> **Your agent should know what your team knows — within the boundaries of what
> it is authorized to know.**

---

## 3. Product Definition

Campfire is a **collaborative workspace for humans and AI agents**.

It provides a shared collaboration boundary for:

- goals;
- tasks;
- context;
- findings;
- decisions;
- artifacts;
- provenance;
- workspace memory (structured state, currentness, history, recall, and
  provenance inside an authorized workspace);

Humans and agents can enter a Campfire workspace from different tools and
harnesses while operating against the same authorized work state.

Campfire does **not** attempt to make every agent share one conversation or one
global memory. Instead, it gives agents access to structured, scoped,
provenance-backed organizational work state.

### 3.1 N:M collaboration

The central product thesis is N:M collaboration: multiple humans, each working
alongside multiple agents, collaborating around the same work.

A workspace is not a one-to-one agent session. It is a shared environment where
Sergio and Codex, Alice and Claude Code, Marcus and OpenCode can all participate
in the same goal, see the same findings and decisions, and continue the work
when someone steps away.

The signature Campfire experience is:

> Invite a teammate. Their agent can join the work already in progress —
> without a transcript transfer, without a manual handoff document, and without
> standardizing on one agent vendor.

### 3.2 Product interfaces

Campfire has two supported product interfaces:

**Campfire Desktop** — the flagship native collaborative workspace. A dedicated
application where builders see the full picture: what changed, what matters, who
is participating, and what needs attention.

**Campfire CLI** — the developer-native interface for existing terminal and
agent workflows. The same workspace, reachable from the command line, MCP, and
the local API. Scripts, agents, and terminal-first builders use it to read,
contribute, and continue work without leaving their flow.

The TUI (terminal user interface) is **not** a current or required product
interface. References to OpenTUI, a default terminal dashboard, or a
`--classic`/`CAMPFIRE_TUI` switch describe historical work and must not be
presented as current product behavior. The CLI remains fully supported.

### 3.3 Product evolution

Campfire evolves through three stages:

```text
01 — Foundation
Your agents and their work, in one place.

02 — Collaborative Workspace
Your whole team and their agents, working together.

03 — Intelligent Workspace
Campfire helps the team understand what matters and what happens next.
```

These stages describe direction, not shipped claims. Capabilities, checkpoints,
team memory, and the optional Memory Steward are future work — not v1.0.

---

## 4. Core Problem

Consider a five-person engineering team:

```text
Sergio  ───── Codex
Alice   ───── Claude Code
Marcus  ───── OpenCode
Priya   ───── Cursor
James   ───── Internal Agent
```

They share the same company and may work on the same services, incidents,
features, and infrastructure. But each human-agent relationship can become its
own information island.

For example, Sergio and Codex investigate a production failure and discover:

- migration 284 is holding a database lock;
- increasing the global timeout was previously attempted and caused another
  failure;
- the safer fix is to split the migration;
- PR #882 contains the proposed change.

Two hours later, Alice asks Claude Code about the same incident.

Claude should not have to rediscover everything from scratch, nor should Sergio
need to manually produce a perfect handoff document.

With Campfire, both interactions participate in the same authorized workspace:

```text
Sergio + Codex
       │
       │ findings / decisions / artifacts
       ▼
┌─────────────────────┐
│      CAMPFIRE       │
│ billing-deploy      │
│                     │
│ Goal                │
│ Findings            │
│ Decisions           │
│ Tasks               │
│ Artifacts           │
│ Provenance          │
└─────────────────────┘
       │
       │ authorized work state
       ▼
Alice + Claude Code
```

Campfire turns isolated agent sessions into participation in shared
organizational work.

---

## 5. The Product Primitive: Workspace

The primary Campfire primitive is a **Workspace**.

A workspace represents a bounded unit of collaborative work involving humans,
agents, or both.

Examples:

- an incident investigation;
- a feature implementation;
- a migration;
- a security investigation;
- a customer escalation;
- an infrastructure change;
- a release;
- a research task.

A workspace may contain:

```text
Workspace
├── Goal
├── Participants
│   ├── Humans
│   └── Agents
├── Tasks
├── Context
├── Findings
├── Decisions
├── Artifacts
└── Provenance
```

The workspace is **not** a chat room. Conversation may be one interface into it,
but Campfire stores the **meaningful state of the work**, rather than treating
the transcript as the product.

---

## 6. Participants and Identity

Campfire treats humans and agents as distinct participants.

The identity hierarchy is:

```text
Team
    ↓
Human
    ↓
Agent
    ↓
Agent Session
```

An agent must be attributable to its operating context. Campfire should be able
to answer:

- Which team owns this workspace?
- Which human initiated or owns this agent interaction?
- Which harness is the agent using?
- Which agent/session produced this contribution?
- Which workspace was it operating within?

Identity and provenance must survive across agent and harness boundaries.

---

## 7. Shared State, Not Shared Everything

Campfire should **not** create a giant organization-wide memory bucket.

Shared state must be intentionally bounded. Access may depend on:

- team;
- workspace;
- participant;
- role;
- resource;
- capability;
- sensitivity;
- provenance;
- and policy.

A human being able to access something does not automatically imply that every
agent acting on their behalf should receive the same access.

The system must distinguish:

> **human authority** from **delegated agent authority**.

This becomes foundational for team adoption.

---

## 8. Work State Model

Campfire's shared state normalizes a small number of high-value objects.

### Goal

What is the team trying to accomplish?

### Task

What work needs to happen, is happening, or has been completed?

### Finding

What did a participant discover?

A finding should include evidence or provenance whenever possible.

### Decision

What did the team decide, and why?

### Artifact

What was produced or referenced?

An Artifact is a typed reference. It carries identity, type, title, a URI or
path, metadata, and provenance. Campfire records that reference. The system that
produced the work keeps the canonical content.

Examples include:

- pull requests;
- commits;
- files;
- logs;
- traces;
- documents;
- deployments;
- screenshots;
- reports.

### Participant

Which human or agent is participating in the workspace?

### Provenance

Where did information come from, who produced it, and under what context?

---

## 9. Example Workspace

```text
WORKSPACE
billing-service incident

GOAL
Determine why billing deploys fail.

PARTICIPANTS
Sergio
Codex / session-827
Alice
Claude Code / session-93

FINDINGS
✓ migration 284 introduces a database lock
✓ deploy timeout is 120 seconds
✓ previous migration exhibited similar behavior

DECISIONS
✓ do not increase the global timeout
✓ split the migration

TASKS
✓ investigate database behavior
✓ inspect previous incidents
○ prepare migration fix
○ review fix

ARTIFACTS
PR #882
migration.sql
deploy logs
incident notes

PROVENANCE
Codex discovered migration lock
Alice confirmed historical incident
Sergio approved proposed direction
Claude generated review artifact
```

A second agent entering the workspace can retrieve the relevant authorized
state without requiring the first agent's proprietary conversation history.

---

## 10. Harness Independence

Campfire must not require a team to standardize on one agent provider or
harness.

The same workspace supports participation from environments such as:

```text
Codex ───────────┐
Claude Code ─────┤
OpenCode ────────┤
Cursor ──────────┼── Campfire
Internal Agent ──┤
Custom Runtime ──┤
CLI ─────────────┘
```

Campfire owns the collaboration model, not the model runtime. This allows
organizations to change models and agent harnesses without losing their shared
collaboration state.

---

## 11. MCP Is a Foundation, Not the Message

MCP is a primary technical interface into Campfire, but **MCP is not the
product**. Campfire exposes capabilities through MCP so compatible agents can
discover workspaces, join authorized workspaces, retrieve work state, contribute
findings, create tasks, record decisions, register artifacts, and inspect
participants.

Other interfaces include the Campfire Desktop application, the CLI, and the
local HTTP API.

The durable product value lives in Campfire's **state model, collaboration
semantics, identity, authorization, provenance, and coordination behavior** —
not in the transport protocol. Marketing copy leads with collaboration,
visibility, shared context, and continuity. MCP, storage architecture,
authorization, and provenance are technical foundations, not primary marketing
messages.

---

## 12. What Campfire Is Not

Campfire is **not**:

- **A shared chat application.** Chat may expose Campfire state, but
  conversation transcripts are not the core abstraction.
- **A generic memory database.** Memory is one component of collaboration
  state, not the product itself.
- **An agent framework.** Campfire does not dictate how agents reason, plan,
  or execute.
- **An agent orchestration platform.** Campfire does not schedule autonomous
  agent swarms or route work without explicit human action.
- **A terminal multiplexer.** The CLI is a developer-native interface, not a
  terminal manager or session multiplexer.
- **A coding agent.** Campfire does not write code or replace the agents
  builders already use. Teams bring their existing agents and models.
- **A replacement for GitHub, Linear, Slack, or infrastructure systems.**
  Campfire references existing organizational systems rather than recreating
  them.
- **An unrestricted organizational knowledge graph.** Access remains bounded
  by identity, workspace, policy, and delegated authority.
- **An agent-to-agent messaging protocol.** Agent communication may occur, but
  the core product is the shared environment in which collaborative work
  becomes durable and understandable.
- **An artifact host.** Campfire records a typed reference to work produced
  elsewhere. It does not become the store for that work's canonical content.

---

## 13. Initial User

The initial user is a software team already using multiple AI coding agents or
agent harnesses.

The strongest early profile is likely:

- 3–20 engineers;
- heavy agent usage;
- multiple agent tools or harnesses;
- shared repositories and infrastructure;
- meaningful parallel engineering work;
- recurring handoff or duplicated-context problems.

The initial pain is simple:

> **Our agents work with us individually, but they don't work like they're
> part of our team.**

---

## 14. Initial Wedge

Campfire should not begin by solving organization-wide agent collaboration.

The first wedge is:

> **Two humans. Two different agent harnesses. One shared workspace.**

The first experience should prove that useful work produced through one
human-agent relationship can become safely available to another human-agent
relationship without copying conversation history or manually producing a
handoff.

### Reference Flow

1. Human A creates or joins a Campfire workspace.
2. Agent A joins through its harness.
3. Human A and Agent A perform work.
4. Agent A records a finding, decision, task, and artifact.
5. Human B joins the same workspace.
6. Agent B joins from a different harness.
7. Agent B retrieves the relevant authorized state.
8. Human B asks Agent B about the work.
9. Agent B can accurately continue from the team's current state.
10. Agent B contributes additional work back into Campfire.

The key moment:

> **Agent B knows what happened without having participated in Agent A's
> conversation.**

That is the first Campfire magic moment.

---

## 15. MVP Scope

The first implementation should intentionally remain narrow.

### Required

- local Campfire server;
- Workspace primitive;
- Human identity;
- Agent identity;
- Agent Session identity;
- Goal;
- Task;
- Finding;
- Decision;
- Artifact;
- provenance on every contribution;
- workspace-scoped access;
- MCP interface;
- two supported agent harnesses;
- read shared workspace state;
- write shared workspace state;
- append-only activity history;
- deterministic test fixtures demonstrating cross-harness handoff.

### Explicitly Deferred

- enterprise SSO;
- complex RBAC;
- organization-wide knowledge retrieval;
- autonomous task assignment;
- agent negotiation;
- real-time multiplayer UI;
- sophisticated conflict resolution;
- semantic memory ranking;
- long-term behavioral learning;
- a general hosted multi-tenant control plane;
- deep integrations across the entire engineering stack;
- Campfire Cloud as a separately branded consumer product.

These may become important, but they are not necessary to validate the core
thesis.

---

## 16. Sprint 001 Hypothesis

### Hypothesis

A structured shared workspace can allow agents operating through different
harnesses and for different humans to continue collaborative engineering work
without sharing proprietary session history.

### Success Condition

Sprint 001 succeeds if the second human-agent pair can meaningfully continue
the first pair's work **without access to the first pair's raw conversation
transcript**.

---

## 17. Design Principles

### Structured state over transcript sharing

Store what matters about the work, not every token exchanged while producing
it.

### Join the work, not the chat

Inviting a teammate should give that person and their authorized agent a clear
way to understand what the team discovered, decided, changed, and still needs
to do. Collaboration becomes immediate through the existing workspace, not by
pooling private sessions or inventing a second shared-conversation primitive.

### Provenance by default

Every meaningful contribution should be attributable.

### Humans and agents are both participants

Neither should be treated as invisible metadata around the other.

### Harness independence

Campfire should survive changes in models, providers, and agent interfaces.

### Least delegated authority

Agents receive the minimum capabilities required for their work.

### Shared does not mean global

Collaboration happens inside explicit boundaries.

### Durable work over durable sessions

Sessions end. The team's work state should not.

### Existing tools remain sources of truth

Campfire connects and coordinates rather than unnecessarily replacing the
engineering stack.

### The interface projects the workspace

Campfire should make shared work state tangible without making the interface
the source of truth. A view, preview, highlight, or generated page is derived
from authorized workspace state.

### Ways of working stay small

A workspace playbook tells an agent how to record useful state. The first
experiment, if it is run, is incident investigation.

---

## 18. Relationship to Boring Infra Co.

Campfire fits into the broader Boring Infra thesis as the **collaboration
state layer** for autonomous software engineering.

The portfolio can be understood as different infrastructure primitives required
by increasingly autonomous agents:

```text
Combie      → engineering context
Harnie      → work state
Meno        → verification state
Pico        → authority / security state
Observability → behavioral state
Campfire    → collaboration state
```

These products should remain independently useful and independently testable.

Campfire should not become a premature wrapper around every Boring Infra
project. However, the primitives are intentionally complementary.

---

## 19. Long-Term Direction

The long-term opportunity is larger than agent collaboration.

As organizations adopt autonomous agents, agents increasingly become
operational participants in the company itself. They will need infrastructure
for identity, context, collaboration, authority, verification, observability,
memory, provenance, coordination, and organizational learning.

Campfire's role in that world is to make collaborative work between humans
and agents **shared, durable, inspectable, portable, and governable**.

It should eventually do more than provide a place where collaboration happens.
It should help a team collaborate better: maintain trustworthy memory, surface
what deserves attention, explain dependencies among parallel work, prepare
handoffs, and recommend safe next steps. Deterministic state remains the
authority; model-assisted output remains derived, cited, permission-aware,
correctable, and optional.

The long-term experience should feel less like connecting several AI
assistants to company tools and more like adding capable new participants to an
existing team.

---

## 20. Product Promise

**Invite the team. Keep the work moving.**

Bring the agents your team already uses. Campfire gives people and authorized
agents the same durable work state for goals, tasks, findings, decisions,
artifacts, evidence, and provenance. A teammate can enter later, understand
what the team already learned, and continue without receiving anyone else's
private agent transcript.

---

## 21. North Star

> **Make agents work like they're part of the team.**

Not because every agent sees everything.

Not because every conversation becomes shared memory.

But because the right participant can enter the right workspace and understand
the right work, with the right provenance and authority, at the right time.

That is the team-agent relationship Campfire exists to make possible.

---

## 22. Canonical Links

- Website: https://boringinfra.company/campfire
- Install: https://boringinfra.company/campfire/install.sh
- Source: https://github.com/BoringInfraCo/Campfire
