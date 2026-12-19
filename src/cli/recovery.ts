/**
 * Copy-pasteable next commands for CLI failures.
 *
 * Human stderr keeps `[Code] message` as the first line. `--json` keeps
 * `error.code` / `error.message` / `error.details` and adds a sibling `next`
 * array when a recovery command exists. Never interpolates a bearer token.
 */
import { CampfireError } from "../domain/errors.js";
import { CLI_COMMANDS, commandDiscoverable, isKnownCommand } from "./catalog.js";

export interface CliNextStep {
  command: string;
  when: string;
}

export function suggestCommands(unknown: string, limit = 3): string[] {
  const needle = unknown.trim().toLowerCase();
  if (needle.length === 0) return [];
  const ranked = CLI_COMMANDS.filter((name) => name !== "help" && commandDiscoverable(name))
    .map((name) => ({ name, score: commandScore(needle, name) }))
    .filter((row) => row.score < 4)
    .sort((a, b) => a.score - b.score || a.name.localeCompare(b.name));
  const unique: string[] = [];
  for (const row of ranked) {
    if (!unique.includes(row.name)) unique.push(row.name);
    if (unique.length >= limit) break;
  }
  return unique;
}

function commandScore(unknown: string, name: string): number {
  if (unknown === name) return 0;
  if (name.startsWith(unknown) || unknown.startsWith(name)) return 0.5;
  if (name.includes(unknown) || unknown.includes(name)) return 1;
  return levenshtein(unknown, name);
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  const next = new Array<number>(b.length + 1);
  for (let i = 0; i < a.length; i += 1) {
    next[0] = i + 1;
    for (let j = 0; j < b.length; j += 1) {
      const cost = a[i] === b[j] ? 0 : 1;
      next[j + 1] = Math.min((next[j] ?? 0) + 1, (prev[j + 1] ?? 0) + 1, (prev[j] ?? 0) + cost);
    }
    for (let j = 0; j <= b.length; j += 1) {
      prev[j] = next[j] ?? 0;
    }
  }
  return prev[b.length] ?? Math.max(a.length, b.length);
}

export function commandForNextAction(
  nextAction: string,
  hint?: { workspaceId?: string; harness?: string },
): string | undefined {
  const workspace = hint?.workspaceId !== undefined && hint.workspaceId.length > 0 ? hint.workspaceId : "<workspaceId>";
  const harness = hint?.harness !== undefined && hint.harness.length > 0 ? hint.harness : "<name>";
  switch (nextAction) {
    case "join_with_invitation_file":
    case "retry_saved_enrollment":
    case "recover_pending_enrollment":
    case "check_invitation_file":
      return 'campfire join --invitation-file <original-private-file> --human-name <original-name> --harness codex|opencode';
    case "enroll_selected_harness":
      return `campfire connect --harness ${harness} --enroll`;
    case "reconnect_selected_harness":
      return `campfire connect --harness ${harness}`;
    case "use_isolated_profile":
      return "CAMPFIRE_CONFIG_DIR=<new-private-directory> campfire join --invitation-file <private-file> --human-name <name> --harness codex|opencode";
    case "use_isolated_harness_config":
      return `campfire connect --harness ${harness} --config <private-config-path>`;
    case "up_without_harness_connection":
      return "campfire start --no-connect --no-open";
    case "check_invitation_scope":
    case "select_supported_harness":
      return "campfire join --help";
    case "choose_invitation_output":
      return "campfire invite-teammate <workspaceId> [--out <new-private-file>]";
    case "paste_invitation_link":
      return "campfire join --invitation-link <full-link>";
    case "publish_workspace":
    case "confirm_host_workspace":
      return "campfire invite-teammate <workspaceId> --confirm-host";
    case "hosted_admission_required":
    case "use_admitted_team":
      return "campfire create-workspace --hosted --name <name>";
    case "retry_hosted_create":
      return `campfire create-workspace --hosted --resume ${workspace}`;
    case "pass_publish_url":
    case "begin_publication":
    case "retry_publish":
    case "resume_original_publication":
    case "wait_or_resume_publish":
    case "retry_later":
      return "campfire publish --url <https-endpoint>";
    case "start_new_publication":
    case "remove_unsupported_state":
    case "reduce_workspace_scope":
    case "recompute_snapshot":
      return "campfire publish --url <https-endpoint> --dry-run";
    case "select_local_workspace":
    case "use_local_owner_credential":
      return "campfire publish --help";
    case "recover_publication_credentials":
      return "campfire publish-recover";
    case "restore_publication_receipt":
      return "campfire publish-status";
    case "resolve_source_change":
    case "inspect_publication_state":
    case "resume_or_abandon_publication":
    case "use_existing_publication":
      return "campfire publish-status";
    case "use_remote_profile":
      return "campfire status";
    case "run_campfire_onboard":
      return "campfire onboard --help";
    case "recover_original_enrollment":
    case "recover_enrollment_credentials":
    case "check_enrollment_receipt":
    case "request_new_invitation":
      return "campfire join --invitation-file <original-private-file> --human-name <original-name> --harness codex|opencode";
    case "select_harness_config":
      return "campfire join --help";
    case "use_recipient_human_credential":
    case "use_recipient_agent_credential":
    case "use_remote_profile_backend":
      return "campfire status";
    case "use_no_connect_for_override":
      return "campfire status --url <endpoint> --token <endpoint-credential>";
    case "verify_campfire_token":
      return "campfire doctor";
    case "reload_or_new_process":
      return `campfire connect --harness ${harness}`;
    case "open_viewer_url":
      return "campfire start";
    case "use_enrolled_endpoint":
      return "campfire status";
    case "supply_override_credential":
      return "campfire status --url <endpoint> --token <endpoint-credential>";
    case "set_agent_token":
      return `campfire doctor ${workspace} --harness ${harness} --token <agent-token>`;
    case "use_agent_token":
      return `campfire doctor ${workspace} --harness ${harness} --token <agent-token>`;
    case "start_campfire_serve":
    case "start campfire serve":
      return "campfire serve";
    case "start_campfire_view":
      return "campfire start";
    case "register_agent_session":
    case "register_agent_session_then_pass_session":
    case "unknown_session":
    case "session_wrong_actor":
    case "session_wrong_workspace":
    case "session_ended":
      return `campfire doctor ${workspace} --harness ${harness} --session <id>`;
    case "workspace_not_found":
      return "campfire list";
    case "not_a_participant":
      return "campfire invite <workspaceId> --actor <id> --type human|agent --role member";
    case "harness_mismatch":
      return `campfire doctor ${workspace} --harness ${harness}`;
    case "get_workspace_context":
      return `campfire show ${workspace}`;
    default:
      return undefined;
  }
}

