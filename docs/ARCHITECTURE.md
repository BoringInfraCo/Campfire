# Campfire — Architecture

**Status:** Revised through published `v1.32.0` (v1.32.0 published 2026-11-14 (tag v1.32.0, GitHub Release Latest, four archives, Homebrew/Nix pins and tap updated); the terminal user interface (TUI) shipped in that release is not a current or required product interface; NOT_OBSERVED items unchanged; the Homebrew formula test uses `campfire --version`; v1.31.0 published 2026-11-14; FAC-001 closed by founder direction); memory-maintenance,
machine-composable MCP, harness Code Mode, and explainable routing boundaries
recorded November 7, 2026; MEM-001, CMP-001, ActionProposal, PI-000 HOLD, and
FAC-001 boundaries corrected November 11, 2026
**Version:** 0.2
**Date:** October 3, 2026; projection boundary revised October 9, 2026; CAP-001
boundary October 20, 2026; ACT-001 pilot planned October 21, 2026; local
dictation boundary proposed October 31, 2026; SES-001 local session host
recorded November 5, 2026; latest revision November 11, 2026
**Company:** Boring Infra Co.  
**Depends on:** Product Definition v0.2, Vision v0.2

---

## 1. Purpose

This document defines the architectural direction for Campfire.

Campfire is a **secure, harness-independent shared workspace where people and their agents work together**.

The architecture exists to support one fundamental property:

> Work that belongs to the team must be able to survive the individual human-agent session that produced it.

Campfire therefore does not primarily synchronize conversations. It stores and serves durable, structured collaboration state across humans, agents, harnesses, and organizational systems.

The initial architecture should remain intentionally small enough to prove the Sprint 001 interaction while establishing boundaries that can grow toward team identity, authorization, organizational memory, and richer agent collaboration.

---

## 2. Architectural Thesis

The dominant agent interaction today is:

```text
Human
  |
Agent
  |
Session
```

Campfire introduces an organizational layer:

```text
                    Organization
                         |
                        Team
                         |
                     Workspace
                         |
              +----------+----------+
              |                     |
            Humans                 Agents
              |                     |
              +----------+----------+
                         |
                 Collaboration State
```

The workspace, rather than the agent session, becomes the durable boundary around shared work.

A human-agent conversation may disappear, remain private, or occur in a completely different harness.

The useful work state can remain available to authorized participants.

---

## 3. Architectural Principles

### 3.1 Shared work state, not shared transcripts

Campfire stores durable collaboration objects rather than treating complete chat histories as the canonical shared representation.

### 3.2 Humans and agents are distinct actors

A contribution must preserve whether it originated from a human or an agent and, for an agent, which human or organizational principal it operated on behalf of.

### 3.3 Workspaces are explicit collaboration boundaries

Shared state belongs to a workspace. There is no implicit organization-wide context pool.

### 3.4 Authorization precedes retrieval

The system determines whether an actor may access state before that state is returned to a harness.

### 3.5 Provenance is first-class

Meaningful state must retain enough provenance to answer who or what contributed it and when.

### 3.6 Harnesses are clients

Codex, Claude Code, OpenCode, Cursor, internal agents, a CLI, and future interfaces interact with Campfire. None defines Campfire's storage model.

### 3.7 Protocols are replaceable

MCP is an important interface, not the domain architecture.

### 3.8 Start local and explicit

Sprint 001 should prefer inspectable local state and deterministic behavior over premature distributed-system complexity.

### 3.9 Append before overwrite

Where practical, important collaboration changes should produce immutable contribution/history records even when a materialized current state is updated.

### 3.10 Evidence before intelligence

The first system should prove reliable state sharing and continuation before adding autonomous summarization, ranking, inference, or organizational learning.

### 3.11 Deterministic authority beneath derived intelligence

Authorization, identity, lifecycle, currentness, provenance, contribution
order, and canonical records remain deterministic. A model may retrieve,
summarize, rank, relate, or propose. It does not silently turn its output into
workspace truth. Every derived result must retain its authorized audience,
sources, completeness, freshness, and derivation policy.

---

## 4. System Context

```text
 +-------------------+             +-------------------+
 | Human A           |             | Human B           |
 |                   |             |                   |
 | Codex             |             | Claude/OpenCode   |
 +---------+---------+             +---------+---------+
           |                                 |
           | MCP / client adapter            | MCP / client adapter
           |                                 |
           +---------------+-----------------+
                           |
                    +------v------+
                    |  CAMPFIRE   |
                    |             |
                    | Workspace   |
                    | Service     |
                    +------+------+
                           |
              +------------+------------+
              |                         |
       +------v------+           +------v------+
       | State Store |           | History /   |
       | SQLite      |           | Provenance  |
       +-------------+           +-------------+
```

For Sprint 001, Campfire can operate as a single local service backed by SQLite.

Sprint 018 keeps that single local service. When a Codex or OpenCode session's `CAMPFIRE_URL` is loopback and nothing is listening, that session starts the same API and Viewer `campfire start` starts. The listener process owns SQLite and keeps it after the MCP process exits. `campfire mcp` calls `POST /v1/call` and does not open the file. A second session reuses the listener. A reboot clears it. This is not an operating-system service, and a non-loopback URL is not started from the session.

Sprint 020's implemented v1.9 candidate adds enrollment into an already
provisioned team-hosted SQLite/HTTP or Workers/D1 instance. A separate remote
profile holds the recipient's endpoint, human, selected workspace and owned
agent references; credentials stay in private local storage. Normal CLI reads
use the authorized remote service. Remote `up` runs only the loopback read-only
Viewer proxy and prepares the recipient's connections. It does not create a
local collaboration database or another shared API. Existing v1 local profiles
and listener behavior remain compatible. This is an engineering candidate;
independent two-human/two-machine acceptance remains pending.

### SHR-001 local-workspace publication (v1.26.2 candidate)

SHR-001 adds the missing bridge between ordinary local first run and Sprint 020
enrollment. It is a founder-directed, private-alpha vertical slice, not a
general hosted control plane. The trust model is frozen as follows:

- The active local human owner is the only actor who may initiate publication.
  The local owner credential is checked locally; an agent session cannot grant
  hosted ownership.
- `campfire publish` enrolls a fresh hosted owner identity and a private
  organization/team, then imports one allow-listed workspace graph over HTTPS.
  The enrollment route is closed unless `CAMPFIRE_PUBLICATION_ALPHA=1`; it is
  rate-limited per source and never accepts a workspace or arbitrary rows.
- The import route requires the newly minted owner token, is bound to the
  enrolled human and one workspace id, and writes one complete graph in one D1
  batch. Same request plus same digest is inert; changed content conflicts. A
  failed batch exposes no partial workspace. The bounded single-batch size is
  refused above the documented limit rather than chunked or truncated.
- Snapshot export is an explicit table/column allowlist. It excludes credentials,
  invitation authority, install/telemetry state, domain events, webhook state,
  action proposals, GitHub ingress state, raw transcripts, and unrecognized
  tables. Unsupported workspace state fails closed with a recovery reason.
- Fresh endpoint-bound owner and agent credentials are generated locally and
  stored only as hashes on the hosted side. Local bearer tokens and token hashes
  are never transferred. Invitation files keep their existing narrow capability
  and `0600` handling.
- During finalization supported local writes are frozen by a private lock.
  Import commits before cutover; the client verifies counts, ids, currentness,
  evidence, citations, contribution order, and the source tip as the owner and
  the owner agents. The remote profile is written before credentials so a crash
  is repairable from the saved receipt. The local database is never deleted and
  remains the recoverable backup.
- The hosted Worker remains one actor-token API over one D1 database. Tenant
  isolation is enforced by workspace participation and by globally unique
  imported ids; client-supplied ids are never authority. A second owner cannot
  read, overwrite, or invite into the published workspace.
- This slice does not add SSO, verified email identity, organization search,
  billing, a hosted browser Viewer, transcript sync, arbitrary file upload,
  chunked large-workspace import, or account administration. Public self-service
  remains blocked on an explicit abuse and cost review.

The implementation is an engineering candidate. No production deployment,
two-Mac acceptance pass, or v1.26.2 release is claimed by the presence of this
section.

### Local-only workspaces beside a published backup

When the database a local profile selects is the cut-over backup named by that
profile's publication marker, a local-only workspace is created in a second
SQLite file beside it (`<name>-local-workspaces.db`, mode `0600`). It is built
under a temporary name and linked into place, and holds only the owner's
organization, team and human record until work is added. No token, agent or
record is copied from the backup.

