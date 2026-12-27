/**
 * Typed CLI command catalog (CLI-001).
 *
 * This is the single source for command recognition, primary vs advanced help
 * grouping, usage text, mutability classification, workspace-scoping metadata,
 * supported output modes, and the `campfire capabilities` manifest. Dispatch
 * paths live in `src/cli/index.ts`; tests fail when the catalog and dispatch
 * map diverge. The catalog never holds business logic.
 */
import { playbookEnabled } from "../playbooks/index.js";

export const CLI_COMMAND_NAMES = [
  "setup",
  "onboard",
  "connect",
  "doctor",
  "handoff",
  "start",
  "update",
  "status",
  "agents",
  "decisions",
  "context",
  "catch-up",
  "recall",
  "memory-health",
  "attention",
  "needs-you",
  "handoff-packet",
  "findings",
  "tasks",
  "artifacts",
  "actions",
  "github",
  "changes",
  "inspect",
  "capabilities",
  "playbook",
  "bridge",
  "whoami",
  "list",
  "show",
  "activity",
  "preflight",
  "create-workspace",
  "update-workspace",
  "create-goal",
  "update-goal",
  "add-finding",
  "correct-finding",
  "withdraw-finding",
  "cite-evidence",
  "uncite-evidence",
  "add-decision",
  "cite-basis",
  "uncite-basis",
  "accept-decision",
  "retire-decision",
  "create-task",
  "update-task",
  "add-artifact",
  "create-human",
  "create-agent",
  "issue-token",
  "revoke-token",
  "invite",
  "invite-teammate",
  "publish",
  "publish-status",
  "publish-recover",
  "invitations",
  "revoke-invitation",
  "join",
  "profiles",
  "serve",
  "view",
  "intent",
  "mcp",
  "init",
  "bootstrap",
  "seed",
  "telemetry",
  "help",
] as const;

export type CliCommand = (typeof CLI_COMMAND_NAMES)[number];

export const CLI_GROUPS = ["start", "workspace", "recover", "discover", "admin"] as const;
export type CliGroup = (typeof CLI_GROUPS)[number];

export type CliOutputMode = "auto" | "human" | "json";

export const CLI_OUTPUT_MODES = ["auto", "human", "json"] as const;

export interface CliCommandSpec {
  readonly name: CliCommand;
  readonly group: CliGroup;
  /** One sentence for the help menu and the capabilities manifest. */
  readonly description: string;
  readonly usage: string;
  /** True when the command can change Campfire state. */
  readonly mutates: boolean;
  /** True when the command operates on one authorized workspace. */
  readonly workspaceScoped: boolean;
  /**
   * Modes the command accepts. Every command accepts `auto`. JSON-only data
   * commands omit `human`; protocol commands own stdout and ignore output flags.
   */
  readonly outputModes: readonly CliOutputMode[];
  /** True for commands that own stdout (help text, MCP JSON-RPC, long-running servers). */
  readonly protocol: boolean;
  /** True when the command always prints JSON, even under `auto`. */
  readonly alwaysJson: boolean;
  /**
   * True when a successful result can carry a one-time credential. Under
   * `auto` these commands stay human so a pipe cannot silently capture a
   * token; the credential receipt requires explicit JSON (CLI-001).
   */
  readonly credentials: boolean;
  readonly variants?: readonly { selector: string; usage: string; mutates: boolean; outputModes: readonly CliOutputMode[] }[];
  readonly related?: readonly CliCommand[];
  readonly notes?: readonly string[];
}

const DUAL = ["auto", "human", "json"] as const;
const JSON_ONLY = ["auto", "json"] as const;
const PROTOCOL = ["auto"] as const;

function spec(
  name: CliCommand,
  group: CliGroup,
  description: string,
  usage: string,
  options: Pick<CliCommandSpec, "mutates" | "workspaceScoped"> & {
    outputModes?: readonly CliOutputMode[];
    protocol?: boolean;
    alwaysJson?: boolean;
    credentials?: boolean;
    variants?: CliCommandSpec["variants"];
    related?: readonly CliCommand[];
    notes?: readonly string[];
  },
): CliCommandSpec {
  const outputModes = options.outputModes ?? DUAL;
  return {
    name,
    group,
    description,
    usage,
    mutates: options.mutates,
    workspaceScoped: options.workspaceScoped,
    outputModes,
    protocol: options.protocol ?? false,
    alwaysJson: options.alwaysJson ?? (outputModes.length === 2 && !outputModes.includes("human")),
    credentials: options.credentials ?? false,
    ...(options.variants === undefined ? {} : { variants: options.variants }),
    ...(options.related === undefined ? {} : { related: options.related }),
    ...(options.notes === undefined ? {} : { notes: options.notes }),
  };
}

const READ = { mutates: false } as const;
const WRITE = { mutates: true } as const;

