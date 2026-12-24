# Campfire

**The workspace for builders.**

Campfire is a collaborative workspace for humans and AI agents. It gives teams a
shared place to keep work visible, continuous, and across the people and agents
who build it.

Campfire's central thesis is **N:M collaboration**: multiple humans, each
working alongside multiple agents, collaborating around the same work. A
workspace is not a one-to-one agent session — it is a shared environment where
Sergio and Codex, Alice and Claude Code, Marcus and OpenCode can all participate
in the same goal, see the same findings and decisions, and continue the work
when someone steps away.

> **Invite a teammate. Their agent can join the work already in progress —
> without a transcript transfer, without a manual handoff, and without
> standardizing on one agent vendor.**

## About this repository

## About this repository

This is Campfire's public release mirror. Development happens in a private canonical repository, and each release is exported here as a reviewed source snapshot. Public Git history therefore records what Campfire shipped, not every intermediate development commit.

Git is excellent at recording changes to code. Agent-native development also depends on why work changed: the goal, alternatives, findings, failures, decisions, evidence, produced artifacts, and verification. Campfire is evolving to preserve that richer record as structured, authorized work state. Each public snapshot includes a concise [release context](RELEASE_CONTEXT.md), without private transcripts or internal workspace data.

## Set up with your agent

Tell your coding agent:

```text
Set up Campfire for me: read and follow https://boringinfra.company/campfire/setup.md
```

It installs Campfire and connects itself (Codex, Claude Code or OpenCode). You
give it your name, then restart the agent and approve Campfire's tools.

## Install

The curl and Homebrew installs require Node.js 22 or newer. Nix provides Node.js 22.

```bash
curl -fsSL https://boringinfra.company/campfire/install.sh | sh
campfire
```

Interactive `campfire` records the local human on first run, opens the
terminal work shell, starts the local API, and connects installed Codex or
OpenCode unless skipped. `campfire up` is the headless listener for scripts,
agents, and hosted profiles, not a second way to open the shell. `campfire
dashboard` is not a command. On a later non-interactive run, `campfire` prints
status. The agent creates the workspace and goal when work begins. Past
private sessions are not imported.

Homebrew and Nix install the same checksummed GitHub Release archives. Homebrew uses its keg-only Node.js 22. Nix wraps Node.js 22 into the install. Neither sends install telemetry or starts a service.

```bash
brew install boringinfraco/campfire/campfire
nix profile install github:BoringInfraCo/Campfire
```

Bun can run the installer. It downloads that same archive. The `campfire` command still runs on Node.js 22, and this command does not install Node.js.

```bash
bun https://raw.githubusercontent.com/BoringInfraCo/Campfire/main/public/campfire/install.mjs
```

`onboard` remains the explicit, non-interactive setup path. Its JSON credential
receipt requires `--json` or `--output json`. `campfire seed --reset` loads a
deterministic demo fixture; it is not how a new operator creates a workspace.

After the release and Worker deployment, install from the versioned URL or the
latest published release:

```bash
curl -fsSL https://boringinfra.company/campfire/v1.38.0/install.sh | sh -s -- --version 1.38.0
curl -fsSL https://boringinfra.company/campfire/install.sh | sh
```

### Join a teammate's workspace

Preview a private invitation link, then accept it with your name and agent:

```bash
campfire join --invitation-link '<link>'
campfire join --invitation-link '<link>' --accept --human-name "Alice" --harness opencode
```

If you already have a Campfire profile, joining preserves it and selects a
separate profile for the new workspace. Run `campfire profiles` to list and
switch profiles. Existing agent connections remain separate; if Campfire prints
a named connection, reload the agent and select it for the new workspace.

### Generated workspace view

`campfire view` links to one derived page for the selected workspace. The loopback server renders it from the authorized orientation read. The page is not stored, holds no credential, and is sandboxed so contributed text cannot call Campfire. The human comprehension trace and the reference-open observation remain open. This page does not establish Gate B or Gate C.

### Shared Work Home (read-only Viewer)