- **Who sees both.** The owning human's CLI commands, Viewer and intent bridge,
  on a database selected by the profile. MCP, `campfire serve`, the HTTP API,
  agent credentials, `--db` / `CAMPFIRE_DB` and the profile itself keep the
  database they had.
- **The backup.** Those surfaces load it as an in-memory snapshot, so reading it
  cannot migrate, checkpoint or rewrite it, and they enroll no agent into it.
  `campfire mcp` and `campfire serve` still open it as before.
- **Not supported.** Publication and invitation of a workspace in the second
  database are refused. The full-screen terminal shell reads through the HTTP
  API and does not list it.

### Scoped teammate enrollment

New-person enrollment is a capability distinct from actor authentication and
existing ActorRef-targeted WorkspaceInvites. An authenticated human workspace
owner issues a random, expiring, revocable invitation for one active workspace
and its team. The protected invitation file carries endpoint metadata and that
enrollment secret, never an owner token, agent token, work snapshot or database.
Names are display names, not verified identity claims.

`POST /v1/enrollment/redeem` accepts only this capability. Ordinary `/v1/call`,
MCP and Viewer remain actor-authenticated; enrollment secrets authorize none of
those operations. Core fixes the new human's `member` role, their owning
relationship to each selected Codex/OpenCode Agent, and explicit `agent`
memberships. Reading never registers an AgentSession, and contribution still
requires explicit session registration.

The recipient CLI generates fresh actor credentials and durably saves private
pending state before networking. Redemption sends the prepared hashes and
bounded normalized enrollment inputs; raw actor tokens stay local. Core binds
the claim to a stable request ID and digest, prebuilds complete rows, and calls
one guarded persistence operation. Invitation consumption, Human/Agent rows,
token hashes, memberships, administrative Contributions and a nonsecret receipt
commit together. Every write is conditioned on that execution winning the
claim; SQLite transactions and D1 batches implement the same rule. The issuer's
owner authority, active workspace, permitted harnesses, expiry and revocation
are checked at the atomic claim boundary.

Exact retry returns the same nonsecret result without duplicating identities or
history. Different claims cannot obtain it; revoked actor credentials cannot be
resurrected through recovery. Local filesystem finalization is a separate stage,
recoverable using the prepared credentials. Because the server commit and the
recipient filesystem cannot share a transaction, the recipient CLI reports the
local stage it actually reached (`enrolled`, `credentials_saved`,
`connection_prepared`, `reload_required`) rather than a single success flag. A narrow managed slot per enrolled
human/harness/workspace supports adding the other supported harness safely; it
is not a global uniqueness rule on existing Agents.

Enrollment history uses the existing Contribution log and never invents an agent
session. It contains no invitation secret, actor credential, token hash or raw
pending request. Administrative enrollment does not extend Sprint 019's closed
webhook event vocabulary. Outside the SHR-001 private-alpha publication boundary
described above, no new hosting, identity provider, daemon, public browser
journal, orchestration or general account recovery service is introduced.

The architecture still does not require a cloud control plane to prove the
product thesis. SHR-001 is the narrow exception required by an observed
first-run-to-sharing failure; local first run and local-only operation remain
supported.

Future deployments may introduce broader remote/team-hosted services, but those
concerns should not distort the first domain model. The SHR-001 slice is the only
current hosted-tenancy claim.

---

## 5. Core Domain Model

The minimum conceptual hierarchy is:

```text
Organization
└── Team
    ├── Human
    │   └── Agent
    └── Workspace
        ├── Participants
        ├── Goals
        ├── Tasks
        ├── Findings
        ├── Decisions
        ├── Artifacts
        └── Contributions
```

Sprint 001 does not need every future enterprise feature attached to these entities.

It does need their semantics to remain distinct.

---

## 6. Identity Model

### Organization

Top-level ownership and policy boundary.

```text
Organization
- id
- name
- created_at
```

For Sprint 001, a single local organization may be sufficient.

### Team

A group of humans and agents collaborating within an organization.

```text
Team
- id
- organization_id
- name
- created_at
```

### Human

A person participating in Campfire.

```text
Human
- id
- team_id
- display_name
- external_identity? 
- created_at
```

### Agent

An agent identity participating on behalf of a human or organizational principal.

```text
Agent
- id
- team_id
- human_id?
- name
- harness
- model?
- instance_metadata?
- created_at
```

An agent identity is **not** the same thing as a model.

Examples:

```text
agent: codex-sergio
harness: codex
human: sergio

agent: claude-alice
harness: claude-code
human: alice
```

The architecture should eventually support organization-owned autonomous agents with no direct human owner, but Sprint 001 should optimize for human-associated agents.

### Actor

Internally, contribution and authorization systems benefit from a common actor abstraction:

```text
Actor =
  Human
  | Agent
```

An actor reference should never erase the underlying actor type.

---

## 7. Workspace

The **Workspace** is Campfire's primary collaboration boundary.

```text
Workspace
- id
- team_id
- name
- description?
- status
- created_by_actor_id
- created_at
- updated_at
```

A workspace represents a bounded piece of collaborative work.

Examples:

```text
billing-deploy-failure
auth-migration
release-2026-09
investigate-worker-timeouts
```

A workspace owns or references its collaboration state.

It should be possible to answer:

```text
What is this workspace trying to accomplish?
Who is participating?
What has been learned?
What has been decided?
What remains open?
What artifacts matter?
Who contributed each thing?
```

### Workspace membership

```text
WorkspaceParticipant
- workspace_id
- actor_id
- role
- joined_at
```

Membership and authorization are conceptually separate.

Membership means an actor participates in the workspace.

Authorization determines what that actor may see or do.

---

## 8. Collaboration Objects

Sprint 001 should use a deliberately small set of structured objects.

### Goal

Represents the intended outcome of the workspace.

```text
Goal
- id
- workspace_id
- title
- description?
- status
- created_by
- created_at
- updated_at
```

### Task

Represents actionable work.

```text
Task
- id
- workspace_id
- title
- description?
- status
- assignee_actor_id?
- created_by
- created_at
- updated_at
```

Initial status set:

```text
open
in_progress
completed
blocked
```

### Finding

Represents something learned during the work.

```text
Finding
- id
- workspace_id
- summary
- detail?
- confidence?
- source_artifact_id?
- currentness          current | superseded | withdrawn
- predecessor_id?
- successor_id?
- correction_reason?
- created_by
- created_at
```

A finding is not automatically truth.

It is a provenance-backed contribution to shared work state.

COR-001 gives a finding a currentness state. Existing rows are `current`. Superseding creates a new finding in the same workspace, keeps the old summary and detail, and records the reason, actor, and successor. Withdrawal records a reason and no replacement. Evidence is a same-workspace link to an artifact, `supports` or `contradicts`, with an optional short note. The artifact stays a typed reference.

### Decision

Represents a choice made during the work.

```text
Decision
- id
- workspace_id
- summary
- rationale?
- status
- predecessor_id?
- successor_id?
- supersede_reason?
- proposed_by
- approved_by?
- created_at
- updated_at
```

Decision states:

```text
proposed
accepted
superseded
```

A proposed decision may name one accepted predecessor. Acceptance is still explicit. Accepting a replacement supersedes that predecessor in the same transaction, with a reason and one successor. An accepted decision may be retired without a replacement. A proposed decision may be rejected. Neither transition is inferred from text. A citation of a finding records what the decision relied on. If that finding is later superseded or withdrawn, current reads mark the decision `needsReview`. The lifecycle stays put until an explicit transition.

### Artifact

Represents or references a work product or external resource.

```text
Artifact
- id
- workspace_id
- type
- title
- uri_or_path
- metadata?
- created_by
- created_at
```

Campfire should reference artifacts where possible rather than copying every external system into its own store.

An Artifact is a registry record. It is not a hosted document, and it does not carry presentation.

```text
Artifact
├── identity
├── type
├── title
├── reference
├── metadata
└── provenance

Viewer projection
├── renderer selection
├── preview
├── safe fetching
└── interaction
```

`content` and `presentation` do not belong on Artifact. Markdown, log, image, trace, diff, and pull-request previews stay in the Viewer. A media type or render hint may be added only when a viewer needs it to choose a renderer.

Agent-authored HTML is untrusted. Any future preview needs sandboxing, a content security policy, capability isolation, and no Campfire credentials. Campfire authorizes multiple principals, so a rendering model built for a personal agent surface does not transfer.

---

### Shipped v1.26.1 ActionProposal and submission receipts