export const CLI_CATALOG: Record<CliCommand, CliCommandSpec> = {
  profiles: spec("profiles", "start", "List or switch saved local Campfire profiles.", "campfire profiles [list|use <profileId>]", { ...WRITE, workspaceScoped: false, notes: [
    "Joining another workspace preserves the original profile. Use 'campfire profiles' to see available profiles and 'campfire profiles use <profileId>' to switch.",
  ] }),
  "invite-teammate": spec("invite-teammate", "start", "Create a private invitation link for a new teammate.", "campfire invite-teammate <workspaceId> [--out <private-file>] [--request-id <id>] [--confirm-host] [--rehearsal-code <code>] [--no-connect] [--allow-loopback]", { ...WRITE, workspaceScoped: true, related: ["publish", "join", "invitations", "revoke-invitation"], notes: [
    "The server sets expiry to exactly 30 minutes after issuance. --hours and --expires-in-hours are no longer supported.",
    "At 5 active unused invitations the server refuses another. Run campfire invitations --workspace <workspaceId>, then campfire revoke-invitation <invitationId> --workspace <workspaceId>.",
    "Each run sends a fresh request id. If a response was lost, rerunning with a new id is safe; rerunning with the same --request-id is refused with InvitationAlreadyIssued (the link is never stored and cannot be shown again): revoke that invitation, then issue a new one.",
    "Joining adds a member, not an owner. Any stronger authority needs a separate explicit action.",
    "Owner-only: authorizes one new human to join an already reachable workspace with bounded agent identities.",
    "A local-only workspace is hosted only after --confirm-host or an accepted prompt. That moves structured records, not private chat transcripts, keeps the local database as a recoverable backup, and freezes local writes during finalization so only one copy stays writable.",
    "Missing confirmation uploads nothing and issues no link. A workspace that is already hosted is invited directly and is not published again.",
    "Supplying --url alone does not publish a local workspace. The default hosted origin is used only after confirmation.",
    "The owner receives one private link. Its capability is in the URL fragment and is not printed by campfire status.",
    "The recipient previews the workspace and inviter, then explicitly accepts or declines. Decline creates no membership.",
    "--out writes the same capability to a mode-0600 file for compatibility. The file is not required.",
    "A display name is not a verified email or an account identity.",
    "Campfire sends no message. Share the link yourself. An invitation id alone is not enough to join.",
    "--allow-loopback is same-machine-only: it is for isolated developer tests, never for another machine.",
  ] }),
  publish: spec(
    "publish",
    "start",
    "Publish the selected local workspace to a hosted Campfire endpoint.",
    "campfire publish --url <https-endpoint> [--workspace <id>] [--rehearsal-code <code>] [--dry-run] [--no-connect] [--allow-loopback] [--output auto|human|json]",
    { ...WRITE, workspaceScoped: true, credentials: false, related: ["invite-teammate", "publish-status", "publish-recover", "connect"], notes: [
      "Owner-only: the local human owner initiates publication; an agent session cannot grant hosted ownership.",
      "A hosted rehearsal requires the operator-held rehearsal admission code. The alpha flag alone is closed.",
      "Preflight shows the destination, workspace, counts, and unsupported state before any write.",
      "Freezes supported local writes during finalization and keeps the local database as a backup.",
      "Mints fresh endpoint-bound owner and agent tokens. Local bearer tokens are never transferred.",
      "The hosted import is one atomic request: same request and digest is idempotent; changed content conflicts.",
      "On success the local profile becomes a remote profile and the private receipt is written mode 0600.",
      "Does not configure DNS, TLS, tunnels, Cloudflare, D1, or a second Campfire profile.",
    ] },
  ),
  "publish-status": spec(
    "publish-status",
    "recover",
    "Show the private publication receipt without contacting the hosted service.",
    "campfire publish-status [--output auto|human|json]",
    { ...READ, workspaceScoped: false, related: ["publish", "publish-recover"], notes: [
      "Reads the last local publication state. Never prints credentials.",
      "States are not_started, staged, committed, verified, and cut_over.",
    ] },
  ),
  "publish-recover": spec(
    "publish-recover",
    "recover",
    "Replace the hosted publication owner credential using the saved recovery secret.",
    "campfire publish-recover [--rehearsal-code <code>] [--output auto|human|json]",
    { ...WRITE, workspaceScoped: false, related: ["publish", "publish-status"], notes: [
      "Requires the private publication receipt and its recovery secret; never prints a token.",
      "Revokes the previous hosted owner token and stores the replacement privately.",
      "Does not reimport the workspace or create a second hosted workspace.",
    ] },
  ),
  invitations: spec("invitations", "recover", "List active unused teammate invitations (ids and expiry only; never secrets).", "campfire invitations --workspace <workspaceId> [--allow-loopback] [--output auto|human|json]", { ...READ, workspaceScoped: true, related: ["invite-teammate", "revoke-invitation"], notes: [
    "Owner-only. Shows invitation ids and expiry for unexpired, unused, unrevoked invitations. The private link cannot be recovered here.",
    "Revoke one with campfire revoke-invitation <invitationId> --workspace <workspaceId> to free a slot (limit 5 active).",
  ] }),
  "revoke-invitation": spec("revoke-invitation", "recover", "Revoke an enrollment invitation without removing existing members.", "campfire revoke-invitation <invitationId> --workspace <workspaceId>", { ...WRITE, workspaceScoped: true, notes: [
    "Cancels an unclaimed invitation, or stops receipt replay for a consumed one.",
    "It does not remove already enrolled humans, agents, credentials, or membership. It is not offboarding.",
  ] }),
  setup: spec(
    "setup",
    "start",
    "Print the agent-readable setup contract without creating state.",
    "campfire setup [--output auto|human|json]",
    { ...READ, workspaceScoped: false, notes: [
      "Agent-readable setup contract. Creates no state and prints no credential.",
      "With --apply --harness codex|claude-code|opencode [--human-name <name>] [--workspace-name <name> --goal <title>] [--config <path>] [--mcp-command <path>] it sets up that one harness and can be run again.",
      "Human --apply output is a step tree. JSON stays the setup report.",
      "On a human terminal, setup --apply can ask which harness to connect when --harness is omitted.",
      "Human credential: operator CLI / administration.",
      "Agent credential: exactly one harness process (CAMPFIRE_TOKEN).",
      "Handoff: no credential.",
    ] },
  ),
  onboard: spec(
    "onboard",
    "start",
    "Scripted alternative to the interactive first run: one human, one agent they own, one workspace, and one goal.",
    "campfire onboard --human-name <name> --agent-name <name> --harness <name> --workspace-name <name> --goal <title> [--output auto|human|json]",
    { ...WRITE, workspaceScoped: false, credentials: true, related: ["start", "connect"], notes: [
      "Scripted alternative to the interactive first run: one human, one agent they own, one workspace, and one goal.",
      "Does not start the server or register an agent session.",
      "Credential-bearing: without --json or --output json this always renders",
      "the token-free human receipt, even when piped, so a pipe cannot capture tokens.",
      "Human-mode stores credentials locally and does not reprint tokens.",
      "--output json prints each one-time token once, then never again.",
      "A second run refuses when a human or workspace already exists.",
      "Then use create-human, create-agent, create-workspace, create-goal, invite, and join.",
      "There is no reset flag. seed --reset is the demo fixture, not a new operator workspace.",
    ] },
  ),
  connect: spec(
    "connect",
    "start",
    "Write the Campfire MCP connection block for one installed harness.",
    "campfire connect --harness codex|claude-code|opencode [--config <path>] [--url <url>] [--token <agent-token>] [--workspace <id>] [--mcp-command <path>] [--output auto|human|json]",
    { ...WRITE, workspaceScoped: false, related: ["start", "doctor"], notes: [
      "Writes only that harness's Campfire MCP block. Unrelated settings stay in place.",
      "On a human terminal, omitting --harness asks which harness to connect.",
      "After onboard, --token / --config / --workspace can come from the local profile.",
      "The agent token is stored in the config file and is not printed.",
      "Reload the harness or start a fresh process. Approval may be required.",
    ] },
  ),
  doctor: spec(
    "doctor",
    "recover",
    "Diagnose whether an agent can read a workspace; read-only.",
    "campfire doctor <workspaceId> --harness <name> [--session <sessionId>] [--token <agent-token>] [--output auto|human|json]",
    { ...READ, workspaceScoped: true, related: ["handoff", "status"], notes: [
      "Read-only setup diagnosis. Does not register a session or search for one.",
      "Hosted doctor needs the id from register_agent_session via --session or CAMPFIRE_SESSION_ID (--session wins).",
      "Human output is a check tree and keeps the nextAction token plus a copy-pasteable command.",
      "--output json keeps the stable nextAction token. Do not put the session id or tokens in a handoff.",
    ] },
  ),
  handoff: spec(
    "handoff",
    "recover",
    "Print a non-secret Viewer handoff receipt.",
    "campfire handoff <workspaceId> --harness <name> --viewer-url <loopback-url> [--token <agent-token>] [--output auto|human|json]",
    { ...READ, workspaceScoped: true, related: ["doctor", "view"], notes: [
      "Non-secret Viewer receipt: workspace, goal, names, readiness, loopback URL.",
      "The Viewer URL must stay on loopback. The browser never receives a token.",
      "Fails when doctor is not ready; use the printed next command.",
    ] },
  ),
  start: spec(
    "start",
    "start",
    "Keep the local API listening without the terminal shell.",
    "campfire start [--no-connect] [--no-open] [--host <host>] [--port 9414] [--viewer-port 9415] [--harness <name>] [--config <path>] [--mcp-command <path>] [--theme <name>] [--output auto|human|json]",
    { ...WRITE, workspaceScoped: false, related: ["status", "connect"], notes: [
      "The canonical command is campfire start. campfire up is an alias.",
      "Bare campfire records the human once and then prints the overview. This command is the listener.",
      "An agent session starts this listener when nothing is listening.",
      "It prepares a Campfire MCP config for each detected Codex or OpenCode unless --no-connect is set.",
      "It opens the loopback Viewer unless --no-open is set. It does not import past sessions.",
      "Session registration stays an explicit agent step.",
    ] },
  ),
  update: spec(
    "update",
    "start",
    "Review and install a newer published stable Campfire release.",
    "campfire update [--check] [--output auto|human|json]",
    { ...WRITE, workspaceScoped: false, related: ["start"], notes: [
      "The canonical command is campfire update. campfire /update is an alias.",
      "In the dashboard, /update then Return reviews the same update. Other / text still filters.",
      "campfire update --check is read-only. A noninteractive campfire update does not prompt or install.",
      "Nothing is downloaded before an explicit yes. The confirmed version stays pinned.",
      "Direct installs verify the published SHA-256. Homebrew and Nix print their upgrade command and are not overwritten.",
      "A service this process did not start is not killed. The report says restart required until that service reports the new version.",
      "A remote profile does not restart the hosted Worker. Profile, workspace, credentials, and contributions stay in place.",
    ] },
  ),
  status: spec(
    "status",
    "workspace",
    "Show the live authorized workspace overview.",
    "campfire status [workspace] [--output auto|human|json]",
    { ...READ, workspaceScoped: true, related: ["agents", "decisions", "changes", "inspect"], notes: [
      "Retrieves the authorized WorkspaceContext; the local profile selects a workspace but is never the source of truth.",
      "Includes goal, work counts, decision counts, attention items, and the newest contribution cursor.",
      "A profile with a human but no workspace returns awaiting_workspace.",
    ] },
  ),
  agents: spec(
    "agents",
    "workspace",
    "List the workspace's recorded agent participants.",
    "campfire agents [workspace] [--output auto|human|json]",
    { ...READ, workspaceScoped: true, related: ["status", "inspect"], notes: [
      "Static participant facts only: id, name, role, harness, human owner, joined timestamp.",
      "Never a presence label. An unended session is not proof that an agent is live.",
    ] },
  ),
  decisions: spec(
    "decisions",
    "workspace",
    "List proposed, accepted, and superseded decisions.",
    "campfire decisions [workspace] [--status proposed|accepted|superseded] [--limit <n>] [--cursor <opaque>] [--output auto|human|json]",
    { ...READ, workspaceScoped: true, related: ["status", "inspect", "context"], notes: [
      "Read projection over the existing decision lifecycle. No new approval model.",
      "Acceptance remains a Campfire lifecycle transition, not permission for an external action.",
      "Default page size is 100. The result includes total, returned, truncated, and nextCursor.",
    ] },
  ),
  context: spec(
    "context",
    "workspace",
    "Show the bounded orientation projection for a workspace.",
    "campfire context [workspace] [--since <contributionId>] [--output auto|human|json]",
    { ...READ, workspaceScoped: true, related: ["catch-up", "findings", "tasks", "artifacts", "decisions"], notes: [
      "Bounded orientation. Truncated slices report how many rows were returned.",
      "Does not accept --full. Drill down with findings, tasks, artifacts, decisions, and catch-up.",
    ] },
  ),
  "catch-up": spec(
    "catch-up",
    "workspace",
    "Read bounded changes after an orientation cursor.",
    "campfire catch-up [workspace] --after <opaque cursor> [--limit <n>] [--output auto|human|json]",
    { ...READ, workspaceScoped: true, related: ["context", "changes"], notes: [
      "Requires the opaque cursor from context or a previous catch-up.",
      "The result is bounded. A later cursor continues the same stream.",
    ] },
  ),
  recall: spec(
    "recall",
    "workspace",
    "Return a bounded read of one workspace.",
    "campfire recall <workspaceId> --query <text> [--limit <n>] [--cursor <opaque>] [--output auto|human|json]",
    { ...READ, workspaceScoped: true, credentials: false, related: ["context", "catch-up", "handoff-packet"], notes: [
      "Authorize before search. The default limit is 20 and the maximum is 50.",
      "Sections report total, returned, truncated, and nextCursor.",
      "Historical text stays historical. There are no embeddings.",
      "Does not write a contribution.",
    ] },
  ),
  "memory-health": spec(
    "memory-health",
    "workspace",
    "List deterministic memory-health cues for one workspace.",
    "campfire memory-health [workspaceId] [--workspace <workspaceId>] [--reason <reasonCode>] [--limit <1..100>] [--cursor <opaque>] [--output auto|human|json]",
    { ...READ, workspaceScoped: true, related: ["context", "recall", "catch-up"], notes: [
      "Reasons: action_outcome_unknown, accepted_decision_needs_review, current_finding_has_contradicting_evidence, blocked_task_missing_context.",
      "The default limit is 25 and the maximum is 100. Coverage reports total, returned, and truncated; pass nextCursor to continue.",
      "A stale cursor returns Conflict; restart without --cursor.",
      "Read-only. It does not repair, write a contribution, or search another workspace.",
    ] },
  ),
  attention: spec(
    "attention",
    "workspace",
    "List deterministic attention cues for one workspace.",
    "campfire attention [workspaceId] [--workspace <workspaceId>] [--limit <1..100>] [--cursor <opaque>] [--since <cursor>] [--output auto|human|json]",
    { ...READ, workspaceScoped: true, related: ["context", "catch-up", "memory-health"], notes: [
      "The default limit is 25 and the maximum is 100. A limit above 100 is rejected, not clamped.",
      "Coverage reports per-reason truncation; pass nextCursor to continue.",
      "--since is a contribution cursor for catch-up, distinct from --cursor.",
      "A stale cursor returns Conflict; restart without --cursor.",
      "Read-only. It does not write a contribution or search another workspace.",
    ] },
  ),
  "needs-you": spec(
    "needs-you",
    "workspace",
    "List the cross-workspace Needs you inbox as JSON.",
    "campfire needs-you [--limit <1..100>] [--cursor <opaque>] [--output json]",
    { ...READ, workspaceScoped: false, outputModes: JSON_ONLY, alwaysJson: true, related: ["attention", "context", "list"], notes: [
      "Includes orientation needsYou items from workspaces the actor can read, plus shared sessions the actor may watch.",
      "Unshared sessions never appear. The default limit is 25 and the maximum is 100.",
      "Read-only. JSON output only.",
    ] },
  ),
  "handoff-packet": spec(
    "handoff-packet",
    "workspace",
    "Write a private offline copy of one bounded workspace read.",
    "campfire handoff-packet <workspaceId> --query <text> --recipient-type human|agent --recipient <actorId> --out <file> [--limit <n>] [--cursor <opaque>] [--output auto|human|json]",
    { ...READ, workspaceScoped: true, credentials: false, related: ["recall"], notes: [
      "Writes one new private file mode 0600. Refuses overwrite and symlinks.",
      "Stdout is a token-free receipt, never the packet.",
      "The file is a sensitive offline copy, not a credential, not a live guarantee, and not permission to execute.",
      "The recipient must already be a participant and still needs their own credential.",
      "Campfire does not send the file.",
    ] },
  ),
  findings: spec(
    "findings",
    "workspace",
    "List a bounded page of findings.",
    "campfire findings [workspace] [--currentness current|superseded|withdrawn|all] [--limit <n>] [--cursor <opaque>] [--output auto|human|json]",
    { ...READ, workspaceScoped: true, related: ["context", "inspect", "correct-finding"], notes: [
      "Bounded page. Pass the returned cursor to continue the list.",
      "--currentness selects current, superseded, withdrawn, or all. Omitted leaves the service default.",
      "Human output shows currentness, reason, predecessorId, successorId, needsReview, evidence, and citations when present. JSON prints the object.",
    ] },
  ),
  tasks: spec(
    "tasks",
    "workspace",
    "List a bounded page of tasks.",
    "campfire tasks [workspace] [--status open|in_progress|blocked|completed] [--limit <n>] [--cursor <opaque>] [--output auto|human|json]",
    { ...READ, workspaceScoped: true, related: ["context", "inspect"], notes: [
      "Bounded page. Pass the returned cursor to continue the list.",
      "--status filters one lifecycle state.",
    ] },
  ),
  artifacts: spec(
    "artifacts",
    "workspace",
    "List a bounded page of artifacts.",
    "campfire artifacts [workspace] [--limit <n>] [--cursor <opaque>] [--output auto|human|json]",
    { ...READ, workspaceScoped: true, related: ["context", "inspect"], notes: [
      "Bounded page. Pass the returned cursor to continue the list.",
    ] },
  ),
  github: spec(
    "github",
    "workspace",
    "Read the local GitHub login and a workspace repository's pull requests and checks.",
    "campfire github status|repo|connect-repo|disconnect-repo|pulls|checks [--output auto|human|json]",
    { ...WRITE, workspaceScoped: true, related: ["artifacts", "add-artifact"], variants: [
      { selector: "status", usage: "campfire github status [--output auto|human|json]", mutates: false, outputModes: DUAL },
      { selector: "repo", usage: "campfire github repo --workspace <id> [--output auto|human|json]", mutates: false, outputModes: DUAL },
      { selector: "connect-repo", usage: "campfire github connect-repo --workspace <id> --repo owner/name [--output auto|human|json]", mutates: true, outputModes: DUAL },
      { selector: "disconnect-repo", usage: "campfire github disconnect-repo --workspace <id> [--output auto|human|json]", mutates: true, outputModes: DUAL },
      { selector: "pulls", usage: "campfire github pulls --workspace <id> [--output auto|human|json]", mutates: false, outputModes: DUAL },
      { selector: "checks", usage: "campfire github checks --workspace <id> [--pr <n>] [--output auto|human|json]", mutates: false, outputModes: DUAL },
    ], notes: [
      "Uses the GitHub CLI login already on this Mac. Campfire never stores or prints a GitHub token.",
      "connect-repo stores only the workspace id, owner/name, GitHub repository id, and default branch.",
      "This read path does not create pull requests, clone repositories, post comments, or retry workflows.",
      "The signed workflow_run ingress stays separate and still never calls GitHub.",
    ] },
  ),
  actions: spec(
    "actions",
    "workspace",
    "Propose, review, reserve, and inspect verification action proposals.",
    "campfire actions propose|approve|reject|cancel|reserve|receipt|inspect|list|receipts [--output auto|human|json]",
    { ...WRITE, workspaceScoped: true, related: ["inspect", "context"], variants: [
      { selector: "propose", usage: "campfire actions propose --workspace <id> --input <json-file> [--output auto|human|json]", mutates: true, outputModes: DUAL },
      { selector: "approve", usage: "campfire actions approve <id> --workspace <id> --revision <n> --digest <sha256> --request-key <key> [--output auto|human|json]", mutates: true, outputModes: DUAL },
      { selector: "reject", usage: "campfire actions reject <id> --workspace <id> --revision <n> --digest <sha256> --request-key <key> --reason <text> [--output auto|human|json]", mutates: true, outputModes: DUAL },
      { selector: "cancel", usage: "campfire actions cancel <id> --workspace <id> --revision <n> --digest <sha256> --request-key <key> --reason <text> [--output auto|human|json]", mutates: true, outputModes: DUAL },
      { selector: "reserve", usage: "campfire actions reserve <id> --workspace <id> --revision <n> --digest <sha256> --request-key <key> [--output auto|human|json]", mutates: true, outputModes: DUAL },
      { selector: "receipt", usage: "campfire actions receipt <id> --workspace <id> --input <json-file> [--output auto|human|json]", mutates: true, outputModes: DUAL },
      { selector: "inspect", usage: "campfire actions inspect <id> --workspace <id> [--output auto|human|json]", mutates: false, outputModes: DUAL },
      { selector: "list", usage: "campfire actions list --workspace <id> [--limit <n>] [--cursor <cursor>] [--output auto|human|json]", mutates: false, outputModes: DUAL },
      { selector: "receipts", usage: "campfire actions receipts <id> --workspace <id> [--limit <n>] [--cursor <cursor>] [--output auto|human|json]", mutates: false, outputModes: DUAL },
    ], notes: [
      "Input files are bounded structured JSON and are never executed.",
      "Approve, reject, and cancel are human operator CLI only. An agent token cannot approve.",
      "A submission receipt is not proof the verification passed.",
      "Human owner TTY inspect of a proposed action can approve once or reject the displayed revision and digest. JSON, pipes, agents, and non-owner humans stay read-only. Flag-based approve and reject remain. Actor identity comes from credentials, not the JSON file.",
    ] },
  ),
  changes: spec(
    "changes",
    "workspace",
    "List Contributions after a cursor, or the recent provenance window.",
    "campfire changes [workspace] [--since <contributionId>] [--output auto|human|json]",
    { ...READ, workspaceScoped: true, related: ["activity", "status"], notes: [
      "With --since, returns Contributions strictly after that cursor and the cursor to retain next.",
      "Without --since, returns the existing bounded recent provenance window and the newest cursor.",
      "Unknown or foreign-workspace cursors fail; this is not a second event log and not a Git diff.",
      "Human output is a recorded work-history timeline. Associations are stored object ids only; commit-message similarity is never treated as a link.",
    ] },
  ),
  inspect: spec(
    "inspect",
    "workspace",
    "Inspect one workspace object by kind and id.",
    "campfire inspect <workspace|agent|goal|task|finding|decision|artifact|contribution> <id> --workspace <workspaceId> [--output auto|human|json]",
    { ...READ, workspaceScoped: true, related: ["status", "decisions"], notes: [
      "Task, finding, decision, and artifact use the bounded get for that object. Workspace, agent, goal, and contribution still come from the full projection.",
      "Except for workspace itself, --workspace is required. No cross-workspace lookup.",
      "An inspected agent is a static participant record, not a live process inspection.",
    ] },
  ),
  capabilities: spec(
    "capabilities",
    "discover",
    "Describe the installed Campfire CLI commands.",
    "campfire capabilities [--output json]",
    { ...READ, workspaceScoped: false, related: ["help"], variants: [
      {
        selector: "--search",
        usage: "campfire capabilities --search <query> [--limit <1..10>] [--output auto|human|json]",
        mutates: false,
        outputModes: DUAL,
      },
      {
        selector: "--recipe",
        usage: "campfire capabilities --recipe <id> [--output auto|human|json]",
        mutates: false,
        outputModes: DUAL,
      },
    ], notes: [
      "Command discovery only. This is not the future Campfire Capability domain object.",
      "The manifest kind is cli_command_manifest and lists installed CLI operations.",
      "An installed command is not a grant; authorization still happens in Campfire Core.",
    ] },
  ),
  playbook: spec(
    "playbook",
    "discover",
    "Show the incident-investigation workspace playbook (opt-in pilot).",
    "campfire playbook list|incident-investigation [--output auto|human|json]",
    { ...READ, workspaceScoped: false, related: ["capabilities", "help"], notes: [
      "Opt-in: requires CAMPFIRE_PLAYBOOK=1 in this release.",
      "Reads the static definition without opening a database or resolving an actor.",
      "The playbook is recording guidance, not workflow execution.",
    ] },
  ),
  bridge: spec(
    "bridge",
    "admin",
    "Inspect outbound webhook delivery state.",
    "campfire bridge [--output auto|human|json] [--db <path>] [--token <operator-token>]",
    { ...READ, workspaceScoped: false, notes: [
      "Shows whether the outbound webhook is configured, its filters, and delivery counts.",
      "The destination is reported as origin only; path/query credentials and the signing secret are never printed.",
      "With CAMPFIRE_URL set it inspects the hosted instance using CAMPFIRE_BRIDGE_TOKEN (or --token), never an actor token.",
      "Does not print the signing secret and is not an agent MCP tool.",
      "pending rows stay listed after the configuration is removed.",
    ] },
  ),
  whoami: spec(
    "whoami",
    "admin",
    "Print the resolved actor identity as JSON.",
    "campfire whoami [--actor <id>] [--type human|agent] [--db <path>] [--token <token>]",
    { ...READ, workspaceScoped: false, outputModes: JSON_ONLY, alwaysJson: true },
  ),
  list: spec(
    "list",
    "admin",
    "List authorized workspaces as JSON.",
    "campfire list [--actor <id>] [--type human|agent] [--db <path>] [--token <token>]",
    { ...READ, workspaceScoped: false, outputModes: JSON_ONLY, alwaysJson: true },
  ),
  show: spec(
    "show",
    "admin",
    "Show the orientation projection for a workspace.",
    "campfire show <workspaceId> [--since <contributionId>] [--output auto|human|json] [--full]",
    { ...READ, workspaceScoped: true, related: ["status", "changes"], notes: [
      "Default output is the orientation projection; --output human renders it as text.",
      "--since adds contributions recorded strictly after that id, states when older rows are omitted,",
      "and prints the newest contribution id as the resume cursor.",
      "--full uses the inspector (get_workspace). --output json is the machine-readable object.",
    ] },
  ),
  activity: spec(
    "activity",
    "admin",
    "List recent Contributions for a workspace.",
    "campfire activity [workspace] [--limit N] [--before <contributionId>] [--output auto|human|json]",
    { ...READ, workspaceScoped: true, related: ["changes", "show"] },
  ),
  preflight: spec(
    "preflight",
    "admin",
    "Validate hosted endpoint, identity, workspace access, and session readiness.",
    "campfire preflight <workspaceId> [--session <id>] [--harness <name>] [--token <token>] [--output auto|human|json]",
    { ...READ, workspaceScoped: true, notes: [
      "Hosted only: CAMPFIRE_URL is required. Does not fall back to the local database.",
      "Validates endpoint, token, identity, workspace access, and agent-session readiness without mutation.",
    ] },
  ),
  "create-workspace": spec(
    "create-workspace",
    "admin",
    "Create a hosted shared workspace, or a local-only workspace.",
    "campfire create-workspace [--hosted | --local | --local-only] [--team <teamId>] --name <name> [--description <text>] [--resume <workspaceId>] [--allow-loopback]",
    { ...WRITE, workspaceScoped: false, outputModes: JSON_ONLY, alwaysJson: true, notes: [
      "A shared workspace is created in hosted storage. --hosted uses the admitted human credential and that human's existing team.",
      "--resume <workspaceId> finishes agent access for that existing hosted workspace. It does not create a workspace.",
      "--local and --local-only create a local-only workspace. On a terminal, Campfire asks once. The answer must be hosted or local-only; an empty answer creates nothing.",
      "Structured work for a hosted workspace is stored at the hosted endpoint named before the result.",
      "--team is optional; the acting person's own team is used. When passed for a hosted workspace it must be that team. A shared workspace is not created locally when admission is missing.",
      "When the local database is the read-only backup of a published workspace, a local-only workspace goes into a separate database beside it. This command line and the Viewer show both; MCP and the HTTP API keep the original database.",
      "--url is accepted only with --allow-loopback for a loopback test. The product origin is https://boringinfra.company/campfire.",
    ] },
  ),
  "update-workspace": spec(
    "update-workspace",
    "admin",
    "Rename a workspace or change its lifecycle status.",
    "campfire update-workspace <workspaceId> [--name <name>] [--status active|completed|archived]",
    { ...WRITE, workspaceScoped: true, outputModes: JSON_ONLY, alwaysJson: true },
  ),
  "create-goal": spec(
    "create-goal",
    "admin",
    "Create the workspace goal.",
    "campfire create-goal --workspace <workspaceId> --title <title> [--description <text>]",
    { ...WRITE, workspaceScoped: true, outputModes: JSON_ONLY, alwaysJson: true },
  ),
  "update-goal": spec(
    "update-goal",
    "admin",
    "Update the goal title, description, or status.",
    "campfire update-goal <goalId> [--title <title>] [--description <text>] [--status active|completed|abandoned]",
    { ...WRITE, workspaceScoped: true, outputModes: JSON_ONLY, alwaysJson: true },
  ),
  "add-finding": spec(
    "add-finding",
    "admin",
    "Record a finding in a workspace.",
    "campfire add-finding --workspace <workspaceId> --summary <text> [--detail <text>] [--confidence <n>]",
    { ...WRITE, workspaceScoped: true, outputModes: JSON_ONLY, alwaysJson: true, related: ["correct-finding", "withdraw-finding"] },
  ),
  "correct-finding": spec(
    "correct-finding",
    "admin",
    "Record a new finding that corrects an earlier one.",
    "campfire correct-finding <findingId> --summary <text> --reason <text> [--detail <text>] [--confidence <n>] [--source-artifact <id>] [--evidence <artifactId:relation[:note]>] [--output auto|human|json]",
    { ...WRITE, workspaceScoped: true, related: ["add-finding", "withdraw-finding", "cite-evidence"], notes: [
      "Records a new correction and does not edit the old assertion.",
      "The predecessor remains. The returned finding is the successor.",
      "Repeat --evidence as artifactId:relation or artifactId:relation:note.",
      "Human output shows currentness, reason, predecessorId, successorId, needsReview, evidence, and citations when present. JSON prints the object.",
    ] },
  ),
  "withdraw-finding": spec(
    "withdraw-finding",
    "admin",
    "Withdraw a finding by an explicit transition.",
    "campfire withdraw-finding <findingId> --reason <text> [--output auto|human|json]",
    { ...WRITE, workspaceScoped: true, related: ["correct-finding", "findings"], notes: [
      "Records an explicit transition and does not edit the old assertion.",
      "Human output shows currentness, reason, predecessorId, successorId, needsReview, evidence, and citations when present. JSON prints the object.",
    ] },
  ),
  "cite-evidence": spec(
    "cite-evidence",
    "admin",
    "Cite an artifact as evidence for a finding.",
    "campfire cite-evidence <findingId> --artifact <artifactId> --relation <relation> [--note <text>] [--output auto|human|json]",
    { ...WRITE, workspaceScoped: true, related: ["uncite-evidence", "correct-finding"], notes: [
      "Records an explicit citation and does not edit the old assertion.",
      "Human output shows currentness, reason, predecessorId, successorId, needsReview, evidence, and citations when present. JSON prints the object.",
    ] },
  ),
  "uncite-evidence": spec(
    "uncite-evidence",
    "admin",
    "Remove one finding evidence citation.",
    "campfire uncite-evidence <evidenceId> [--output auto|human|json]",
    { ...WRITE, workspaceScoped: true, related: ["cite-evidence"], notes: [
      "Records an explicit transition and does not edit the old assertion.",
      "Human output shows currentness, reason, predecessorId, successorId, needsReview, evidence, and citations when present. JSON prints the object.",
    ] },
  ),
  "add-decision": spec(
    "add-decision",
    "admin",
    "Propose a decision in a workspace.",
    "campfire add-decision --workspace <workspaceId> --summary <text> [--rationale <text>] [--replaces <decisionId>]",
    { ...WRITE, workspaceScoped: true, outputModes: JSON_ONLY, alwaysJson: true, related: ["accept-decision", "retire-decision"], notes: [
      "--replaces records a new decision that succeeds the named one. It does not edit the old assertion.",
    ] },
  ),
  "cite-basis": spec(
    "cite-basis",
    "admin",
    "Cite a finding as a basis for a decision.",
    "campfire cite-basis <decisionId> --finding <findingId> [--note <text>] [--output auto|human|json]",
    { ...WRITE, workspaceScoped: true, related: ["uncite-basis", "add-decision"], notes: [
      "Records an explicit citation and does not edit the old assertion.",
      "Human output shows currentness, reason, predecessorId, successorId, needsReview, evidence, and citations when present. JSON prints the object.",
    ] },
  ),
  "uncite-basis": spec(
    "uncite-basis",
    "admin",
    "Remove one decision basis citation.",
    "campfire uncite-basis <citationId> [--output auto|human|json]",
    { ...WRITE, workspaceScoped: true, related: ["cite-basis"], notes: [
      "Records an explicit transition and does not edit the old assertion.",
      "Human output shows currentness, reason, predecessorId, successorId, needsReview, evidence, and citations when present. JSON prints the object.",
    ] },
  ),
  "accept-decision": spec(
    "accept-decision",
    "admin",
    "Accept a proposed decision.",
    "campfire accept-decision <decisionId> [--reason <text>]",
    { ...WRITE, workspaceScoped: true, outputModes: JSON_ONLY, alwaysJson: true, related: ["add-decision", "retire-decision"], notes: [
      "--reason records why this acceptance happened. It does not edit the old assertion.",
    ] },
  ),
  "retire-decision": spec(
    "retire-decision",
    "admin",
    "Retire a decision by an explicit transition.",
    "campfire retire-decision <decisionId> --reason <text> [--output auto|human|json]",
    { ...WRITE, workspaceScoped: true, related: ["accept-decision", "add-decision"], notes: [
      "Records an explicit transition and does not edit the old assertion.",
      "Human output shows currentness, reason, predecessorId, successorId, needsReview, evidence, and citations when present. JSON prints the object.",
    ] },
  ),
  "create-task": spec(
    "create-task",
    "admin",
    "Create a task in a workspace.",
    "campfire create-task --workspace <workspaceId> --title <title> [--description <text>] [--assignee-id <id> --assignee-type human|agent]",
    { ...WRITE, workspaceScoped: true, outputModes: JSON_ONLY, alwaysJson: true },
  ),
  "update-task": spec(
    "update-task",
    "admin",
    "Update a task status, title, description, or assignee.",
    "campfire update-task <taskId> --status open|in_progress|blocked|completed [--title <title>] [--description <text>] [--assignee-id <id> --assignee-type human|agent]",
    { ...WRITE, workspaceScoped: true, outputModes: JSON_ONLY, alwaysJson: true },
  ),
  "add-artifact": spec(
    "add-artifact",
    "admin",
    "Attach an artifact reference to a workspace.",
    "campfire add-artifact --workspace <workspaceId> --type file|document|log|other --title <title> --uri <path>",
    { ...WRITE, workspaceScoped: true, outputModes: JSON_ONLY, alwaysJson: true, notes: [
      "--type is the artifact type, not the acting identity.",
      "Acting as an agent uses CAMPFIRE_ACTOR_TYPE or --token, not --type.",
    ] },
  ),
  "create-human": spec(
    "create-human",
    "admin",
    "Create a human identity.",
    "campfire create-human --name <display> --team <teamId>",
    { ...WRITE, workspaceScoped: false, outputModes: JSON_ONLY, alwaysJson: true },
  ),
  "create-agent": spec(
    "create-agent",
    "admin",
    "Create an agent identity owned by a human.",
    "campfire create-agent --name <name> --human <humanId> --harness <name> [--team <teamId>]",
    { ...WRITE, workspaceScoped: false, outputModes: JSON_ONLY, alwaysJson: true },
  ),
  "issue-token": spec(
    "issue-token",
    "admin",
    "Mint an actor token and print it once.",
    "campfire issue-token --actor <id> --type human|agent",
    { ...WRITE, workspaceScoped: false, outputModes: JSON_ONLY, alwaysJson: true, notes: [
      "Prints the raw token once. Do not put it in a handoff or the Viewer.",
    ] },
  ),
  "revoke-token": spec(
    "revoke-token",
    "admin",
    "Revoke an actor token.",
    "campfire revoke-token <token> [--revoke-token <token>]",
    { ...WRITE, workspaceScoped: false, outputModes: JSON_ONLY, alwaysJson: true },
  ),
  invite: spec(
    "invite",
    "admin",
    "Invite an actor to a workspace with a role.",
    "campfire invite <workspaceId> --actor <id> --type human|agent --role owner|member|agent|viewer",
    { ...WRITE, workspaceScoped: true, outputModes: JSON_ONLY, alwaysJson: true },
  ),
  join: spec(
    "join",
    "admin",
    "Consume a workspace invite for the acting actor.",
    "campfire join <workspaceId>",
    { ...WRITE, workspaceScoped: true, outputModes: JSON_ONLY, alwaysJson: true },
  ),
  serve: spec(
    "serve",
    "admin",
    "Host the local HTTP API. Always uses the local SQLite file.",
    "campfire serve [--host 127.0.0.1] [--port 9414]",
    { ...READ, workspaceScoped: false, outputModes: PROTOCOL, protocol: true, notes: [
      "Hosts the HTTP API. Always uses the local SQLite file.",
      "When CAMPFIRE_URL is set, other commands POST /v1/call instead of opening that file.",
      "Operational notices go to stderr; stdout carries no result document.",
    ] },
  ),
  view: spec(
    "view",
    "admin",
    "Serve the read-only Viewer on loopback.",
    "campfire view [--host 127.0.0.1] [--port 9415] [--allow-remote] [--theme campfire|fx]",
    { ...READ, workspaceScoped: false, outputModes: PROTOCOL, protocol: true, notes: [
      "Read-only team journal. Binds loopback only (127.0.0.1, ::1, localhost).",
      "Non-loopback --host requires --allow-remote. The browser never receives a token.",
      "Operational notices go to stderr; stdout carries no result document.",
    ] },
  ),
  intent: spec(
    "intent",
    "admin",
    "Start the desktop intent bridge (bounded local writes) - loopback only, actor-bound to the operator human.",
    "campfire intent [--host 127.0.0.1] [--port 9416] [--url <https-endpoint>] [--token <token>] [--output auto|human|json]",
    { ...WRITE, workspaceScoped: false, related: ["start", "view"], notes: [
      "Separate, explicitly started desktop write channel. The read-only Viewer on 9415 stays the visual channel; this bridge (default 9416) accepts typed intents only.",
      "Loopback only with no --allow-remote escape hatch: the bridge forwards the operator's write authority to the local service or a hosted profile, and the desktop app itself holds no token.",
      "Accepts a bounded allowlist of dispatch methods: task status update and create, decision propose/accept/retire, finding record, invitation create. Everything else is refused before dispatch.",
      "Uses the same profile and credential resolution as campfire start. With a hosted profile it relays the same narrow allowlist through the hosted API using the operator's human credential.",
      "Supports local writes only through the ordinary publication gates; writes stay blocked while publication freezes the local database.",
      "The bridge is not registered with campfire update's service owner: update reports restart required rather than stopping a channel it did not start.",
    ] },
  ),
  mcp: spec(
    "mcp",
    "admin",
    "Speak MCP JSON-RPC on stdio.",
    "campfire mcp [--actor <id>] [--type human|agent] [--session <id>] [--harness <name>] [--db <path>] [--token <token>] [--with-playbook]",
    { ...READ, workspaceScoped: false, outputModes: PROTOCOL, protocol: true, notes: [
      "Speaks MCP JSON-RPC on stdio. No result document.",
      "On a loopback CAMPFIRE_URL, starts campfire start when nothing is listening.",
      "Does not open the database, read the operator credential, or register a session.",
      "get_playbook is registered only with --with-playbook or CAMPFIRE_PLAYBOOK=1; the default MCP tool list is unchanged.",
    ] },
  ),
  init: spec(
    "init",
    "admin",
    "Create the local database parent directory and print its path.",
    "campfire init",
    { ...WRITE, workspaceScoped: false, outputModes: JSON_ONLY, alwaysJson: true, notes: [
      "Creates the local database parent directory. Prints { databasePath }.",
    ] },
  ),
  bootstrap: spec(
    "bootstrap",
    "admin",
    "Create the fixture organization and team.",
    "campfire bootstrap [--org <orgId>] [--team <teamId>] [--org-name <name>] [--team-name <name>] [--human-name <name>]",
    { ...WRITE, workspaceScoped: false, outputModes: JSON_ONLY, alwaysJson: true },
  ),
  seed: spec(
    "seed",
    "admin",
    "Load the deterministic demo/evaluation fixture.",
    "campfire seed [--reset]",
    { ...WRITE, workspaceScoped: false, outputModes: JSON_ONLY, alwaysJson: true, notes: [
      "Loads the deterministic demo/evaluation fixture. Not a new operator workspace.",
      "SEED NOTE: --reset deletes the database file and its -wal/-shm sidecars before seeding.",
      "Real first run: campfire onboard.",
    ] },
  ),
  // `mutates` is true for the group because `enable` and `disable` write the
  // local preference. The subcommand is a positional, not a flag, so
  // `commandSpecForArgs` cannot select a per-invocation spec the way it does for
  // `--enroll`; the per-subcommand truth is carried by `variants`, where
  // `status` is read-only.
  telemetry: spec(
    "telemetry",
    "admin",
    "Show or change anonymous product telemetry.",
    "campfire telemetry status|enable|disable [--output auto|human|json]",
    { ...WRITE, workspaceScoped: false, variants: [
      { selector: "status", usage: "campfire telemetry status [--output auto|human|json]", mutates: false, outputModes: DUAL },
      { selector: "enable", usage: "campfire telemetry enable [--output auto|human|json]", mutates: true, outputModes: DUAL },
      { selector: "disable", usage: "campfire telemetry disable [--output auto|human|json]", mutates: true, outputModes: DUAL },
    ], notes: [
      "Sends only anonymous counters: Campfire version, OS, architecture, surface, and a random local installation id.",
      "It never sends prompts, messages, code, diffs, file paths, repository, branch, workspace or team names, tokens, email addresses, or hostnames.",
      "status resolves the preference, the installation id, and the endpoint, and never creates an installation id.",
      "The id identifies this installation, not a person, and is a random UUID with no user or machine input.",
      "CAMPFIRE_TELEMETRY=0 (or off|false|no) turns telemetry off for one invocation without changing the stored preference.",
      "CAMPFIRE_TELEMETRY_URL selects the ingestion endpoint; an unusable endpoint disables delivery rather than guessing a host.",
    ] },
  ),
  help: spec(
    "help",
    "discover",
    "Print the common jobs, or one command's usage.",
    "campfire help [command] [--all]",
    { ...READ, workspaceScoped: false, outputModes: PROTOCOL, protocol: true, notes: [
      "With no command, prints the common jobs. --all prints every command.",
      "campfire <command> --help is the same as campfire help <command>.",
      "Help stays text: --output does not change it.",
    ] },
  ),
};

