# Campfire — Product Definition v0.2

**Status:** Revised through published `v1.30.0`; collaborative-workspace
positioning and FAC-001 direction recorded November 11, 2026
**Company:** Boring Infra Co.  
**Version:** 0.2  
**Date:** October 3, 2026; latest revision November 11, 2026

---

## 1. Thesis

**Campfire is the shared workspace where people and their agents work together.**

Software teams are increasingly becoming mixed teams of humans and autonomous agents. A single engineer may work with Codex, Claude Code, OpenCode, Cursor, internal agents, or other harnesses, while their teammates use a different combination of agents.

Today, those human-agent relationships are largely isolated. An agent can accumulate substantial context while working with one person, but another teammate's agent does not naturally inherit the resulting findings, decisions, tasks, artifacts, or operational knowledge.

The organization may share a repository, issue tracker, documentation system, chat, and infrastructure, but the **working state created while humans and agents do the work remains fragmented across users, sessions, and harnesses.**

Campfire creates a secure, harness-independent collaboration boundary where humans and agents can participate in the same work.

> **Your agent should know what your team knows — within the boundaries of what it is authorized to know.**

---

## 2. The Shift

The first generation of agent tooling optimized for:

> **one person → one agent**

The emerging organizational model is:

> **teams of people → teams of agents → shared work**

This creates a new infrastructure problem.

Agents need more than access to the same source systems. They need a shared understanding of the work occurring across those systems:

- what the team is trying to accomplish;
- what has already been investigated;
- what was discovered;
- what decisions were made and why;
- what remains unresolved;
- which artifacts were created;
- who or what produced a piece of information;
- what has been verified;
- what capabilities an agent may exercise;
- and which information is appropriate for a given human, agent, team, or task.

Campfire exists to provide that collaboration layer.

---

## 3. Product Definition

Campfire is a **secure, harness-independent workspace for human-agent teams**.

It provides a shared collaboration boundary for:

- goals;
- tasks;
- context;
- findings;
- decisions;
- artifacts;
- provenance;
- workspace memory *(current — structured state, currentness, history, recall,
  and provenance inside an authorized workspace)*;
- capabilities *(future — Era II coordination, not in v1.0)*;
- checkpoints *(future — Era II, not in v1.0)*;
- interventions *(future — Era II, not in v1.0)*;
- team and organizational memory *(future — authorization-aware reuse across
  workspaces; no implicit organization-wide memory pool)*;
- and optional derived intelligence *(future — cited assistance over authorized
  records, never a replacement for canonical state)*.

Humans and agents can enter a Campfire workspace from different tools and harnesses while operating against the same authorized work state.

Campfire does **not** attempt to make every agent share one conversation or one global memory. Instead, it gives agents access to structured, scoped, provenance-backed organizational work state.

### 3.1 Product evolution

Campfire should evolve through three product stages without treating the later
stages as claims about current behavior:

```text
01 — Foundation
Your agents and their work, in one place.

02 — Collaborative Workspace
Your whole team and their agents, working together.

03 — Intelligent Workspace
Campfire helps the team understand what matters and what happens next.
```

The Foundation earns developer trust through local operation, open-source
inspectability, harness independence, structured work state, authorization,
provenance, and continuity. The Collaborative Workspace adds shared projects,
people, permissions, cross-device updates, conversations attached to work, and
a legible home for what changed and what needs attention. The Intelligent
Workspace may then provide opt-in, permission-aware assistance: catch-up,
overlooked findings, blockers, handoff preparation, relationship discovery,
and proposed next steps.

The signature Collaborative Workspace experience should be easy to explain:
invite a teammate, let them enter the existing work, and let their agent orient
from the authorized goals, tasks, findings, decisions, artifacts, and evidence
already recorded there. The teammate should not need a manually prepared
handoff, and their agent should not receive the originating private transcript.
This is **joining the work**, not joining one shared conversation.

That experience composes the existing Workspace, Participant, AgentSession,
Contribution, currentness, authorization, and provenance contracts. It does
not introduce a SharedSession, Handoff, Room, or transcript collection as a
second collaboration model beside the workspace.