[ACT-001 — Propose and Follow Up](Campfire-v1.26-ACT-001-Propose-and-Follow-Up.md)
shipped in v1.26.1 as a CONDITIONAL GO engineering candidate; the live
Codex and OpenCode paths and a real provider remain unobserved. It defines one workspace-owned ActionProposal aggregate for a verification retry.
It records immutable intent and evidence, a designated executor, human review,
a single dispatch reservation, and append-only submission/reconciliation
receipts. It is distinct from a Task, Decision, Finding, Capability grant,
and outbound DomainEvent. Approval binds an exact intent digest and revision;
only a human workspace owner may approve, reject, or cancel before reservation.
An agent owner role does not satisfy that human check.

Core authorizes and persists the record; the external client executes against
GitHub with its own provider credential. Provider-specific validation stays in
the integration adapter. A reservation prevents a second dispatch under the
same approval and is never automatically reassigned after a timeout. Unknown
submission requires reconciliation. Campfire cannot guarantee exactly-once
external effects or recall a request already sent. A submitted retry is not a
successful verification, and a signed completion is evidence rather than
permission to merge, deploy, accept a decision, or complete a task.

This is a narrow Phase 8 probe. Its contract and Step 0 freeze govern
implementation; this amendment does not claim Gate F demand or authorize a
general policy, grant, workflow, or execution system.

Read-only awaiting-review and outcome-unknown attention cues are derived from
the proposal. They carry no approval authority, and approval and lifecycle
controls stay in APR-001.

### External execution-provider adapters

Campfire may later dispatch one approved ActionProposal to an optional external
execution provider. Shepherdr/herdr is the first named compatibility candidate,
not a required component and not a replacement for Campfire's domain model.

```text
Campfire ActionProposal
        |
        | authorized human review + immutable intent digest
        v
single Campfire reservation
        |
        | provider adapter with provider-owned credential
        v
Shepherdr/herdr or another execution provider
        |
        | worktree, process, terminal stream, review, merge attempt
        v
submission/outcome receipt + cited artifact or finding
        |
        | authorization + provenance
        v
Campfire workspace
```

Campfire owns workspace authorization, proposal identity, approval, expiry,
reservation, deduplication, receipts, provenance, and durable outcomes. The
provider owns process scheduling, worktrees, terminal streams, model/runtime
configuration, provider plugins, and provider credentials. Provider status is
an observed, freshness-bounded projection. It never directly completes a
Campfire Task, accepts a Decision, grants a capability, or proves that an agent
is present or authorized.

The adapter must preserve a provider-off path: ordinary Campfire reads,
contributions, decisions, and human follow-up continue when Shepherdr is absent
or disabled. Raw transcripts, terminal output, private paths, and provider
credentials stay outside canonical records. Campfire may retain only the
bounded provider operation reference needed for reconciliation, plus cited
artifacts and receipts whose source and observation time are explicit. The
[canonical Shepherdr assessment](Campfire-Shepherdr-Assessment.md) owns the
provider spike, Needs You, coordinator, dependency, extension, mobile, and
non-adoption tracks; they are not duplicated here.

### Founder-directed v1.29 local session host (SES-001)

On November 5, 2026 the founder directed a bounded exception to the earlier
rule that Campfire never owns agent execution. The contract is
[Campfire v1.29 — SES-001](Campfire-v1.29-SES-001-Team-Agent-Sessions.md).
This amendment records the boundary. CLI candidate v1.29.0 ships the flag-gated
Codex external path. The Mac app is not in that tag. It does not open the
Shepherdr or RUN-001 managed-runtime gate above.

> Campfire Desktop may supervise a user-initiated local agent process, attach
> that process's Campfire `AgentSession` to one task, and publish a
> freshness-bounded operational report. Campfire still does not store the
> transcript, replay the model, schedule autonomous work, provide inference,
> share terminal bytes, or treat sessions as a second collaboration collection
> beside the workspace.

*Amendment A2 (2026-11-18, draft): an owner may explicitly share one session so workspace participants can watch its derived live, disconnected or ended state and its recorded work. This is a read of workspace records plus the lease, not shared terminal bytes or a transcript, and it grants no control. See SES-001 section 20.*

**Local execution ownership.** The workspace remains canonical. The local
supervisor is an interface/runtime adapter in the installed Campfire CLI, not a
domain service and not a second process manager inside Desktop. Desktop is a
client of that host. The person initiates the process on their own machine.
Campfire does not schedule it, supply inference, or replay the model. PID,
process group, control socket, executable path, argv, environment, repository
path, prompt, and terminal bytes stay in the private local launch registry or
the process. They are not workspace records.

**Task attachment.** `register_agent_session` accepts an optional `taskId`.
Core verifies that the caller is that agent, the agent is an active workspace
participant, the agent's recorded human owner matches the session human, the
task exists in the same workspace, and the harness matches the registered
agent or an explicitly allowed alias. Callers that omit `taskId` keep current
behavior. A v1.29 team-session claim requires a non-null attachment. An
existing session is not moved onto another task; a new attachment is a new
`AgentSession`. Start, exit, and status do not mutate the Task. Marking a task
`in_progress` stays a separate explicit human intent.

**Expiring status reports.** The latest runtime report is one operational row
per session, not a Task, Finding, Decision, Artifact, or Contribution. Its
`state` is `starting`, `running`, `stopping`, `exited`, or `failed`. Its
`origin` is `local_supervisor`. `sequence` increases monotonically per
session; a lower or equal sequence is idempotent or rejected and never rolls
status backward. `reported_at` and `expires_at` are server time. Client clocks
are not trusted. The heartbeat target is 60 seconds. The active lease is 180
seconds (amended 2026-11-17 from 15 s / 45 s to stay within the hosted alpha
daily read budget; a stopped host can take up to 180 s to show as disconnected). Core accepts at most one active report per session per 5 seconds.
`running` is shown only while the lease is current and the session has not
ended. An expired non-final state (`starting`, `running`, or `stopping`) maps
to `unknown`, never to `running`, `idle`, `blocked`, or `needs input`.
`exited` and `failed` are final observations. They do not change Task state.
Heartbeats do not create Contributions or DomainEvents. The report is not an
approval, an authorization grant, or proof that the work succeeded.

**No remote control.** No teammate and no hosted API can stop, restart, or
send input to another person's local process. Stop is a local control-socket
request from the owner of that launch. A stale PID is not a license to kill an
arbitrary process.

### Local device session mirror (2026-11-29, unreleased)

This amends the SES-001 section above and the read-only Viewer boundary. A
native client on the owner's machine may file the coding-agent sessions it
observes there into one local workspace named `This Mac`, on the team the human
already belongs to.

- **Who writes.** Only the local human, through `ensure_device_workspace`,
  `observe_device_session` and `attach_device_session` on the loopback Viewer.
  All three stay off the HTTP, hosted and MCP method catalogs. An agent still
  registers only its own session with `register_agent_session`.
- **Viewer exception.** These three methods are the only writes the Viewer
  forwards. It refuses them on a non-loopback bind, from any request carrying
  `Origin` or `Sec-Fetch-Site`, without a JSON content type, and unless the
  process states that its backend is the local in-process service. A remote
  profile is rejected before any write, and a publication freeze applies. Any
  other process on the same machine can still reach a loopback listener.
- **Beside a published backup.** When the profile database is the read-only
  backup of a published workspace, the device workspace, observed sessions and
  attach targets live in the separate writable local database beside it. The
  backup is untouched. Attaching a session to a workspace stored only in the
  read-only backup is refused with the same read-only refusal.
- **Attach.** `attach_device_session` `{sessionId, workspaceId, taskId?}` is
  owner-human only, for an observed device session, into an active workspace
  the human participates in and an optional task in that workspace. It moves
  the same session row (same id) to the target workspace and task, preserving
  its agent, human, harness, observed title, local key, folder basename and
  runtime state/sequence so later observations continue in the target
  workspace. Moving an actively shared session to another workspace is refused
  until it is unshared; sharing and watch remain owner opt-in. Attach adds no
  transcript, path or terminal content.
- **Identity.** A harness with no owned agent gets one, joined to `This Mac`
  through the ordinary invite and join. Its credential is saved to the local
  operator credential file and is never returned to the client.
- **State.** The mirror reports `running`, `idle` or `exited`; `idle` is also a
  runtime state. No task is attached. A state change is written at once and a
  repeat of the same state at most every 5 seconds. `running` and `idle` carry
  the 180 second lease, so a quit client leaves `unknown`. A later observation
  reopens an `exited` row, but never a session a participant ended. The client
  targets a 30 second heartbeat. Listing marks observed sessions without
  exposing their external key or folder name.