v1.17 adds two perspectives to the local actor-bound Viewer. **My work** leads
with what needs the caller, then tasks assigned to the caller or their
participating owned agents. **Team work** leads with team attention, then
participants and their agents with tasks grouped by recorded assignee,
including unassigned and ownership-unknown cases. Both project the same
authorized orientation read, show per-slice completeness, label proposed,
accepted, needs-review, and historical decisions, and render artifact
references as inert stored text. The perspectives are navigation over shared
records, not privacy modes; the page does not infer agent presence or fetch
references. Published under a founder override for real-user testing: no
human comprehension evidence has been recorded yet, and Gate B, Gate C, and
Gate E remain unmeasured. See `CHANGELOG.md`.

### Experimental incident playbook

The v1.13 playbook is disabled by default. To inspect its versioned,
read-only guidance in the CLI, run:

```bash
CAMPFIRE_PLAYBOOK=1 campfire playbook incident-investigation --output json
```

`campfire mcp --with-playbook` adds the same definition as the `get_playbook`
tool for that MCP session. Reading it does not change a workspace or run a
workflow. The synthetic pilot and its limits are summarized in
`CHANGELOG.md`.

### Capability discovery and read recipes

v1.25 adds a bounded, deterministic description of the installed interface and
two static read recipes:

```bash
campfire capabilities --search "blocked work" --output json
campfire capabilities --recipe continue-blocked-work --output json
campfire capabilities --recipe review-decision-basis --output human
```

MCP exposes the read-only `discover_capabilities` and `get_read_recipe` tools.
The unqualified `campfire capabilities --output json` manifest and its
version-1 envelope are unchanged.

A search result names a candidate operation; it is not a verified plan, an
authorization result, or a grant. Search opens no workspace store and exposes
no workspace name, id, row count, membership verdict, token, secret, or
credential receipt. A recipe is a sequence of references to existing
authorized reads, not a server transaction: the client supplies workspace ids
and cursors from prior authorized results, and the invoked read enforces
authorization. Recipes do not write, run code, or store workspace data. Both
targeted harness smoke runs used discovery and the recipes and named the
required ids; automatic adoption and improved continuation remain unproven,
and the human comparison is NOT OBSERVED. See `CHANGELOG.md`.

### Memory health review prompts

```bash
campfire memory-health [workspaceId] [--workspace <id>] [--reason <code>] [--limit <1..100>] [--cursor <opaque>] [--output auto|human|json]
```

`campfire memory-health` and the MCP tool `get_memory_health` list a bounded,
paged set of workspace records that need review, with the reason and source
facts for each. There are four fixed cue types: an unknown action outcome, an
accepted decision whose basis is under review, a current finding with
contradicting evidence, and a blocked task with missing context. It is
read-only, uses the caller's authorization, calls no model and no network, and
stores nothing. Cues are review prompts, not corrections, and it does not find
everything stale or contradictory. It works against local SQLite, local HTTP,
and local MCP. A hosted Worker that predates this release may return the generic
`Unknown method` error until upgraded (expected, not observed).

### Action proposals and verification follow-up

v1.26 adds one bounded action proposal: an authorized agent or human can propose
retrying the failed jobs of a configured GitHub Actions verification workflow,
and a human workspace owner can approve that exact intent. The commands are:

```bash
campfire actions propose --workspace <id> --input ./proposal.json
campfire actions approve <proposalId> --workspace <id> --revision <n> \
  --digest <sha256> --request-key <key>
campfire actions reserve <proposalId> --workspace <id> --revision <n> \
  --digest <sha256> --request-key <key>
campfire actions receipt <proposalId> --workspace <id> --input ./receipt.json
campfire actions inspect <proposalId> --workspace <id> --output json
campfire actions list --workspace <id> --output json
campfire actions receipts <proposalId> --workspace <id> --output json
```

`reject` and `cancel` are also available. Approve, reject, and cancel are
human-only CLI actions; an agent token cannot approve, including through direct
`/v1/call`. MCP exposes only `propose_action`, `reserve_action_execution`,
`record_action_outcome`, `get_action_proposal`, `list_action_proposals`, and
`list_action_receipts` — there is no MCP approval or cancellation tool.

An approved proposal has exactly one dispatch reservation for one provider
target and attempt. The external client verifies the target, uses its own GitHub
credential, and records accepted, definite failure before submission, or
unknown. **Campfire stores no GitHub credential and calls no GitHub API.** A
submission receipt is not proof the tests passed, a lost response is never
retried automatically, and a failed or cancelled run is never reported as
success.