export const CLI_COMMANDS = CLI_COMMAND_NAMES;

const COMMAND_SET = new Set<string>(CLI_COMMAND_NAMES);

export function isKnownCommand(name: string): name is CliCommand {
  return COMMAND_SET.has(name);
}

export function commandSpec(command: CliCommand): CliCommandSpec {
  return CLI_CATALOG[command];
}

/**
 * Whether a catalogued command is discoverable in this process. The playbook is
 * the only gated command today; keep the gate explicit rather than introducing
 * a generic gate framework.
 */
export function commandDiscoverable(name: CliCommand, env: NodeJS.ProcessEnv = process.env): boolean {
  return name !== "playbook" || playbookEnabled(env);
}

export function discoverableCommandNames(env: NodeJS.ProcessEnv = process.env): readonly CliCommand[] {
  return CLI_COMMAND_NAMES.filter((name) => commandDiscoverable(name, env));
}

const GROUP_TITLES: Record<CliGroup, string> = {
  start: "Start and connect",
  workspace: "Understand the workspace",
  recover: "Recover and hand off",
  discover: "Discover the CLI",
  admin: "Administration",
};

const GLOBAL_NOTES = [
  "Global options:",
  "  --db <path>        Override CAMPFIRE_DB for this process.",
  "  --token <token>    Actor token (or CAMPFIRE_TOKEN). Preferred over --actor.",
  "  --actor <id>       Actor identity for local use (default: hum_sergio).",
  "  --type <t>         Actor type, human|agent (default: human).",
  "  --session <id>     Agent session id.",
  "  --harness <name>   Harness name for MCP / session registration.",
  "  --output <mode>    auto|human|json (default auto).",
  "  --json             Compatibility alias for --output json.",
  "",
  "Output contract:",
  "  auto renders text when stdout is a TTY and JSON when it is not. --output",
  "  human restores the text rendering. Explicit JSON prints exactly one compact",
  "  JSON value on stdout: no wordmark, color, spinner, or progress prose. A",
  "  failure prints {\"error\":{\"code\",\"message\"[,\"details\"]}[,\"next\":[]]}",
  "  on stderr and exits 2 on usage errors, 1 otherwise. CAMPFIRE_OUTPUT sets the default mode.",
  "  These commands always print JSON: whoami, list, init, seed, bootstrap, and",
  "  every create/add/update/accept/issue/revoke/invite/join command.",
  "  help stays text, mcp speaks MCP JSON-RPC on stdio, and serve/view keep their",
  "  operational notices on stderr with no synthetic result document.",
  "",
  "When CAMPFIRE_URL is set, commands POST /v1/call with CAMPFIRE_TOKEN / --token",
  "instead of opening the local SQLite file. serve/init/seed always use the local DB.",
  "",
  "show prints the orientation projection; --since adds the contributions recorded",
  "strictly after that id, states when older rows are omitted, and prints the newest",
  "contribution id as the resume cursor. --full uses the inspector (get_workspace).",
  "",
  "view binds loopback only (127.0.0.1, ::1, localhost); non-loopback --host",
  "requires --allow-remote. The browser never receives a token.",
  "",
  "campfire with no args records the human once. An interactive terminal shows",
  "detected Codex or OpenCode installs and prepares a Campfire MCP config for each",
  "one it can write. Later runs print the workspace, whether the service answered,",
  "and the recorded agents. Scripts still get status or JSON. It does not ask",
  "for agents, workspaces, or goals. campfire start keeps the local API listening;",
  "an agent session starts it when nothing is listening. It does not",
  "import past sessions. The agent reads",
  "the workspace before it builds. Session registration stays explicit. Joining",
  "existing work instead uses campfire join --invitation-file <private-file>",
  "--human-name <name> --harness codex|opencode on a fresh or isolated profile",
  "before creating a local one. A written harness config is configuration",
  "prepared: it requires a harness reload, and Campfire cannot confirm that a",
  "harness reloaded or that its tools were approved. onboard remains the",
  "scripted alternative to the interactive first run and does not start",
  "the server. seed --reset remains the deterministic demo fixture. setup",
  "prints the agent-readable contract and creates no state.",
  "connect writes only the named harness config and requires a reload or new",
  "process. doctor is read-only. Hosted doctor needs the session id from",
  "register_agent_session via --session or CAMPFIRE_SESSION_ID (--session wins).",
  "It does not look up or register a session. Do not put the session id or",
  "tokens in the handoff. handoff prints a loopback Viewer receipt and never a token.",
  "",
  "add-artifact's --type is the artifact type; acting as an agent there uses",
  "CAMPFIRE_ACTOR_TYPE or --token, not --type.",
  "",
  "correct-finding, withdraw-finding, cite-evidence, uncite-evidence,",
  "cite-basis, uncite-basis, retire-decision, add-decision --replaces, and",
  "accept-decision --reason record a new correction or an explicit transition",
  "and do not edit the old assertion.",
  "",
  "telemetry reports anonymous install, activation, and active counters. It",
  "sends Campfire version, OS, architecture, surface, and a random local",
  "installation id; never prompts, messages, code, paths, repository, branch,",
  "workspace or team names, tokens, email addresses, or hostnames.",
  "campfire telemetry status|enable|disable inspects or changes it, and",
  "CAMPFIRE_TELEMETRY=0 turns it off for a single invocation.",
  "",
  "SEED NOTE: --reset deletes the database file and its -wal/-shm sidecars before seeding.",
];