The third stage is not merely transcript summarization. Its value comes from
understanding relationships among authorized Goals, Tasks, Findings, Decisions,
Artifacts, Contributions, participants, and outcomes. Every derived factual
conclusion and proposed next step must show its supporting source record IDs,
freshness, and completeness. Unsupported factual conclusions must be omitted;
unanswered questions may be listed separately and explicitly labeled as
questions. Missing information must remain missing rather than being filled
with plausible prose.

Local and hosted products should share this capability model. Local Campfire
may use a user-selected local model or API key. Hosted Campfire may offer
managed inference and team-wide convenience. The durable paid distinction is
managed collaboration, administration, shared history, reliability, and
managed intelligence—not an intentionally weakened open-source memory model.

---

## 4. Core Problem

Consider a five-person engineering team.

```text
Sergio  ───── Codex
Alice   ───── Claude Code
Marcus  ───── OpenCode
Priya   ───── Cursor
James   ───── Internal Agent
```

They share the same company and may work on the same services, incidents, features, and infrastructure.

But each human-agent relationship can become its own information island.

For example, Sergio and Codex investigate a production failure and discover:

- migration 284 is holding a database lock;
- increasing the global timeout was previously attempted and caused another failure;
- the safer fix is to split the migration;
- PR #882 contains the proposed change.

Two hours later, Alice asks Claude Code about the same incident.

Claude should not have to rediscover everything from scratch, nor should Sergio need to manually produce a perfect handoff document.

With Campfire, both interactions participate in the same authorized workspace.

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
│ Capabilities (future)│
└─────────────────────┘
      │
      │ authorized work state
      ▼
Alice + Claude Code
```

Campfire turns isolated agent sessions into participation in shared organizational work.

---

## 5. The Product Primitive: Workspace

The primary Campfire primitive is a **Workspace**.

A workspace represents a bounded unit of collaborative work involving humans, agents, or both.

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
├── Capabilities (future — Era II)
├── Checkpoints (future — Era II)
├── Provenance
└── Activity
```

The workspace is not a chat room.

Conversation may be one interface into it, but Campfire stores the **meaningful state of the work**, rather than treating the transcript as the product.

---

## 6. Participants and Identity

Campfire treats humans and agents as distinct participants.

The initial identity hierarchy is:

```text
Organization
    ↓
Team
    ↓
Human
    ↓
Agent
    ↓
Agent Session
```

An agent must be attributable to its operating context.

Campfire should be able to answer:

- Which organization does this participant belong to?
- Which team owns this workspace?
- Which human initiated or owns this agent interaction?
- Which harness is the agent using?
- Which agent/session produced this contribution?
- What capabilities was the agent granted at the time?
- Which workspace was it operating within?

Example:

```text
Sergio
├── Codex / session-827
├── OpenCode / session-144
└── deploy-agent / run-992

Alice
├── Claude Code / session-93
└── Cursor / session-771
```

Identity and provenance must survive across agent and harness boundaries.

---

## 7. Shared State, Not Shared Everything

Campfire should **not** create a giant organization-wide memory bucket.

Shared state must be intentionally bounded.

Access may depend on:

- organization;
- team;
- workspace;
- participant;
- role;
- resource;
- capability;
- sensitivity;
- provenance;
- and policy.

A human being able to access something does not automatically imply that every agent acting on their behalf should receive the same access.

The system must distinguish:

> **human authority** from **delegated agent authority**.

This becomes foundational for enterprise adoption.

---

## 8. Work State Model

Campfire's shared state should initially normalize a small number of high-value objects.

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

An Artifact is a typed reference. It carries identity, type, title, a URI or path, metadata, and provenance. Campfire records that reference. The system that produced the work keeps the canonical content. The roadmap states the same integration rule: external systems continue to own their native artifacts.

Presentation is not Artifact content. Renderer selection, preview, safe fetching, and interaction belong to a Viewer projection. A media type, render hint, or renderer registry is added only when a real viewing need requires it. Markdown, log, image, trace, diff, and pull-request rendering can remain Viewer concerns.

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

### Capability
What is a participant permitted to access or execute?
*(Future — Era II coordination. v1.0 has roles + invite membership only.)*

