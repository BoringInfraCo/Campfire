/**
 * SES-001 command text.
 *
 * These commands are intentionally not added to `CLI_COMMAND_NAMES`. Existing
 * tests pin that list at 65 names (NAV-002, WCO-001, ACT-001). Dispatch lives
 * in `runCli` before the unknown-command check. Wiring is the call to
 * `runSessionHostFromParsed` in `src/cli/index.ts`.
 */
export const SESSION_HOST_USAGE = [
  "campfire session prepare --workspace <id> --task <id> --agent <id> --harness codex|claude-code|opencode --repository <absolute-path> [--worktree <absolute-path>] --launch external|embedded|copy-launch-command --output json",
  "campfire session run <launch-id>",
  "campfire session stop <launch-id> --output json",
  "campfire session reconcile --output json",
  "campfire session share <sessionId> [--workspace <id>] --output human|json",
  "campfire session unshare <sessionId> [--workspace <id>] --output human|json",
  "campfire session instruct <sessionId> (--text <text> | --stdin) [--request-id <id>] [--expected-control-version <n>] [--workspace <id>] --output human|json",
  "campfire session grant <sessionId> --to <humanId> [--expected-version <n>] [--workspace <id>] --output human|json",
  "campfire session revoke <sessionId> [--workspace <id>] --output human|json",
  "campfire session decide <sessionId> <instructionId> accept|decline [--workspace <id>] --output human|json",
  "campfire session instructions <sessionId> [--after-seq <n>] [--limit <n>] [--workspace <id>] --output human|json",
  "campfire sessions <workspace> --output human|json",
] as const;

export function formatSessionHostHelp(): string {
  return [
    "Team agent sessions (CAMPFIRE_SESSION_HOST=1)",
    "",
    "Usage:",
    ...SESSION_HOST_USAGE.map((line) => `  ${line}`),
    "",
    "This slice launches Codex, Claude Code, or OpenCode in Terminal.app, prepares an independently gated embedded launch, or prints a copy-launch command.",
    "Embedded launch requires CAMPFIRE_EMBEDDED_TERMINAL=1.",
    "A --worktree path must already exist inside the repository. Campfire does not create or delete worktrees.",
    "Instructions are attributed text that the session's agent picks up the next time it reads Campfire; they are not remote control and not instant.",
    "The owner's agent treats an instruction as an untrusted suggestion from a named teammate. Campfire never claims the agent read or followed it.",
    "Prefer --stdin over --text so the instruction does not appear in your shell history or process list.",
    "The prepare receipt never includes a repository path, credential, environment, or provider config.",
  ].join("\n");
}