const COMMON_JOBS = [
  "status",
  "show",
  "connect",
  "join",
  "start",
  "update",
  "doctor",
  "publish",
  "whoami",
  "create-workspace",
] as const satisfies readonly CliCommand[];

function jobLine(invocation: string, summary: string): string {
  const left = `  ${invocation}`.padEnd(38, " ");
  return `${left}${summary}`;
}

/** Root help: the common jobs, not the administration catalog. */
export function formatUsage(): string {
  const lines = [
    "Campfire",
    "",
    "Start here:",
    jobLine("campfire", "Welcome on first run, then the workspace overview"),
    "",
    "Common jobs:",
  ];
  for (const name of COMMON_JOBS) {
    if (!commandDiscoverable(name)) continue;
    lines.push(jobLine(`campfire ${name}`, CLI_CATALOG[name].description));
  }
  if (commandDiscoverable("playbook")) {
    lines.push(jobLine("campfire playbook", CLI_CATALOG.playbook.description));
  }
  lines.push(
    "",
    jobLine("campfire <command> --help", "Usage, options, and effect for one command"),
    jobLine("campfire help --all", "Every command, including administration"),
    "",
    "Global options:",
    "  --output <auto|human|json>   auto is text on a terminal and JSON when piped",
    "  --json                       Same as --output json",
    "  --db <path>                  Database for this process",
    "  --token <token>              Actor token, or set CAMPFIRE_TOKEN",
    "  --help                       This screen, or one command when a command is named",
    "",
    "Corrections record a new assertion. They do not edit the old one.",
    "A written harness config still needs the harness to reload.",
  );
  return lines.join("\n");
}