export function nextStepsForError(error: unknown, command?: string): CliNextStep[] {
  if (!(error instanceof CampfireError)) return [];
  const details = error.details ?? {};
  const field = typeof details.field === "string" ? details.field : undefined;
  const nextAction = typeof details.nextAction === "string" ? details.nextAction : undefined;
  if (field === "option" && command !== undefined && isKnownCommand(command)) {
    return [{ command: `campfire ${command} --help`, when: "Show the options this command accepts" }];
  }
  if (field === "positional" && command !== undefined && isKnownCommand(command)) {
    return [{ command: `campfire ${command} --help`, when: "Show the arguments this command accepts" }];
  }
  const unknown =
    field === "option" || field === "positional"
      ? undefined
      : typeof details.command === "string"
        ? details.command
        : error.message.startsWith("Unknown command: ")
          ? error.message.slice("Unknown command: ".length)
          : undefined;

  const recoveryCode = typeof details.recoveryCode === "string" ? details.recoveryCode : undefined;
  if (recoveryCode === "invalid_enrollment_invitation") return [{command:"campfire join --invitation-link <full-link>",when:"Ask the workspace owner for a fresh invitation link; an invitation id alone cannot join, and pending credentials stay local for recovery"}];
  if (recoveryCode === "agent_already_enrolled") return [{command:"campfire connect --harness codex|opencode",when:"Reconnect the existing enrolled harness"}];
  if (recoveryCode === "invitation_already_claimed") return [{command:"campfire join --help",when:"Retry the original prepared request; another recipient needs a new invitation"}];
  if (recoveryCode === "attention_cursor_stale" || recoveryCode === "attention_cursor_authority_changed") {
    return [{ command: "campfire attention <workspaceId>", when: "The workspace changed; restart without --cursor" }];
  }
  if (recoveryCode === "memory_health_stale_cursor" || nextAction === "restart_without_cursor") {
    return [{ command: "campfire memory-health <workspaceId>", when: "The workspace changed; restart without --cursor" }];
  }
  if (unknown !== undefined) {
    const [best] = suggestCommands(unknown, 1);
    const steps: CliNextStep[] = [];
    if (best !== undefined) {
      steps.push({ command: `campfire ${best}`, when: "Did you mean this command?" });
    }
    steps.push({ command: "campfire --help", when: "List common commands" });
    return steps;
  }
  if (error.code === "WorkspaceNotFound") {
    return [{ command: "campfire list", when: "List workspaces this actor can see" }];
  }

  if (field === "workspace") {
    return [
      { command: "campfire list", when: "List workspaces this actor can see" },
      {
        command: "campfire status <workspaceId> --output json",
        when: "Retry with an explicit workspace id",
      },
    ];
  }

  if (field === "onboard" || error.message.includes("already has a human or a workspace")) {
    return [
      { command: "campfire create-human --name <display> --team <teamId>", when: "Add another human" },
      { command: "campfire create-agent --name <name> --human <humanId> --harness <name>", when: "Add another agent" },
      { command: "campfire create-workspace --team <teamId> --name <name>", when: "Add another workspace" },
      { command: "campfire invite <workspaceId> --actor <id> --type human|agent --role member", when: "Grant membership" },
      { command: "campfire join <workspaceId>", when: "Accept an invite" },
    ];
  }

  if (field === "CAMPFIRE_URL" || error.message.includes("CAMPFIRE_URL")) {
    return [
      { command: "campfire serve", when: "Start the local API" },
      {
        command: "export CAMPFIRE_URL=http://127.0.0.1:9414",
        when: "Point hosted commands at that endpoint",
      },
    ];
  }

  if (nextAction !== undefined) {
    const workspaceId = typeof details.workspaceId === "string" ? details.workspaceId : undefined;
    const command = commandForNextAction(nextAction, workspaceId === undefined ? undefined : { workspaceId });
    if (command !== undefined) return [{command, when:"Resume using the original identity and scope"}];
  }

  if (field === "credentials") {
    return [{ command: "campfire onboard --help", when: "Create the local operator profile" }];
  }

  if (field === "output") {
    return [
      {
        command: "campfire capabilities --output json",
        when: "List installed commands and their supported output modes",
      },
    ];
  }

  if (field === "token" || field === "CAMPFIRE_TOKEN") {
    return [
      {
        command: "campfire issue-token --actor <id> --type human|agent",
        when: "Mint a token; never paste it into a handoff",
      },
    ];
  }

  if (field === "human-name" && (command === undefined || command === "start" || command === "up")) {
    return [
      { command: "campfire --human-name <name>", when: "Record the operator in a terminal" },
      { command: "campfire onboard --help", when: "Non-interactive first-run path" },
    ];
  }

  if (nextAction !== undefined) {
    const workspaceId = typeof details.workspaceId === "string" ? details.workspaceId : undefined;
    const mapped = commandForNextAction(nextAction, workspaceId === undefined ? undefined : { workspaceId });
    if (mapped !== undefined) {
      return [{ command: mapped, when: nextAction }];
    }
  }

  if (error.code === "ParticipantRequired") {
    return [
      {
        command: "campfire invite <workspaceId> --actor <id> --type human|agent --role member",
        when: "Grant membership, then join",
      },
    ];
  }

  if (
    command !== undefined &&
    isKnownCommand(command) &&
    (error.message.startsWith("Missing required") || field !== undefined)
  ) {
    return [{ command: `campfire ${command} --help`, when: "See required arguments for this command" }];
  }

  return [];
}

