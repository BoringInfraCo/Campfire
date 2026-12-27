/**
 * Human work-history rendering for campfire changes.
 *
 * Draws recorded Contributions as a timeline and overlays only the object ids
 * those Contributions already stored. This is not a Git log, and it never
 * infers a relationship from commit-message similarity.
 */
import type { Contribution } from "../domain/types.js";
import type { WorkspaceChangesResult } from "./projections.js";
import { formatPayloadFields } from "./projections.js";
import { dim, glyph, readCliTermCaps, stripTerminalControls, type CliTermCaps } from "./term.js";

function clean(value: string): string {
  return stripTerminalControls(value);
}

function recordedAssociation(contribution: Contribution): string {
  return `recorded  ${clean(contribution.objectType)}  ${clean(contribution.objectId)}`;
}

export function formatWorkspaceWorkHistory(
  result: WorkspaceChangesResult,
  caps: CliTermCaps = readCliTermCaps(),
): string {
  const lines: string[] = [
    "Campfire work history",
    `Workspace  ${clean(result.workspaceId)}`,
  ];
  if (result.fromCursor !== undefined) lines.push(`From       ${clean(result.fromCursor)}`);
  if (result.toCursor !== undefined) lines.push(`Cursor     ${clean(result.toCursor)}`);
  lines.push("Recorded contributions. Not a Git log. Associations are stored object ids only.");
  if (result.items.length === 0) {
    lines.push(result.fromCursor === undefined ? "Changes    none recorded" : `Changes    no changes after ${clean(result.fromCursor)}`);
    return lines.join("\n");
  }
  const note = result.truncated ? "; truncated" : "";
  lines.push(`Changes    ${result.items.length} contribution${result.items.length === 1 ? "" : "s"}${note}`);
  lines.push("");
  const node = caps.ascii ? "o" : "●";
  const stem = caps.ascii ? "|" : "│";
  result.items.forEach((item, index) => {
    const payload = formatPayloadFields(item);
    lines.push(`  ${node}  ${clean(item.id)}  ${clean(item.action)}  ${clean(item.objectType)}  ${clean(item.objectId)}`);
    lines.push(`  ${stem}    ${clean(item.actor.actorType)}:${clean(item.actor.actorId)}  ${clean(item.createdAt)}`);
    lines.push(`  ${stem}    ${recordedAssociation(item)}`);
    if (payload !== undefined) lines.push(`  ${stem}    ${clean(payload)}`);
    if (index < result.items.length - 1) lines.push(`  ${stem}`);
  });
  lines.push("");
  lines.push(dim("No relationship was inferred from commit-message similarity.", caps));
  lines.push(dim(`  ${glyph("todo", caps)} Drill down with campfire inspect or campfire activity.`, caps));
  return lines.join("\n");
}