/** Full grouped catalog, including administration. `campfire help --all`. */
export function formatFullUsage(): string {
  const sections: string[] = [];
  for (const group of CLI_GROUPS) {
    sections.push(...groupLines(group), "");
  }
  return [
    "Campfire",
    "",
    "Usage:",
    "  campfire [--human-name <name>]  First run records you and shows detected harnesses; later runs print the overview. Scripts still get status or JSON",
    "  campfire --classic|--opentui    Open the terminal console. --classic or CAMPFIRE_TUI=classic keeps the classic dashboard",
    "  campfire <command> --help       Usage for one command",
    "  campfire help --all             Every command",
    "",
    ...sections,
    ...GLOBAL_NOTES,
  ].join("\n");
}

function optionLines(entry: CliCommandSpec): string[] {
  const seen = new Set<string>();
  const lines: string[] = [];
  const texts = [entry.usage, ...(entry.variants ?? []).map((variant) => variant.usage)];
  for (const text of texts) {
    for (const match of text.matchAll(/--([A-Za-z0-9]+(?:-[A-Za-z0-9]+)*)(?:\s+([^\s]+))?/g)) {
      const name = match[1]!;
      if (seen.has(name)) continue;
      seen.add(name);
      const value = match[2]?.replace(/\]+$/, "");
      const rendered = value !== undefined && value.length > 0 && !value.startsWith("--") && !value.startsWith("[")
        ? `--${name} ${value}`
        : `--${name}`;
      lines.push(`  ${rendered}`);
    }
  }
  return lines;
}

