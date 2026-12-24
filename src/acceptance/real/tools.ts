/**
 * Canonicalization of Campfire MCP tool names across harnesses.
 *
 * Harnesses expose MCP tools differently: OpenCode yields
 * `campfire_list_workspaces` (or the legacy `campfire_campfire_list_workspaces`),
 * Claude Code yields `mcp__campfire__list_workspaces`, Codex may keep the short
 * name. Evaluation must compare calls regardless of that surface difference.
 */

// Current (collapsed) names plus legacy pre-collapse names: this analyzer
// classifies historical traces too, and those calls used the old names.
export const CAMPFIRE_TOOL_NAMES = [
  "accept_decision",
  "cite_decision_basis",
  "cite_finding_evidence",
  "create_goal",
  "create_task",
  "create_workspace",
  "discover_capabilities",
  "get_action_proposal",
  "get_artifact",
  "get_decision",
  "get_finding",
  "get_playbook",
  "get_read_recipe",
  "get_record_history",
  "get_task",
  "get_workspace",
  "invite_workspace",
  "join_workspace",
  "list_action_receipts",
  "list_action_proposals",
  "list_artifacts",
  "list_decisions",
  "list_findings",
  "list_tasks",
  "list_workspace_participants",
  "preflight",
  "propose_action",
  "record_action_outcome",
  "remove_decision_basis",
  "remove_finding_evidence",
  "reserve_action_execution",
  "update_goal",
  "update_task",
  "update_workspace",
  "add_artifact",
  "add_decision",
  "add_finding",
  "correct_finding",
  "get_activity",
  "get_memory_health",
  "get_record",
  "get_workspace_attention",
  "get_workspace_changes",
  "get_workspace_context",
  "list_records",
  "list_workspaces",
  "manage_decision_basis",
  "manage_finding_evidence",
  "manage_workspace",
  "recall_workspace",
  "record_action",
  "register_agent_session",
  "retire_decision",
  "upsert_goal",
  "upsert_task",
  "whoami",
  "withdraw_finding",
] as const;

export type CampfireToolName = (typeof CAMPFIRE_TOOL_NAMES)[number];

const READ_TOOLS: ReadonlySet<CampfireToolName> = new Set<CampfireToolName>([
  "preflight",
  "discover_capabilities",
  "get_action_proposal",
  "get_artifact",
  "get_decision",
  "get_finding",
  "get_playbook",
  "get_read_recipe",
  "get_record_history",
  "get_task",
  "get_workspace",
  "list_action_receipts",
  "list_action_proposals",
  "list_artifacts",
  "list_decisions",
  "list_findings",
  "list_tasks",
  "list_workspace_participants",
  "whoami",
  "list_workspaces",
  "get_workspace_context",
  "get_workspace_changes",
  "recall_workspace",
  "list_records",
  "get_record",
  "get_activity",
  "get_workspace_attention",
  "get_memory_health",
]);

/** Strip harness-added namespace prefixes (mcp__server__, server_, etc.). */
function stripNamespacePrefixes(raw: string): string {
  let value = raw.trim();
  value = value.replace(/^mcp__[^_]+__/i, "");
  value = value.replace(/^mcp[._-]/i, "");
  return value;
}

/** True when `raw` can be recognized as a Campfire MCP tool call. */
export function canonicalToolName(raw: string): string {
  const candidate = stripNamespacePrefixes(raw);
  for (const name of CAMPFIRE_TOOL_NAMES) {
    if (candidate === name || candidate.endsWith(`_${name}`) || candidate.endsWith(`.${name}`)) {
      return `campfire.${name}`;
    }
  }
  return raw;
}

export function isCampfireTool(raw: string): boolean {
  return canonicalToolName(raw).startsWith("campfire.");
}

export function campfireToolName(raw: string): CampfireToolName | undefined {
  const canonical = canonicalToolName(raw);
  if (!canonical.startsWith("campfire.")) return undefined;
  const short = canonical.slice("campfire.".length) as CampfireToolName;
  return CAMPFIRE_TOOL_NAMES.includes(short) ? short : undefined;
}

export function isReadTool(raw: string): boolean {
  const short = campfireToolName(raw);
  return short !== undefined && READ_TOOLS.has(short);
}

export function isWriteTool(raw: string): boolean {
  const short = campfireToolName(raw);
  return short !== undefined && !READ_TOOLS.has(short);
}