### ActionProposal — shipped bounded v1.26.1 behavior
What exact external verification retry is proposed, which human approved it,
and what was submitted or observed? The [ACT-001 sprint](Campfire-v1.26-ACT-001-Propose-and-Follow-Up.md)
shipped this workspace-owned record and attributed receipts for one action class
in v1.26.1. An external client performs the action with its own provider
credential; a configured signed completion may contribute cited evidence.
Approval is specific to the intent, evidence, and executor. It is not a general
capability grant, an accepted team Decision, or proof of external success.
ACT-001 remains **CONDITIONAL GO — engineering candidate**: live Codex/OpenCode
paths and real-provider interoperability are not observed. The shipped bounded
behavior does not establish controlled-action demand or expand Campfire into a
runtime.

### Checkpoint
What is the current recoverable state of the work?
*(Future — Era II, not in v1.0.)*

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

CAPABILITIES
GitHub       read/write
Sentry       read
Cloudflare   read
ProductionDB denied

PROVENANCE
Codex discovered migration lock
Alice confirmed historical incident
Sergio approved proposed direction
Claude generated review artifact
```

A second agent entering the workspace can retrieve the relevant authorized state without requiring the first agent's proprietary conversation history.

---

## 10. Harness Independence

Campfire must not require a team to standardize on one agent provider or harness.

The same workspace should eventually support participation from environments such as:

```text
Codex ───────────┐
Claude Code ─────┤
OpenCode ────────┤
Cursor ──────────┼── Campfire
Internal Agent ──┤
Custom Runtime ──┤
Human UI ────────┤
CLI ─────────────┘
```

Campfire owns the collaboration model, not the model runtime.

This allows organizations to change models and agent harnesses without losing their shared collaboration state.

---

## 11. MCP Strategy

MCP should be a primary interface into Campfire, but **MCP is not the product**.

Campfire should expose capabilities through MCP so compatible agents can:

- discover workspaces;
- join an authorized workspace;
- retrieve relevant work state;
- contribute findings;
- create or update tasks;
- record decisions;
- register artifacts;
- inspect participants;
- request capabilities;
- and retrieve provenance.

Conceptually:

```text
Agent Harness
     │
     MCP
     │
     ▼
Campfire Protocol/API
     │
     ▼