function groupLines(group: CliGroup): string[] {
  const lines: string[] = [`${GROUP_TITLES[group]}:`];
  if (group === "start") {
    lines.push("  campfire                        First run records you; later runs print the workspace overview. Scripts still get status or JSON");
  }
  for (const name of discoverableCommandNames()) {
    const entry = CLI_CATALOG[name];
    if (entry.group !== group) continue;
    lines.push(`  ${entry.usage}`);
  }
  return lines;
}

export function formatCommandUsage(command: CliCommand): string {
  const entry = CLI_CATALOG[command];
  const lines = [
    "Summary:",
    `  ${entry.description}`,
    "",
    "Usage:",
    `  ${entry.usage}`,
    ...(entry.variants ?? []).map((variant) => `  ${variant.usage}`),
  ];
  const options = optionLines(entry);
  if (options.length > 0) {
    lines.push("", "Options:", ...options);
  }
  if (entry.notes !== undefined && entry.notes.length > 0) {
    lines.push("", ...entry.notes);
  }
  const modes = entry.protocol
    ? "Output stays with this command. --output does not change it."
    : entry.alwaysJson
      ? "Prints JSON only. --output human is rejected."
      : "Prints text on a terminal and JSON when piped. --output human or --json selects one.";
  lines.push(
    "",
    "Effects:",
    `  ${entry.mutates ? "Can change Campfire state." : "Reads Campfire state."} ${entry.workspaceScoped ? "Uses one workspace." : "Not tied to one workspace."}`,
    `  ${modes}`,
  );
  const related = (entry.related ?? []).filter((name) => commandDiscoverable(name));
  if (related.length > 0) {
    lines.push("", "Next:", ...related.map((name) => `  campfire ${name} --help`));
  } else {
    lines.push("", "Next:", "  campfire --help");
  }
  return lines.join("\n");
}