/**
 * Render a CLI failure for the process boundary.
 *
 * Human mode keeps the stable `[Code] message` first line. Under `--json`
 * failures are machine-readable too: a structured error object on stderr
 * (stdout stays reserved for the success payload) with exit code 1 upstream.
 */
export function formatCliFailure(
  error: unknown,
  options?: { json?: boolean; command?: string },
): string {
  const next = nextStepsForError(error, options?.command);
  if (options?.json === true) {
    if (error instanceof CampfireError) {
      const details = error.details;
      const payload: {
        error: { code: string; message: string; details?: Record<string, unknown> };
        next?: CliNextStep[];
      } = {
        error:
          details === undefined
            ? { code: error.code, message: error.message }
            : { code: error.code, message: error.message, details },
      };
      if (next.length > 0) payload.next = next;
      return JSON.stringify(payload);
    }
    const message = error instanceof Error ? error.message : String(error);
    return JSON.stringify({ error: { code: "InternalError", message } });
  }
  const head =
    error instanceof CampfireError
      ? `[${error.code}] ${error.message}`
      : error instanceof Error
        ? error.message
        : String(error);
  if (next.length === 0) return head;
  return [head, "Next:", ...next.map((step) => `  ${step.command}`)].join("\n");
}

export const SEED_RESET_WARNING =
  "SEED NOTE: --reset deleted the database file and its -wal/-shm sidecars. This is the demo fixture, not a new operator workspace. Real first run: campfire onboard";