Workspace + Policy + State
```

Other interfaces may include an SDK, API, CLI, and human-facing application.

The durable product value lives in Campfire's **state model, collaboration semantics, identity, authorization, provenance, and coordination behavior** — not in the transport protocol.

---

## 12. What Campfire Is Not

Campfire is **not**:

### A shared chat application
Chat may expose Campfire state, but conversation transcripts are not the core abstraction.

### A generic memory database
Memory is one component of collaboration state, not the product itself.

### An agent framework
Campfire does not dictate how agents reason, plan, or execute. The November 5, 2026 exception below is a user-initiated local process supervisor. It is not a framework for how agents think or a scheduler for when they run.

Campfire may recommend which user-owned agent or harness is a good fit for a
task when it can explain the recommendation from authorized, measured facts.
The selected harness still owns model interaction, tool composition, and
private execution context. A recommendation is not delegation, authorization,
or proof of availability, and the person explicitly starts any session.
Recommendations and selection/rejection receipts stay local-only by default.
Any later shared projection uses redacted stable reason codes and never places
raw repository/local paths, credential IDs, argv/env, prompts, terminal bytes,
or transcripts in shared records.

### A model provider
Teams bring their existing agents and models.

### A replacement for GitHub, Linear, Slack, or infrastructure systems
Campfire should understand and reference existing organizational systems rather than recreate them.

### An unrestricted organizational knowledge graph
Access must remain bounded by identity, workspace, policy, and delegated authority.

### An agent-to-agent messaging protocol
Agent communication may occur, but the core product is the shared environment in which collaborative work becomes durable and understandable.

### An artifact host
Campfire records a typed reference to work that was produced elsewhere. It does not become the store for that work's canonical content, and it does not store a presentation inside the Artifact.

### A second collection beside the workspace
Workspace is the collaboration boundary. A Channel, or any other collection of artifacts, would duplicate that primitive.

### A skills platform or workflow engine
Guidance for how to record useful state may be tested later as one workspace playbook. That playbook does not execute workflow and does not add domain machinery. The only candidate named for that experiment is incident investigation.

### A universal Code Mode runtime
Harnesses may offer a sandboxed code-composition mode that can call several
typed tools, filter results, and return only the useful output to the model.
Campfire should make its interfaces easy for those runtimes to compose, but it
does not need to duplicate their interpreter, model loop, or tool runner. Code
composition is not operating-system containment: the underlying tools retain
their own permissions and side effects.

### Founder-directed v1.29 exception — local session host

On November 5, 2026 the founder directed one narrow exception. It does not rewrite the thesis, and it does not remove any item in the list above.

> Campfire Desktop may supervise a user-initiated local agent process, attach that process's Campfire `AgentSession` to one task, and publish a freshness-bounded operational report. Campfire still does not store the transcript, replay the model, schedule autonomous work, provide inference, share terminal bytes, or treat sessions as a second collaboration collection beside the workspace.

The workspace remains canonical. A status report is an expiring operational observation, not a Task, Finding, Decision, Contribution, approval, authorization grant, or proof of successful work. Heartbeats do not create Contributions. Terminal bytes, argv, environment, PID, local path, prompt, and transcript never enter shared reads.

**Amendment A3 (2026-11-18, draft).** The current controller of a shared session may submit attributed, bounded instructions that the owner's agent picks up through Campfire reads; the owner approves them unless control is delegated and can take control back. This is not remote control, terminal sharing or an input channel into the process. See SES-001 section 21.

**Amendment A2 (2026-11-18, draft).** An owner may explicitly share one session so workspace participants can watch its live status and recorded work in Desktop. Terminal bytes, prompts, transcripts and any input or control still never enter shared reads, and this adds no SharedSession object beside the workspace. See `docs/Campfire-v1.29-SES-001-Team-Agent-Sessions.md` section 20.

This is a bounded, user-initiated local session host. The person starts a process they already own, on their own machine, against one task. Campfire may attach that process's `AgentSession` and publish whether the report is still fresh. Campfire does not decide how the agent reasons, plan work on its behalf, run it while the person is absent, or become a generic agent framework, orchestration engine, swarm, proprietary harness, or model provider. Managed or hosted execution stays outside this exception. The contract is `docs/Campfire-v1.29-SES-001-Team-Agent-Sessions.md`. CLI candidate v1.29.0 ships the flag-gated Codex external path. The Mac app, Claude Code, OpenCode, a real harness trace, and the two-Mac proof are not part of that tag.

---

## 13. Initial User

The initial user is a software team already using multiple AI coding agents or agent harnesses.

The strongest early profile is likely:

- 3–20 engineers;
- heavy agent usage;
- multiple agent tools or harnesses;
- shared repositories and infrastructure;
- meaningful parallel engineering work;
- recurring handoff or duplicated-context problems.

The initial pain is simple:

> **Our agents work with us individually, but they don't work like they're part of our team.**

---

## 14. Initial Wedge

Campfire should not begin by solving organization-wide agent collaboration.

The first wedge is:

> **Two humans. Two different agent harnesses. One shared workspace.**

The first experience should prove that useful work produced through one human-agent relationship can become safely available to another human-agent relationship without copying conversation history or manually producing a handoff.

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

The key moment is:

> **Agent B knows what happened without having participated in Agent A's conversation.**

That is the first Campfire magic moment.

---

## 15. MVP Scope

The first implementation should intentionally remain narrow.

### Required

- local or development Campfire server;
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
- billing;
- a general hosted multi-tenant control plane;
- deep integrations across the entire engineering stack.

These may become important, but they are not necessary to validate the core thesis.

**SHR-001 exception (October 2026).** One narrow hosted slice is now in scope:
a local human owner may publish one existing local workspace to a private,
single-workspace hosted namespace, verify it, invite one teammate, and continue
after the source computer is offline. The slice is opt-in and founder-directed.
It is not a general account console, organization directory, SSO, billing,
self-service public signup, arbitrary SQLite upload, or hosted Viewer. The
general control plane and billing remain deferred. See
`docs/Campfire-v1.26.2-SHR-001-Publish-and-Share.md` and the trust-model
amendment in `docs/ARCHITECTURE.md`.

---

## 16. Sprint 001 Hypothesis

### Hypothesis

A structured shared workspace can allow agents operating through different harnesses and for different humans to continue collaborative engineering work without sharing proprietary session history.

### Sprint 001 Proof

```text
Human A
   ↓
Agent A / Harness A
   ↓
Campfire Workspace
   ↓