Completion evidence arrives through the operator-configured signed ingress
`POST /v1/integrations/github/:sourceId`, which is disabled unless one complete
source binding is set. It verifies the raw-body HMAC signature, correlates a
signed `workflow_run` event to one reserved proposal, and creates one cited
Finding and one Artifact reference atomically. Campfire logs no request bodies
and stores no provider payload.

The result is bounded: **CONDITIONAL GO — engineering candidate.** D1–D9 pass
on the recorded candidate, including 19 frozen fixture checks and a 391-file
audited public export, but the live Codex and OpenCode paths are **NOT
OBSERVED**, the real-provider round trip is **NOT AUTHORIZED**, and Step 0 was
captured with partial product code already uncommitted. This release claims no provider interoperability, live
cross-harness continuation, human demand, or usefulness. See `CHANGELOG.md` and
`docs/OPERATOR.md`.

### Experimental Recall and handoff packet

v1.16 adds bounded search of one authorized workspace and a local packet for
one named authorized recipient. The commands are explicit:

```bash
campfire recall <workspaceId> --query "authentication" --output json
campfire handoff-packet <workspaceId> --query "authentication" \
  --recipient-type human --recipient <actorId> --out ./handoff.json
```

MCP exposes the read-only `recall_workspace` tool. The packet command writes a
private local JSON file; Campfire does not send it or make it an authority to
act. Check decision lifecycle, recorded replacements, and completeness before
using a recalled rule. A query-matched decision set does not select an
operative decision for the whole workspace. This feature is published for
real-user testing under a founder override: three frozen synthetic pilots
remain NO-GO, and ordinary-work value is unmeasured. See `CHANGELOG.md`.

### Publish and share a local workspace (v1.26.2 controlled Cloud alpha candidate)

A local owner can publish one existing local workspace to a hosted Campfire
endpoint and continue from another Mac after the source goes offline:

```bash
campfire publish --url https://campfire.example.com --dry-run
campfire publish --url https://campfire.example.com \
  --rehearsal-code "$CAMPFIRE_PUBLICATION_REHEARSAL_CODE"
campfire publish-status
campfire publish-recover   # only when the owner credential must be replaced
```

The hosted endpoint must already run migration `0010` and have
`CAMPFIRE_PUBLICATION_ALPHA=1` plus the rehearsal admission hash. The alpha flag
alone is closed. Cloud sharing is a controlled alpha: an admitted owner
publishes, and an invited recipient previews, accepts, or declines the
invitation link in the installed CLI. There is no browser click-to-accept
surface and no open Cloud signup. The local database is retained as a read-only
backup after cutover; credentials are never printed. See `docs/OPERATOR.md`.

## Build and verify

```bash
npm ci
npm run typecheck
npm run build
npm test
```

Campfire remains `private: true` in `package.json` and is not published to npm. Distribution uses the install script, the Homebrew tap, and the Nix flake. All three install checksummed GitHub Release archives.

## Telemetry

Campfire sends four anonymous events so it can tell whether it is being installed, activated, and used again: `install_requested`, `install_completed`, `activated`, and `active`. A payload contains a random installation id generated locally plus the Campfire version, OS, architecture, install method, and surface — no prompts, messages, code, diffs, file paths, repository, branch, workspace, or team names, no identity, and no credentials. The field list is enforced in code rather than by policy: every payload is built from a fixed allow-list and the endpoint rejects any undocumented field. Run `campfire telemetry status`, `campfire telemetry disable`, or set `CAMPFIRE_TELEMETRY=0` for one invocation. See [docs/TELEMETRY.md](docs/TELEMETRY.md) for the complete disclosure, and [docs/OPERATOR.md](docs/OPERATOR.md) for hosting the Analytics Engine dataset.

## Contributing

Campfire currently benefits most from concrete problems, use cases, constraints, evidence, interoperability reports, and desired behavior. Please read [CONTRIBUTING.md](CONTRIBUTING.md) before proposing implementation work. Report security issues privately as described in [SECURITY.md](SECURITY.md).

## License

Apache-2.0. See [LICENSE](LICENSE).