- **What is stored and published.** The session keeps an external key, an
  observed title and an optional folder basename. The key and folder name are
  local, never published and never listed. A publication carries the title only
  when it passes the free-text path and credential check. It is not transcript
  content, and the client is responsible for sending a title that is not.
- **Hosting.** The mirror is local only. D1 holds only the published title
  (`migrations/0019`). Inviting people to `This Mac` is the existing invite
  flow, with its existing limits: only Codex and OpenCode owner agents can
  receive hosted credentials, so a `This Mac` joined by Claude Code or Grok
  cannot yet be published.

### Harness-side Code Mode and local agent recommendation

[Pi Code Mode](https://pi.dev/docs/latest/codemode) demonstrates a useful
harness pattern: a model can produce one program that composes several typed
tools, runs independent calls in parallel, filters large results, and returns a
small answer. Pi runs that program in a QuickJS sandbox without direct Node.js,
filesystem, network, or timer access. The program reaches the outside world
through host-exposed tools and explicitly enabled provider-backed model APIs,
including `models.classify` and `models.generateImages`; mediation is not
tool-only. Those model APIs use session credentials and can incur provider
cost, so their enablement, data egress, credentials, and budget remain host
policy.

That sandbox does not make an unsafe tool or model call safe. Tool effects
occur in their real backing systems, are not rolled back when a later call
fails, and inherit the permissions of the process or service implementing the
tool unless a separate OS/container boundary restricts them. Campfire therefore
treats Code Mode as a **composition boundary**, not an authorization or
containment boundary. Compatibility work must configure an explicit
whole-script timeout and output cap. Script completion, failure, or timeout
must cancel still-pending sibling calls; cancellation does not undo completed
effects or provider charges.

```text
Campfire workspace and task
        |
        | authorized state + explainable fit recommendation
        v
user-selected agent / harness
        |
        | harness-owned Code Mode and model loop
        v
scoped typed tools + explicitly enabled model APIs
        |
        | tool/model authorization, budget + sandbox / OS containment
        v
external effects
        |
        | source-backed outcome
        v
Campfire contribution, receipt, finding, or artifact reference
```

The local session host may eventually expose an **agent recommendation** for a
task. Hard constraints run before ranking: actor/workspace authorization,
human ownership, installed harness, repository access, required tools,
privacy/data policy, model/context limits, and budget. Ranking may then use
measured success, latency, cost, and current workload. The result must include
reason codes and the facts used. It is advisory until the person explicitly
starts the session. RTR recommendation responses and receipts are local-only
by default and use stable, redacted reason codes. Raw repository or local
paths, credential identifiers, argv/environment, prompts, terminal bytes, and
transcripts are prohibited from shared records, even if a later contract adds
a shared recommendation projection.

Automatic routing is a later, opt-in capability. It requires repeated evidence
that recommendations are correct, a budget and fallback policy, auditable
selection receipts, revocation behavior, and a separate sprint. Per-request
model routing remains the selected harness's responsibility unless a later
product decision explicitly moves it; retries, continuation, and compaction
can use separate physical dispatches. Campfire does not infer quality from a
vendor or model name, does not silently start a process, and does not create
work merely because an agent appears idle.

## 9. Contribution and Provenance Model

Every meaningful change to canonical work state should generate a contribution record. Credential issuance and revocation (issueToken, revokeToken) and clock-derived states (proposal expiry) did not advance the contribution tip in the SQLite measurement, so catch-up cursors do not imply credential changes; invites and joins do advance it, and no service caller exists for role changes (source: docs/evidence/fac-001/step-0/measurements/03-writer-coverage.txt; SQLite only, D1 twins and GitHub ingress not measured).

```text
Contribution
- id
- workspace_id
- actor_id
- actor_type
- action
- object_type
- object_id
- payload?
- created_at
```

Examples:

```text
codex-sergio created finding F-18
alice accepted decision D-4
claude-alice attached artifact A-9
sergio completed task T-7
```

This creates two useful representations:

### Materialized state

The current workspace state optimized for retrieval.

### Historical contribution log

An append-oriented record optimized for provenance, inspection, and future reconstruction.

```text
Contribution log
        |
        +----> current workspace state
        |
        +----> timeline
        |
        +----> provenance
        |
        +----> future audit / learning
```

Campfire does not need full event sourcing in Sprint 001.

It should, however, avoid designing itself into a state model where important provenance is destroyed on update.

### Domain events and the outbound bridge

Sprint 019 adds a narrow outward boundary. A qualifying successful mutation commits the materialized change, its Contribution, and one immutable DomainEvent in the same transaction. The event is a fact about that change. It is not a command, and it does not replace the Contribution log.

```text
Interface
   |
Application service
   |
Authorization + lifecycle rules
   |
State + Contribution + DomainEvent transaction
   |
Persistence

DomainEvent outbox
   |
Bridge dispatcher
   |
Webhook adapter
```

No network request runs inside the mutation transaction. Webhook failure does not undo the Campfire write.

Delivery attempts are operational records. They are not Contributions and they do not appear as agent-authored collaboration activity. One operator-configured webhook may deliver an allowlisted event for an allowlisted workspace. The adapter signs the exact body. It does not format a vendor message.

Each queued delivery is bound to a non-secret fingerprint of the bridge id, URL, and signing secret it was created for, so reusing a bridge id cannot redirect previously queued events to a different destination. Delivery state is inspectable by the operator in both runtimes: `campfire bridge` reads the local SQLite outbox, and the hosted Worker/D1 instance returns the same redacted report at `GET /v1/bridge` to the distinct instance-operator credential `CAMPFIRE_BRIDGE_TOKEN`. That credential is not an actor token and resolves to no workspace identity, so an unrelated human or agent token cannot read instance-level bridge state through workspace authorization. The report exposes delivery facts and an origin, never the webhook path, query, raw URL, or signing secret. This route is not an agent MCP tool.

Core does not import or branch on Slack, Linear, GitHub, email, or any other destination. A future bridge that creates or changes external work needs its own action proposal and approval record. A DomainEvent is not that approval. Decision acceptance remains a Campfire lifecycle transition.

The closed vocabulary is `finding.recorded`, `decision.proposed`, `decision.accepted`, `task.blocked`, `task.completed`, `goal.completed`, `artifact.attached`, and `workspace.completed`. Other mutations still write their Contribution and write no DomainEvent.

### Shipped v1.26.1 inbound completion evidence

ACT-001 adds a separate, operator-bound native GitHub webhook ingress on the
local server and Worker. One configured source maps to one workspace,
repository, verification workflow, and explicitly provisioned integration
agent/session. Verify the signature over bounded raw bytes before processing;
revalidate that agent's current workspace/session authority before writing.
The provider sender never becomes the human approver or the executor identity.

```text
Signed provider completion
    -> integration adapter: limits, signature, normalization
    -> service: source authority + reserved-proposal correlation
    -> atomic semantic dedup receipt + Artifact + Finding + Contributions
    -> existing authorized reads and explicit human/agent next action
```

The ingress retains normalized provenance and a body digest, not raw webhook
content or provider logs. Persistent delivery and semantic event uniqueness
prevent redelivery or changed delivery headers from creating duplicate work.
The exact reserved run, commit, and next attempt must match. Arrival before a
submission receipt does not lose the observation or fabricate causation.
The adapter creates one cited Finding and reference Artifact; it approves
nothing and executes nothing. Invalid/unmatched events change no workspace.

Proposal transitions, receipts, and idempotency records require matching local
SQLite and D1 schema/migration paths with atomic guarded writes. No database
transaction spans a provider call. Inbound receipt state is separate from the
existing outbound delivery queue and eight-event vocabulary. No new public
system identity, generic event bus, scheduler, browser credential, Viewer write
or expanded Viewer read allowlist is implied. The detailed authority, limits,
replay, lifecycle and live-evidence contract is in the ACT-001 sprint document.

---

## 10. Transcript Isolation

Transcript isolation is an architectural requirement, not merely a UX preference.

Campfire must prove that cross-agent continuation can happen without sharing the originating conversation transcript.

```text
Private Session A
Human A <------> Agent A
                    |
                    | explicit durable contributions
                    v
               Campfire
                    |
                    | authorized structured retrieval
                    v
Private Session B
Human B <------> Agent B
```

The Campfire store should not require raw transcripts to construct the Sprint 001 workspace.

If future features ingest transcripts to derive candidate work state, the raw transcript and derived shared state must remain separate concepts with explicit policy boundaries.

### Invariant

> A participant may access a shared finding without gaining access to the private conversation that produced the finding.

### User-initiated local session host

SES-001 does not weaken that invariant. Supervising a local process publishes
who is attached to which task and whether the operational report is still
fresh. It does not publish the conversation. Terminal bytes, argv, environment,
PID, local path, prompt, and transcript never enter workspace records, status
reports, Viewer or Desktop read payloads, telemetry, logs, or publication
snapshots. A teammate sees the bounded session projection, then uses the same
authorized Findings, Decisions, Tasks, Artifacts, and Contributions as any
other continuation. The harness keeps its own transcript under the provider's
policy.

### Local voice-input adapters

A local speech-to-text engine may help the current person compose a draft, but
it is an interface adapter rather than a Campfire domain, storage, or authority
component.

```text
explicit microphone action
        |
        v
transient local audio
        |
        v
local transcription adapter
        |
        v
editable local draft
        |
        | explicit human review and confirmation
        v
existing typed Campfire application service
        |
        v
authorized canonical collaboration object + provenance
```

Audio, raw transcripts, discarded drafts, model weights, helper credentials,
and provider-specific process identifiers remain outside Workspace state,
Contributions, Artifacts, Sources, Viewer payloads, Cloud data, telemetry, and
normal logs. The adapter receives no workspace credential or canonical action
authority. A transcription response can update only a local draft; it cannot
create or mutate shared state.

Submission, if separately authorized, must use the same typed application
service, actor and agent/session attribution, validation, expected-version or
compare-and-set rules, idempotency, and receipt as typed input. Dictation cannot
add a parallel write protocol or weaken denial, revocation, conflict, and
recovery behavior. The typed flow must pass first.

The first candidate is a pinned Hex-derived local helper. Research may connect
to a separately installed Hex app or use fixture audio, but a product path must
use Campfire-owned microphone capture and a Campfire-bundled, signed,
authenticated child helper. It must remain optional, local-only, bounded, and
absent from app startup when unsupported. The product boundary and evidence
sequence are in
[Campfire-Local-Voice-Dictation-Plan.md](Campfire-Local-Voice-Dictation-Plan.md)
and
[Campfire-DIC-000-Hex-Local-Dictation-Spike.md](Campfire-DIC-000-Hex-Local-Dictation-Spike.md).

### External session-continuity adapters

An optional external system may capture, encrypt, synchronize, search, resume,
fork, or reconstruct a private agent session. Atuin Threads is the first
planned compatibility candidate. That provider remains outside Campfire's
canonical workspace and authorization model.

```text
private transcript and external session locator
        |
        | external provider policy and local user consent
        v
session-continuity adapter
        |
        | optional resume, fork, or Continue in… request
        v
destination harness
        |
        | distinct registered Campfire AgentSession
        | authorized structured contributions
        v
Campfire workspace
```

Harness- and provider-specific formats stay at the interface boundary. An
external session locator is not a Campfire actor, credential, membership,
permission, or canonical provenance identifier. Possession of a Campfire
workspace credential does not grant the external transcript, and possession of
the external transcript does not grant Campfire records.

The initial integration keeps private transcript content, tool input/output,
file diffs, provider credentials, and external locators out of Campfire Cloud,
the Viewer, telemetry, notifications, and canonical records. Campfire
authorizes and supplies current structured state separately. The destination
agent registers its own Campfire AgentSession and contributes through existing
application services.

A continuation receipt is not part of the current domain. Add one only after a
real integration trace proves that existing AgentSession, Contribution, and
Activity records cannot express required continuation provenance. Any earned
receipt must remain harness-independent and preserve SQLite/D1, authorization,
replay, migration, and transcript-isolation guarantees. The planning boundary
and evidence sequence are in
[Campfire-External-Agent-Session-Continuity-Plan.md](Campfire-External-Agent-Session-Continuity-Plan.md).

---

## 11. Authorization Model

Sprint 001 can implement a simple authorization layer while preserving the correct architecture.

Authorization evaluates:

```text
Actor
  +
Workspace
  +
Operation
  +
Resource
  =
Allow / Deny
```

Conceptual operations include:

```text
workspace:discover
workspace:read
finding:create
decision:create
decision:approve
task:create
task:update
artifact:attach
```

Initial implementation may use role-based rules:

```text
owner
member
agent
viewer
```

Future versions may incorporate:

- organization policy,
- team policy,
- workspace policy,
- delegated authority,
- capability grants,
- resource-level restrictions,
- human approval requirements,
- agent-specific restrictions,
- external identity providers.

### Critical invariant

A harness must never receive unauthorized workspace state and then be expected to ignore it.

Filtering happens **before retrieval crosses the Campfire boundary**.

---

## 12. Context Retrieval

Agents should not receive the entire workspace database on every request.

Campfire should expose a deterministic workspace context projection.

For Sprint 001:

```text
WorkspaceContext
- workspace
- goal
- open_tasks
- recent_or_active_findings
- accepted_decisions
- relevant_artifacts
- provenance_summary
```

The first implementation can be simple and explicit.

CTX-001 keeps that projection as an orientation, not a copy of the history. `get_workspace_context` returns bounded slices. Each slice reports `total`, `returned`, and `truncated`, and `completeness.fullHistoryIncluded` is false. Drill-down is `list_decisions`, `list_findings`, `list_tasks`, `list_artifacts`, and the matching get-by-id methods. Catch-up is `get_workspace_changes` from `orientationCursor`, ordered by a durable per-workspace append position and bounded by a frozen stream tip. `get_workspace` remains the full inspector. Orientation counts and lists current findings, and accepted plus proposed decisions. Historical counts are separate and do not spend the current-item budget. `Finding.sourceArtifactId` still ranks findings. A finding may also cite artifacts as `supports` or `contradicts`, and a decision may cite findings. Those links are explicit rows with provenance. `needsReview` is computed when a current decision cites a finding that is no longer current. Authorization still runs before any of those reads.

RCL-001 adds one workspace-scoped bounded recall read. It searches only that workspace's structured goal, task, finding, decision, and artifact title/type text. It reports current versus historical lifecycle, provenance, and bounded excerpts. The handoff packet is a non-canonical offline copy written by the CLI, not a stored object and not authority to act. Shipped Recall schema v2 decision hits and decision-set members carry the stored rationale bounded to 1024 bytes, with `rationaleTruncated: true` when that bound truncates it, including when the query excerpt matched only the summary. Handoff decision records and proposed or accepted anchors use the same bounded rationale projection; a superseded decision-set member in the handoff packet omits its own rationale and labels it historical explanation. RCL-001, RCL-002, and RCL-003 remain NO-GO / REFRAME; v1.16.0 was subsequently published under a separate founder release-scope override. That publication did not close Gate E or alter the pilot verdicts.

No embeddings or semantic ranking are required to prove the thesis.

### Deterministic attention (FAC-001)

FAC-001 adds one deterministic, workspace-scoped, per-read derived attention
read over existing state. It adds no new primitive, no stored cue objects, and
no model. Authorization runs before retrieval. The frozen contract,
[Campfire-FAC-001-Deterministic-Facilitation.md](Campfire-FAC-001-Deterministic-Facilitation.md),
is authoritative. The shipped baseline attention (ATT-001) is unchanged until
FAC-001 slice 1 ships.

### Memory component model

Campfire memory is a system of cooperating components, not one index:

| Memory component | Campfire representation | Current boundary |
| --- | --- | --- |
| Event history | Contributions, record history, domain events, action receipts | Durable and provenance-backed; raw private transcripts stay outside canonical state. |
| Memory records | Goals, Tasks, Findings, Decisions, Artifacts, relationships | Structured, lifecycle-aware, workspace-scoped, and authorized. |
| Working context | `get_workspace_context`, catch-up cursors, paged drill-down | Bounded and explicit about truncation; not a claim to full history. |
| Retrieval | Current one-workspace Recall plus explicit filters and links | Lexical `instr` matching today; no hidden semantic authority. |
| Representations | Viewer, terminal, generated workspace view, future briefs/maps | Derived, audience-bound, non-canonical, and reproducible from authorized records. |
| Maintenance | Currentness, `needsReview`, correction, supersession; memory health (MEM-001, four deterministic cues, released in v1.30.0) | Deterministic checks first; model-assisted proposals later. |

The highest-priority gap is maintenance. A growing workspace needs to identify
stale current findings, accepted decisions resting on non-current evidence,
unresolved competing decisions, orphaned tasks and artifact references,
duplicated records, missing handoff facts, and candidate relationships. Many of
these checks can be deterministic and should ship before a model is involved.

Retrieval should evolve in layers:

1. keep structured filters, lifecycle, authorization, and explicit relations;
2. add portable full-text search for the fields users actually try to find;
3. add relationship expansion and source-aware ranking;
4. evaluate optional embeddings only for misses the earlier layers cannot
   solve;
5. authorize every candidate source before counts, excerpts, ranking, or
   generated output cross the boundary.

An embedding or external index may accelerate candidate discovery. It can
never decide membership, currentness, decision state, or permission. Final
records are re-read from canonical storage and returned with IDs, lifecycle,
provenance, timestamps, match reasons, completeness, and uncertainty.

### Optional Memory Steward

The Memory Steward is a later application service over authorized structured
state. It is not a background agent with unrestricted tools. Its first useful
outputs are proposals:

- a cited catch-up or handoff brief;
- a possible stale or contradictory record requiring review;
- a candidate relationship between existing records;
- a question about missing evidence, ownership, blocker reason, or next step;
- a proposed correction, supersession, consolidation, or archival action.

Every Steward result binds one workspace and audience, source record IDs,
contribution-position watermark, page completeness, generation time,
model/provider, policy version, freshness/invalidations, and cost budget.
Unsupported factual conclusions are omitted. A genuinely unanswered question
may appear separately as a labeled question, never as a factual conclusion.
Every conclusion and proposed next step must cite the source record IDs that
support it or be omitted. Conflicting accepted decisions remain visible; the
Steward does not choose one silently.

Durable mutation still uses the existing typed application service and the
actor who accepts the proposal. The Steward cannot authorize itself, create an
unattributed Contribution, accept or retire a Decision, assign a Task, approve
an ActionProposal, or execute a tool. Local deployments may use a local model
or user-provided API key; hosted deployments may provide managed inference.
Both follow the same source, permission, audit, and fallback contract.

Memory quality needs a frozen evaluation set before optimization. Score correct
source IDs, currentness and decision safety, authorization denial, omissions,
citation support, next-action usefulness, latency, cost, and behavior under
stale/conflicting/incomplete data. A fluent summary is not a pass.

Example:

```text
get_workspace_context(workspace_id)
```

returns enough structured state for Agent B to continue Agent A's work.

Later retrieval can evolve toward:

```text
get_related_work
get_decision_history
get_findings_for_resource
get_prior_attempts
get_relevant_context
```

But retrieval intelligence should follow evidence from actual use.

---

## 13. MCP Boundary

MCP is the primary agent-facing interface for the first implementation.

A minimal Sprint 001 surface could be:

```text
campfire.list_workspaces
campfire.get_workspace
campfire.get_workspace_context

campfire.create_finding
campfire.create_decision
campfire.create_task
campfire.update_task
campfire.attach_artifact
```

The exact naming may change during implementation.

The architectural rule is more important:

```text
MCP Handler
    |
Application Service
    |
Authorization
    |
Domain
    |
Repository
    |
SQLite
```

MCP handlers should remain thin.

They should not contain Campfire's core collaboration semantics.

### v1.25 CAP-001 discovery boundary

The CAP-001 contract (`docs/Campfire-v1.25-CAP-001-Discover-and-Compose.md`)
adds interface discovery over operations Campfire already exposes. A shared
semantic catalog may describe an operation's purpose, input shape, read/write
effect, session precondition, and actual CLI/MCP invocation. CLI and MCP project
the same bounded search result from that catalog. CLI-only and MCP-only paths
remain explicit; describing an installed operation does not add a new Core
method or make every operation available on both surfaces. The existing
`cli_command_manifest` remains a compatible CLI inventory.

```text
Installed operation metadata (no workspace data)
       |                         |
       v                         v
CLI capability search       MCP discovery read
       |                         |
       +-----------+-------------+
                   |
         client selects an existing call
                   |
         application service authorizes it
```

The catalog is not a Capability domain object, a grant, an actor-specific
permission verdict, or an authorization oracle. `whoami`, `list_workspaces`,
and applicable `preflight` reads remain separate from direct-call authorization.
No workspace name, membership, token, session identifier, or record content is
returned by static discovery. A discovered write still requires its existing
role and agent-session checks. Catalog reads do not count as workspace
activation or activity telemetry.

Versioned read recipes describe a small ordered path through existing
authorized reads, including cursor, truncation, currentness, and stop rules.
They are static interface navigation instructions, distinct from WOW-001's
opt-in incident recording playbook. The harness performs every call and may
compose or filter its own results; Campfire neither executes generated code
nor stores recipe runs or handoffs as a new canonical object. There is no new
workspace store, migration, `/v1/call` discovery method, external tool
integration, or change to the Viewer read allowlist in CAP-001. The planned
v1.26 action proposal/event boundary is defined separately in §§8–9 and the
ACT-001 sprint contract. Static discovery itself grants none of that authority.

WOW-001 adds one opt-in read, `get_playbook`, and the matching CLI command
`campfire playbook`. Both stay off unless the process is explicitly enabled.
The read returns one static playbook definition. It carries no workspace
data, performs no workspace authorization, and writes nothing. That exception
exists because there is no workspace resource to authorize. It is not a
pattern for skipping authorization on workspace reads. The playbook is not a
domain object, not a participant, and not executed. `incident-investigation`
1.0.0 is the only definition. Further playbooks wait on the evidence in
`docs/SPRINT_WOW_001_RESULT.md`: a recording gain on three synthetic
incidents, and no measured continuation gain.

### Machine-composable MCP contract

The current MCP success adapter serializes pretty JSON into a text content
block. That remains compatible, but it forces a Code Mode harness to parse a
presentation string and gives the host no typed result contract. The bounded
CMP-001 contract, released in v1.30.0 as a CONDITIONAL GO engineering
candidate, selects exactly these eight reads:
`get_workspace_context`, `get_workspace_changes`, `list_tasks`, `get_task`,
`get_memory_health`, `get_decision`, `get_finding`, and
`get_artifact`. It does not include `list_workspaces` or expand to the full MCP
surface.

For each selected read, successful `structuredContent` is an object and the
existing text fallback serializes the same JSON value. A stable, versioned
`outputSchema` describes and validates that success object before it crosses
the MCP boundary; cursor, truncation, currentness, and provenance fields remain
intact. An array result such as `list_workspaces`, if later included, requires
an explicit versioned object envelope rather than a bare array. That future
possibility does not expand the initial set.

Expected application errors preserve `isError: true` and the existing typed
JSON `{ error, message, details }` text fallback. The structured-error decision
is to return that same typed error object as `structuredContent`, not a
success-shaped value; success `outputSchema` validation does not describe the
error envelope. Unexpected internal errors return the generic sanitized
`{ error: "InternalError", message: "Internal error", details: null }` object
in both channels and never raw exception text. The pinned MCP SDK and each
compatibility client must be tested to prove `isError` propagation and this
structured error behavior rather than assuming protocol handling.

The sanitization repair covers both the ordinary tool runner and the catalog
result path, including tools outside the selected read set. Inject a distinctive
exception sentinel through each path and assert that it appears in neither the
text nor structured response, while expected typed application errors retain
their existing details. Exercise both a normally returned `isError` result and
a rejected Pi call; the client must handle each without treating either as a
successful domain result.

Tool annotations must be accurate: set `readOnlyHint`, `destructiveHint`,
`idempotentHint`, and `openWorldHint` only when the actual operation supports
the claim. Large or sensitive operations remain discoverable without exposing
every tool to every model turn. Test Codex, Claude Code, OpenCode, and a pinned
Pi SDK/Code Mode client against the same application-service result; the
pinned Pi path is unobserved and is not a release gate. Pi Code
Mode returns an MCP `CallToolResult`, including `isError` and
`structuredContent`, not an unwrapped bare domain record. Client scripts must
inspect that envelope, handle rejected calls, and use `Promise.allSettled()` for
independent parallel calls when partial results are useful.

These metadata improve planning and composition. They do not grant permission.
Authorization still runs on every call, and write idempotency still belongs to
the application/domain layer. A script that makes three authorized calls does
not receive a new aggregate permission merely because the harness made them
inside one program. Structured results, schemas, annotations, and sanitized
internal-error behavior shipped in v1.30.0; the hosted MCP path, model-visible
bytes, and the pinned-client paths remain unobserved (see
`docs/CURRENT_STATE.md`). New reads may omit `outputSchema` when the
`tools/list` size ceiling requires it (FAC-001 `get_workspace_attention`
declares none, F11); the ceiling is asserted by
`tests/unit/cmp-001-handshake-size.test.ts`.

PI-000 (the Pi SDK/MCP compatibility spike) is closed at HOLD
(`docs/SPRINT_PI_000_RESULT.md`). The model experiment was not run, and
reopening requires a separate founder decision. If reopened, integrate Pi only
through its SDK or MCP/tool boundary in isolation. Do not implement a
Campfire-owned QuickJS tool runtime unless evidence across multiple harnesses
shows that a shared missing capability is worth owning. Pi remains optional; ordinary CLI/MCP behavior and
the other supported harnesses must remain fully usable without it.

Thin handlers still allow other interfaces:

```text
MCP
CLI
HTTP API
SDK
Human UI
Internal integrations
```

to operate over the same domain layer.

---

## 14. Application Layers

Recommended initial structure:

```text
+--------------------------------------------------+
| Interfaces                                       |
| MCP | CLI | future HTTP/UI                       |
+------------------------+-------------------------+
                         |
+------------------------v-------------------------+
| Application Services                             |
| workspace | context | contribution | membership |
+------------------------+-------------------------+
                         |
+------------------------v-------------------------+
| Authorization                                    |
| actor + operation + workspace + resource         |
+------------------------+-------------------------+
                         |
+------------------------v-------------------------+
| Domain                                           |
| workspace | task | finding | decision | artifact |
| actor | contribution                             |
+------------------------+-------------------------+
                         |
+------------------------v-------------------------+
| Repositories                                     |
+------------------------+-------------------------+
                         |
+------------------------v-------------------------+
| SQLite                                           |
+--------------------------------------------------+
```

This is intentionally boring.

Campfire's novelty should live in its collaboration model and experience, not unnecessary infrastructure complexity.

---

## 15. Persistence

SQLite is sufficient for Sprint 001.

Suggested logical tables:

```text
organizations
teams
humans
agents

workspaces
workspace_participants

goals
tasks
findings
decisions
artifacts

contributions
```

Potential supporting tables can be added only when required:

```text
workspace_permissions
capability_grants
artifact_links
object_relationships
```

### Persistence requirements

The store should provide:

- stable IDs,
- timestamps,
- foreign-key integrity,
- deterministic migrations,
- transaction safety,
- inspectable local state,
- no dependency on model inference for correctness.

---

## 16. Object Relationships

Campfire will eventually need richer relationships between collaboration objects.

For example:

```text
Finding F-18
    supports
       |
       v
Decision D-4
       |
    produces
       v
Artifact A-9
       |
    resolves
       v
Task T-7
```

Sprint 001 should not prematurely build a generalized graph engine.

If the proof requires relationships, introduce the smallest explicit representation needed.

A future generic relationship primitive may look like:

```text
Relationship
- id
- workspace_id
- source_type
- source_id
- relation
- target_type
- target_id
- created_by
- created_at
```

The need for this should be validated through actual workspace traces.

---

## 17. Lifecycle

The initial workspace lifecycle can remain small:

```text
active
completed
archived
```

Objects should have explicit state transitions where those transitions matter.

Example task lifecycle:

```text
open
  |
  v
in_progress
  |
  +------> blocked
  |
  v
completed
```

Campfire should reject invalid transitions rather than silently creating contradictory state.

Completed work should remain inspectable because historical work is part of future organizational memory.

---

## 18. The Sprint 001 Reference Flow

Sprint 001 exists to prove this architecture end-to-end.

### Step 1 — Establish team state

```text
Organization: Boring Infra Co.
Team: Engineering

Human A: Sergio
Agent A: Codex

Human B: Alice
Agent B: OpenCode/Claude Code
```

### Step 2 — Create workspace

```text
Workspace:
investigate-demo-failure
```

with a goal and initial task.

### Step 3 — Agent A works

Agent A investigates a fixture/repository and discovers a meaningful fact.

It writes a structured finding into Campfire.

It may update a task or attach an artifact.

### Step 4 — Session isolation

Agent A's conversation transcript is not given to Human B or Agent B.

### Step 5 — Agent B enters

Agent B connects through a different harness and requests authorized Campfire context.

### Step 6 — Continuation

Agent B uses the prior structured state to continue the task correctly.

### Step 7 — Provenance inspection

The resulting workspace demonstrates:

```text
finding originated from Agent A
Agent A operated for Human A
Agent B retrieved the finding
Agent B continued the work
Human B can inspect the resulting shared state
```

### Success property

> Agent B continues useful work from Agent A's contribution without receiving Agent A's private transcript or a manually prepared handoff.

That is the architectural proof.

---

## 19. Failure Modes We Must Avoid

### Shared transcript masquerading as collaboration

If Sprint 001 works only because Agent B receives Agent A's transcript, Campfire has not proven its thesis.

### Universal memory pool

Dumping all organizational information into one retrieval index destroys workspace boundaries and authorization semantics.

### Agent identity collapse

Recording only `created_by = codex` is insufficient. Campfire needs to know which agent instance/principal acted and on whose behalf.

### Harness-specific domain state

If core Campfire objects depend on Codex or Claude-specific session schemas, harness independence has failed.

### MCP business logic

If collaboration semantics live directly inside MCP handlers, future interfaces become unnecessarily expensive.

### Premature orchestration

Campfire does not need to schedule autonomous agent swarms to prove team collaboration. The November 5, 2026 SES-001 exception lets one local supervisor watch a user-initiated process and publish an expiring report. It does not schedule work, accept remote control, or authorize a swarm, a proprietary harness, or a generalized runtime.

### Execution provider becomes the source of truth

An external coordinator may report that work is queued, working, needs input,
ready, merging, or done. Those labels are operational observations, not
Campfire Task or Decision transitions. Importing them as authority would make
workspace truth depend on one provider and bypass Campfire authorization,
review, provenance, currentness, and reconciliation.

### Premature intelligence

LLM-generated summaries, embeddings, automatic memory extraction, and relevance ranking can hide whether the underlying state model actually works.

### Over-modeling enterprise IAM

Sprint 001 needs authorization boundaries, not a complete enterprise identity platform.

### Silent provenance loss

Updates that erase who made a prior decision or why it changed undermine one of Campfire's core assets.

### Interface becomes the source of truth

A view, preview, highlight, or generated page is a projection of authorized workspace state. If that projection is required to know what the team believes, the workspace has stopped being canonical. A generated page is produced for one authorized read. It is not stored, it is not a Contribution, and the workspace is still complete when it is absent. `v1.13.0` does not add that page. `v1.14.0` adds one such page for a single authorized read.

A highlight means "keep this visible." It does not mean "this is still true." A superseded finding or a rejected decision stays out of current understanding while it remains highlighted. Highlights, when they exist, are shared workspace records with provenance. They are interpreted only after correction and currentness semantics exist.

### Presentation stored as artifact content

Rendered content or arbitrary HTML stored on Artifact turns the registry into a host. The external system that owns the native artifact remains the source of that content.

---

## 20. Security Boundaries

Even the local prototype should establish these conceptual boundaries:

```text
Private agent session
        !=
Shared Campfire workspace

Human identity
        !=
Agent identity

Workspace membership
        !=
Unlimited authorization

Artifact reference
        !=
Automatic artifact permission

Agent capability
        !=
Human capability

MCP compatibility
        !=
Identity, membership, or authorization

Viewer projection, including a generated view
        !=
Canonical workspace state

Highlight
        !=
Current truth

Playbook text
        !=
Workflow execution or workspace state

Terminal program status
        !=
Recorded task state, agent presence, or authorization

Execution-provider status
        !=
Campfire task lifecycle, approval, or authority
```

Terminal status reports, including Rex's OSC 7501, describe what a program
tells its terminal at a moment in time. They are neither Campfire
Contributions nor proof that an agent is still running, blocked on a team
decision, or allowed to act. OSC 7501 is a program-to-terminal reporting
protocol; Campfire cannot treat it as a generic inbound status feed. If a
future harness or terminal adapter explicitly sends status to Campfire, bind
each report to an authenticated actor, agent session, and authorized workspace;
retain its origin and observation time; expire it; and keep it separate from
canonical Task/Decision state and private session content. Any rule that turns
such a report into shared attention requires its own product and authorization
review. The current CLI and Viewer infer no live agent presence.

Future cloud/team architecture should assume:

- tenant isolation,
- encrypted transport,
- encrypted storage where appropriate,
- external identity integration,
- scoped service credentials,
- auditable authorization decisions,
- secret isolation,
- explicit capability grants,
- revocation,
- approval boundaries.

Those are future implementation concerns, but the domain model should not
contradict them. SHR-001 currently pulls only a narrow subset into the candidate:
tenant isolation by workspace participation and unique ids, encrypted transport,
scoped endpoint-bound credentials, auditable authorization, secret isolation,
explicit capability grants, and revocation. Identity integration, broad approval
workflows, and a general policy engine remain future.

---

## 21. Observability

Campfire should be inspectable from the beginning.

Sprint 001 should make it possible to see:

- workspace creation,
- participant joins,
- context reads,
- object creation,
- object updates,
- authorization failures,
- contribution provenance.

This does not require a full observability product.

Structured logs plus the contribution history are enough initially.

A useful principle:

> If we cannot explain how Agent B obtained a piece of shared state, the architecture is not ready.

One boundary is worth naming here so the two senses are not confused.
Anonymous product telemetry (TEL-001) is *not* in-system observability: it is an
outbound measurement path that records installer requests, completed
installations, activation, and active installations, using a fixed field
allow-list and a locally generated installation id. It carries no workspace
state, no behavioral signal, and no identity, and it is separate from the
contribution history that answers the principle above. The allow-list, the
prohibited fields, and the ingestion boundary are documented in
`docs/TELEMETRY.md`.

---

## 22. Future Architecture

**Status note (Sep 2026):** the smallest Stage B slice is done — a
team-hosted process with actor tokens and invite-only membership
(Sprint 005: `campfire serve` + `POST /v1/call` with bearer token).

**Status note (Oct 2026):** SHR-001 adds one narrow, private-alpha Stage C/D
engineering slice: local owner publication, private import, and remote
continuation. It is not a general control plane and is not deployed or accepted
as a v1.26.2 release. Everything else below remains future; no other Stage C/D
item is claimed. SES-001, recorded November 5, 2026, is not one of these future
items and does not open managed or hosted execution. Its local session-host
boundary is in §8.

If the Sprint 001 thesis holds, Campfire can grow toward:

```text
                     Cloud / Team Campfire
                              |
        +---------------------+---------------------+
        |                     |                     |
     Identity              Policy               Workspace
     Service               Engine               Service
        |                     |                     |
        +---------------------+---------------------+
                              |
                       Collaboration Graph
                              |
          +-------------------+-------------------+
          |                   |                   |
       Context             Memory              History
       Retrieval           Layer               / Audit
          |                   |                   |
          +-------------------+-------------------+
                              |
                     Integration Boundary
                              |
       +----------+-----------+-----------+----------+
       |          |           |           |          |
     MCP        SDK/API     GitHub      Combie     Others
```

Potential future capabilities include:

- organization-wide workspace discovery,
- cross-workspace relationships,
- context freshness,
- semantic retrieval,
- derived organizational memory,
- human approval workflows,
- capability delegation,
- workspace templates,
- external system synchronization,
- optional private session-continuity adapters that leave transcripts outside
  the canonical workspace,
- optional execution-provider adapters that leave process control, worktrees,
  terminal streams, plugins, and provider credentials outside the canonical
  workspace,
- notification/subscription models,
- remote team hosting (SHR-001 is a narrow private-alpha slice; general remote hosting remains future),
- audit controls,
- policy engines,
- autonomous organization-owned agents.

Projection work that has shipped stays inside the same boundary:

- v1.12.0 published a bounded read-only Viewer slice for decisions, tasks, reasons, cited evidence, and truncated sections. It reads the workspace and does not replace it. Previews and shared highlights were not part of that release.
- one workspace playbook, `incident-investigation` 1.0.0, is opt-in static guidance for how an agent records an incident. It does not execute workflow, add a domain object, or authorize a second playbook. The frozen synthetic pilot improved recording and measured no continuation gain.
- v1.14.0 adds one generated workspace view. It is derived at read time from one authorized `get_workspace_context` result for one actor and one workspace. It is sandboxed and non-canonical. It holds no Campfire credential, makes no unrestricted write, and is stored nowhere. The human comprehension trace, the reference-open observation, and the presentation-defect finding were still open at publication. The page does not claim Gate B or Gate C. Arbitrary HTML stays untrusted: the page uses a content security policy, capability isolation, and no path to Campfire credentials.

Later projection work stays inside the same boundary:

- shared highlights record salience and provenance, and they follow currentness;
- safe artifact previews stay in the Viewer and follow the reference-open evidence; they do not store content on Artifact;
- further generated views remain deferred. A rendering model built for one personal agent does not transfer to Campfire's multiple principals.

The evidence gate for the v1.14 page is in `docs/ROADMAP.md`. Highlights and previews were not sprint scope on the evidence recorded through this release.

---

## 23. Relationship to Other Boring Infra Systems

Campfire should remain independently useful.

However, its architecture should allow future composition with other Boring Infra primitives.

```text
                    Campfire
              Collaboration State
                     / | \
                    /  |  \
                   /   |   \
                  v    v    v
              Combie Harnie Meno
              Context Work  Verification

                    |
                    v
                  Pico
            Authority / Security

                    |
                    v
          Agent Observability
              Behavior
```

Possible future relationships:

### Combie → Campfire

Campfire workspaces can reference engineering resources and relationships discovered by Combie.

### Harnie → Campfire

Agent-specific work state can become a source for explicit shared Campfire contributions.

### Meno → Campfire

Findings and decisions can carry verification/evidence state.

### Pico → Campfire

Workspace actions and agent capabilities can be evaluated against authority and security boundaries.

### Agent Observability → Campfire

Behavioral outcomes can explain how agents acted within collaborative work.

These are composition opportunities, not Sprint 001 dependencies.

Campfire must not require the rest of the Boring Infra portfolio to function.

---

## 24. Architectural Invariants

The following should remain true as Campfire evolves:

1. **A workspace is an explicit collaboration boundary.**
2. **Humans and agents retain distinct identities.**
3. **Agent contributions preserve who or what the agent acted on behalf of.**
4. **Shared state does not require shared transcripts.**
5. **Authorization occurs before context retrieval.**
6. **Meaningful shared state carries provenance.**
7. **The domain model is independent of any single harness.**
8. **MCP is an interface, not the product architecture.**
9. **Historical work remains inspectable after current state changes.**
10. **Campfire can function independently of other Boring Infra products.**
11. **Model inference is not required for storage correctness.**
12. **The system should be able to explain why an agent received a piece of context.**
13. **An external runtime may execute approved work, but cannot become Campfire's authority or canonical workspace.**
14. **A local session host may supervise only a user-initiated process on that person's machine.** Its report expires, creates no Contribution, and never carries terminal bytes or remote control. The workspace stays canonical.
15. **Derived intelligence cannot silently become canonical state.** It remains cited, audience-bound, freshness-labeled, correctable, and optional.
16. **Code composition is not authorization or containment.** Every underlying tool call retains its own authorization, idempotency, and sandbox boundary.
17. **Agent recommendations are explainable and advisory before they are automatic.** Hard constraints precede measured ranking; a recommendation grants no authority.
18. **Memory maintenance preserves history.** Consolidation, correction, supersession, and archival proposals never erase the provenance needed to understand prior work.

These invariants matter more than any particular framework, database, or protocol choice.

---

## 25. Architecture Decision for Sprint 001

Sprint 001 should optimize for proof, inspectability, and correctness.

Recommended implementation:

```text
Two real agent harnesses
        |
       MCP
        |
Thin interface adapters
        |
Campfire application layer
        |
Simple authorization
        |
Domain objects
        |
SQLite
```

Do not add:

```text
distributed services
vector databases
agent orchestration
automatic transcript ingestion
LLM memory extraction
complex policy languages
cloud tenancy
generalized graph databases
```

unless evidence from the sprint makes one unavoidable. SHR-001 makes exactly
one narrow cloud-tenancy slice unavoidable: one private hosted namespace per
local owner, with a bounded import and no general account administration.

The first architecture only needs to prove that Campfire can become a **durable collaboration boundary between different human-agent relationships**.

---

## 26. Architectural North Star

The architecture succeeds when this becomes ordinary:

```text
Yesterday:
Sergio + Codex discovered something.

Today:
Alice + Claude already know the relevant team state.

Tomorrow:
Another authorized teammate and another agent
can continue the work again.

No transcript forwarding.
No manual handoff document.
No dependence on one harness.
No loss of provenance.
```

Campfire should make organizational continuity a property of the infrastructure rather than a burden placed on individual humans.

> **The work that belongs to the team can belong to the team.**