Agent B / Harness B
   ↓
Human B
```

Agent A must contribute at minimum:

- one finding;
- one decision;
- one task;
- one artifact.

Agent B must subsequently:

- discover the workspace;
- retrieve those objects;
- identify their provenance;
- correctly summarize the current work state;
- continue one outstanding task;
- contribute new state without corrupting the original history.

### Success Condition

Sprint 001 succeeds if the second human-agent pair can meaningfully continue the first pair's work **without access to the first pair's raw conversation transcript**.

---

## 17. Design Principles

### Structured state over transcript sharing
Store what matters about the work, not every token exchanged while producing it.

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
Sessions end. The team's work state should not. A v1.29 local supervisor may report that a user-initiated process is alive. That report expires. It is not the work.

### Existing tools remain sources of truth
Campfire connects and coordinates rather than unnecessarily replacing the engineering stack.

### The interface projects the workspace
Campfire should make shared work state tangible without making the interface the source of truth. A view, preview, highlight, or generated page is derived from authorized workspace state.

### Salience is separate from currentness
A highlight means "keep this visible." Currentness is decided by correction and supersession. A superseded finding or a rejected decision stays historical while it remains highlighted. The first highlights, when they exist, are shared workspace records with provenance. They follow v1.11 currentness semantics.

### Setup may recede; authorization stays visible
Campfire can detect and configure an MCP-capable agent inside that agent's normal workflow. The promise is: if an agent supports MCP, it can work from the caller's authorized Campfire context. Enrollment, membership, and the session boundary stay explicit. The ceremony may be brief.

### Ways of working stay small
A workspace playbook tells an agent how to record useful state. The first experiment, if it is run, is incident investigation. It is measured by whether it produces better findings, evidence, decisions, and handoffs. Further playbooks wait on that evidence.

---

## 18. Relationship to Boring Infra Co.

Campfire fits into the broader Boring Infra thesis as the **collaboration state layer** for autonomous software engineering.

The portfolio can be understood as different infrastructure primitives required by increasingly autonomous agents:

```text
Combie      → engineering context
Harnie      → work state
Meno        → verification state
Pico        → authority / security state
Observability → behavioral state
Campfire    → collaboration state
```

These products should remain independently useful and independently testable.

Campfire should not become a premature wrapper around every Boring Infra project.

However, the primitives are intentionally complementary.

Over time, they may form parts of a broader agent infrastructure layer capable of answering:

```text
What exists?                  → Combie
What is happening?            → Harnie
What is true?                 → Meno
What can this agent reach?    → Pico
How is the agent behaving?    → Observability
How are we working together?  → Campfire
```

Campfire provides the collaborative environment in which many of those signals can eventually become useful to an entire team.

---

## 19. Long-Term Direction

The long-term opportunity is larger than agent collaboration.

As organizations adopt autonomous agents, agents increasingly become operational participants in the company itself.

They will need infrastructure for:

- identity;
- context;
- collaboration;
- authority;
- verification;
- observability;
- memory;
- provenance;
- coordination;
- and organizational learning.

Campfire's role in that world is to make collaborative work between humans and agents **shared, durable, inspectable, portable, and governable**.

It should eventually do more than provide a place where collaboration happens.
It should help a team collaborate better: maintain trustworthy memory, surface
what deserves attention, explain dependencies among parallel work, prepare
handoffs, and recommend safe next steps. Deterministic state remains the
authority; model-assisted output remains derived, cited, permission-aware,
correctable, and optional.

The long-term experience should feel less like connecting several AI assistants to company tools and more like adding capable new participants to an existing team.

---

## 20. Product Promise

**Invite the team. Keep the work moving.**

Bring the agents your team already uses. Campfire gives people and authorized
agents the same durable work state for goals, tasks, findings, decisions,
artifacts, evidence, and provenance. A teammate can enter later, understand
what the team already learned, and continue without receiving anyone else's
private agent transcript. (Capabilities, checkpoints, and team memory are Era
II futures, not v1.0.)

---

## 21. North Star

> **Make agents work like they're part of the team.**

Not because every agent sees everything.

Not because every conversation becomes shared memory.

But because the right participant can enter the right workspace and understand the right work, with the right provenance and authority, at the right time.

That is the team-agent relationship Campfire exists to make possible.