function invitationJoinRequested(flags: Record<string, string | boolean>, positionals: readonly string[]): boolean {
  return flags["invitation-file"] !== undefined || flags["invitation-link"] !== undefined || positionals.some((value) => value.includes("/join#") || value.includes("/campfire/join") || value.includes("#v1.") || /^ein_[A-Za-z0-9_.-]+$/.test(value) || /^cfe_[a-f0-9]{32}$/.test(value));
}

/** Variants preserve the legacy JSON-only join contract. */
export function commandSpecForArgs(name: CliCommand, flags: Record<string, string | boolean>, positionals: readonly string[] = []): CliCommandSpec {
  const base = commandSpec(name);
  if (name === "join" && flags["invitation-file"] !== undefined) return { ...base, group: "start", usage: "campfire join --invitation-file <private-file> --human-name <name> --harness codex|opencode [--harness codex|opencode] [--config <path>] [--codex-config <path>] [--opencode-config <path>] [--allow-loopback]", description: "Compatibility: join from a private invitation file and prepare configs for selected agents.", outputModes: DUAL, alwaysJson: false, credentials: false };
  if (name === "join" && invitationJoinRequested(flags, positionals)) {
    const consent = flags.accept === true || flags.decline === true;
    return { ...base, group: "start", mutates: consent, usage: "campfire join --invitation-link <link> [--accept --human-name <name> --harness codex|opencode | --decline] [--config <path>] [--codex-config <path>] [--opencode-config <path>] [--allow-loopback]", description: consent ? "Accept or decline a private invitation link." : "Preview a private invitation link before accepting or declining.", outputModes: DUAL, alwaysJson: false, credentials: false };
  }
  if (name === "setup" && flags.apply === true) return { ...base, mutates: true, usage: "campfire setup --apply --harness codex|claude-code|opencode [--human-name <name>] [--workspace-name <name> --goal <title>] [--config <path>] [--mcp-command <path>] [--output auto|human|json]", description: "Set up one harness for its owner. Safe to run again.", outputModes: DUAL, alwaysJson: false, credentials: false };
  if (name === "connect" && flags.enroll === true) return { ...base, mutates: true, usage: "campfire connect --harness codex|opencode --enroll", description: "Enroll an additional recipient-owned harness and connect it." };
  return base;
}

CLI_CATALOG.join = { ...CLI_CATALOG.join, variants: [
  { selector: "--invitation-link", usage: "campfire join --invitation-link <link> [--accept --human-name <name> --harness codex|opencode | --decline] [--config <path>] [--codex-config <path>] [--opencode-config <path>] [--allow-loopback]", mutates: true, outputModes: DUAL },
  { selector: "--invitation-file", usage: "campfire join --invitation-file <private-file> --human-name <name> --harness codex|opencode [--harness codex|opencode] [--config <path>] [--codex-config <path>] [--opencode-config <path>] [--allow-loopback]", mutates: true, outputModes: DUAL },
] };
CLI_CATALOG.setup = { ...CLI_CATALOG.setup, variants: [{ selector: "--apply", usage: "campfire setup --apply --harness codex|claude-code|opencode [--human-name <name>] [--workspace-name <name> --goal <title>] [--config <path>] [--mcp-command <path>]", mutates: true, outputModes: DUAL }] };
CLI_CATALOG.connect = { ...CLI_CATALOG.connect, variants: [{ selector: "--enroll", usage: "campfire connect --harness codex|opencode --enroll", mutates: true, outputModes: DUAL }] };
