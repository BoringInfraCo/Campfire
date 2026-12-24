/**
 * Cross-workspace Needs you inbox and live shared-session presence.
 *
 * Pure helpers shared by the SQLite service and the D1 async service.
 * Attention items come from the existing orientation needsYou derivation.
 * Shared-session watchState comes from Core `deriveSessionWatchState`.
 * Unshared sessions never enter these projections.
 */
import { ValidationError } from "../domain/errors.js";
import { clampBoundedLimit, MAX_PAGE_SIZE } from "../domain/context-policy.js";
import { boundWatchText, type SessionWatchState } from "../domain/session-watch.js";
import type { AttentionItem } from "./service.js";

export const NEEDS_YOU_DEFAULT_LIMIT = 25;
export const NEEDS_YOU_MAX_LIMIT = MAX_PAGE_SIZE;
export const NEEDS_YOU_CURSOR_PREFIX = "ny1." as const;

export interface ListNeedsYouInput {
  limit?: number;
  cursor?: string;
}

export interface NeedsYouInboxItem {
  workspaceId: string;
  workspaceName: string;
  kind: string;
  id: string;
  summary: string;
  status: string;
  reason: string;
  sessionId?: string;
  watchState?: SessionWatchState;
}

export interface NeedsYouInboxResult {
  items: NeedsYouInboxItem[];
  nextCursor: string | null;
  truncated: boolean;
  workspacesRead: number;
}

export interface ListWorkspacePresenceInput {
  workspaceId: string;
}

export interface WorkspacePresencePerson {
  actorId: string;
  name: string;
  sessionId: string;
  watchState: "live";
}

export interface WorkspacePresenceResult {
  workspaceId: string;
  people: WorkspacePresencePerson[];
}

interface NeedsYouCursor {
  v: 1;
  actorType: "human" | "agent";
  actorId: string;
  limit: number;
  last: { workspaceId: string; kind: string; id: string };
}

export function validateNeedsYouLimit(limit: number | undefined): number {
  return clampBoundedLimit(limit, NEEDS_YOU_DEFAULT_LIMIT, NEEDS_YOU_MAX_LIMIT);
}

export function attentionItemToInboxItem(
  workspaceId: string,
  workspaceName: string,
  item: AttentionItem,
): NeedsYouInboxItem {
  return {
    workspaceId,
    workspaceName,
    kind: item.kind,
    id: item.id,
    summary: item.summary,
    status: item.status,
    reason: item.reason,
  };
}

export function sharedSessionToInboxItem(input: {
  workspaceId: string;
  workspaceName: string;
  sessionId: string;
  summary: string;
  watchState: SessionWatchState;
}): NeedsYouInboxItem {
  return {
    workspaceId: input.workspaceId,
    workspaceName: input.workspaceName,
    kind: "shared_session",
    id: input.sessionId,
    summary: boundWatchText(input.summary),
    status: input.watchState,
    reason: "shared_session",
    sessionId: input.sessionId,
    watchState: input.watchState,
  };
}

export function encodeNeedsYouCursor(cursor: NeedsYouCursor): string {
  return `${NEEDS_YOU_CURSOR_PREFIX}${Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url")}`;
}

export function decodeNeedsYouCursor(
  token: string,
  binding: { actorType: "human" | "agent"; actorId: string; limit: number },
): NeedsYouCursor {
  if (typeof token !== "string" || !token.startsWith(NEEDS_YOU_CURSOR_PREFIX)) {
    throw new ValidationError("Cursor is malformed", { field: "cursor" });
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(token.slice(NEEDS_YOU_CURSOR_PREFIX.length), "base64url").toString("utf8"));
  } catch {
    throw new ValidationError("Cursor is malformed", { field: "cursor" });
  }
  if (typeof parsed !== "object" || parsed === null) {
    throw new ValidationError("Cursor is malformed", { field: "cursor" });
  }
  const cursor = parsed as Record<string, unknown>;
  const last = cursor.last;
  if (
    cursor.v !== 1 ||
    (cursor.actorType !== "human" && cursor.actorType !== "agent") ||
    typeof cursor.actorId !== "string" ||
    cursor.actorId.length === 0 ||
    typeof cursor.limit !== "number" ||
    !Number.isInteger(cursor.limit) ||
    typeof last !== "object" ||
    last === null
  ) {
    throw new ValidationError("Cursor is malformed", { field: "cursor" });
  }
  const lastRecord = last as Record<string, unknown>;
  if (
    typeof lastRecord.workspaceId !== "string" ||
    lastRecord.workspaceId.length === 0 ||
    typeof lastRecord.kind !== "string" ||
    lastRecord.kind.length === 0 ||
    typeof lastRecord.id !== "string" ||
    lastRecord.id.length === 0
  ) {
    throw new ValidationError("Cursor is malformed", { field: "cursor" });
  }
  if (
    cursor.actorType !== binding.actorType ||
    cursor.actorId !== binding.actorId ||
    cursor.limit !== binding.limit
  ) {
    throw new ValidationError("Cursor does not match this request", { field: "cursor" });
  }
  return {
    v: 1,
    actorType: cursor.actorType,
    actorId: cursor.actorId,
    limit: cursor.limit,
    last: {
      workspaceId: lastRecord.workspaceId,
      kind: lastRecord.kind,
      id: lastRecord.id,
    },
  };
}

export function pageNeedsYouInbox(input: {
  items: NeedsYouInboxItem[];
  limit: number;
  cursor?: string;
  actorType: "human" | "agent";
  actorId: string;
  workspacesRead: number;
  attentionIncomplete: boolean;
}): NeedsYouInboxResult {
  const decoded =
    input.cursor === undefined
      ? undefined
      : decodeNeedsYouCursor(input.cursor, {
          actorType: input.actorType,
          actorId: input.actorId,
          limit: input.limit,
        });
  let start = 0;
  if (decoded !== undefined) {
    const index = input.items.findIndex(
      (item) =>
        item.workspaceId === decoded.last.workspaceId &&
        item.kind === decoded.last.kind &&
        item.id === decoded.last.id,
    );
    if (index === -1) {
      throw new ValidationError("Cursor does not match this request", { field: "cursor" });
    }
    start = index + 1;
  }
  const page = input.items.slice(start, start + input.limit);
  const more = start + page.length < input.items.length;
  const last = page.at(-1);
  return {
    items: page,
    nextCursor:
      more && last !== undefined
        ? encodeNeedsYouCursor({
            v: 1,
            actorType: input.actorType,
            actorId: input.actorId,
            limit: input.limit,
            last: { workspaceId: last.workspaceId, kind: last.kind, id: last.id },
          })
        : null,
    truncated: more || input.attentionIncomplete,
    workspacesRead: input.workspacesRead,
  };
}

export function livePresencePeople(
  rows: Array<{ actorId: string; name: string; sessionId: string; watchState: SessionWatchState }>,
): WorkspacePresencePerson[] {
  return rows
    .filter((row) => row.watchState === "live")
    .map((row) => ({
      actorId: row.actorId,
      name: row.name,
      sessionId: row.sessionId,
      watchState: "live" as const,
    }))
    .sort((left, right) => left.actorId.localeCompare(right.actorId) || left.sessionId.localeCompare(right.sessionId));
}
