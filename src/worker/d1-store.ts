/**
 * D1 implementation of the CampfireStore boundary.
 *
 * Async counterpart to `src/store/sqlite-store.ts` (better-sqlite3, sync).
 * Same tables/columns/ordering, same mapping semantics; only the driver
 * differs (`env.DB.prepare/bind/all/run/batch/exec`). The local SQLite path
 * is untouched — D1 lives alongside it for Workers.
 *
 * Layering (AGENTS.md invariant 7): domain/service depend on the store
 * boundary, never on D1 details. No new domain entities.
 */
import { normalizeDeliveryLimit } from "../bridge/retry.js";
import { mapShare, type AgentSessionShareRow } from "../store/agent-session-share-schema.js";
import type { AgentSessionRuntimeReport, SessionFailureKind, SessionRuntimeState } from "../domain/session-runtime.js";
import type {
  ActorType,
  ActorToken,
  Agent,
  AgentSession,
  Artifact,
  ArtifactType,
  Contribution,
  ContributionAction,
  ContributionObjectType,
  Decision,
  DecisionStatus,
  Finding,
  Goal,
  GoalStatus,
  Human,
  Organization,
  ParticipantRole,
  Provenance,
  Task,
  TaskStatus,
  Team,
  Workspace,
  WorkspaceInvite,
  WorkspaceParticipant,
  WorkspaceStatus,
} from "../domain/types.js";
import type {
  CampfireStore,
  DecisionPatch,
  GoalPatch,
  TaskPatch,
  WorkspaceCreateRequest,
  WorkspaceCreateSessionClaim,
  WorkspacePatch,
} from "../store/store.js";
import type {
  DomainEventRecord,
  WebhookDeliveryCounts,
  WebhookDeliveryRecord,
  WebhookDeliveryStatus,
} from "../domain/events.js";
import { Conflict, ValidationError } from "../domain/errors.js";
import type { D1Database, D1PreparedStatement } from "./d1-types.js";
import { CAMPFIRE_D1_SCHEMA_SQL } from "./schema.js";
import { ENROLLMENT_ISSUE_REQUEST_COLUMN_SQL, V13_SQL } from "../store/enrollment-issue-request-schema.js";
import { V14_SQL } from "../store/workspace-create-request-schema.js";
import { V15_SQL } from "../store/workspace-create-session-claim-schema.js";
import { V16_SQL } from "../store/agent-session-share-schema.js";
import { SESSION_OBSERVED_TITLE_COLUMN_SQL } from "../store/session-runtime-schema.js";
import {
  DECIDE_ACCEPT_SQL, DECIDE_DECLINE_SQL, EXPIRE_OPEN_INSTRUCTIONS_SQL, INSERT_INSTRUCTION_SQL, REDACT_ALL_INSTRUCTIONS_SQL,
  REDACT_INSTRUCTION_SQL, SELECT_OPEN_INSTRUCTIONS_SQL, SETTLE_INSTRUCTION_SQL, SET_CONTROL_SQL, V17_SQL, deliverInstructionsSql,
  insertInstructionParams, isInstructionRequestConflict, isInstructionSeqConflict, mapControl, mapInstruction, setControlParams,
  type AgentSessionControlRow, type AgentSessionInstructionRow,
} from "../store/agent-session-instruction-schema.js";
import { issueEnrollmentStatements, revokeEnrollmentStatements, declineEnrollmentStatements, provisionEnrollmentStatements, provisionOwnedAgentStatements,
  LIST_ACTIVE_ENROLLMENT_INVITATIONS_SQL, ENROLLMENT_BY_ISSUE_REQUEST_SQL, isIssueRequestConflict, mapEnrollmentInvitation, mapOwnedAgentEnrollment, type EnrollmentStatement, type EnrollmentInvitationRow, type OwnedAgentEnrollmentRow } from "../store/enrollment-sql.js";
import {
  ATTENTION_TIP_SQL,
  assembleAttentionSnapshot,
  attentionScanStatements,
  type AttentionCountSqlRow,
  type AttentionScanResult,
  type AttentionTipSqlRow,
} from "../store/attention-queries.js";
import { ATTENTION_D1_BRACKET_ATTEMPTS, ATTENTION_RECOVERY_CODES, ATTENTION_NEXT_ACTIONS } from "../domain/attention.js";
import {
  MEMORY_HEALTH_DECISIONS_SQL,
  MEMORY_HEALTH_FINDINGS_SQL,
  MEMORY_HEALTH_PROPOSALS_SQL,
  MEMORY_HEALTH_TASKS_SQL,
  MEMORY_HEALTH_TIP_SQL,
  assembleMemoryHealthRows,
  mapMemoryHealthTip,
  type DecisionJoinRow,
  type FindingJoinRow,
  type MemoryHealthTipRow,
  type ProposalJoinRow,
  type TaskJoinRow,
} from "../store/memory-health-queries.js";
import {
  asCorrectionConflict,
  citationInsertParams,
  decisionClaimStatements,
  decisionCorrectionFields,
  decisionInsertParams,
  evidenceInsertParams,
  findingClaimStatements,
  findingCorrectionFields,
  findingInsertParams,
  INSERT_DECISION_CITATION_SQL,
  INSERT_DECISION_SQL,
  INSERT_FINDING_EVIDENCE_SQL,
  INSERT_FINDING_SQL,
  listDecisionCitationsSql,
  listFindingEvidenceSql,
  listStaleCitedFindingIdsSql,
  mapCitation,
  mapEvidence,
  type CitationRow,
  type EvidenceRow,
} from "../store/correction-records.js";
import {
  ACTION_MUTATION_RECEIPT_INSERT_SQL,
  ACTION_PROPOSAL_INSERT_SQL,
  ACTION_RECEIPT_INSERT_SQL,
  GITHUB_INGRESS_DELIVERY_INSERT_SQL,
  GITHUB_INGRESS_RECEIPT_INSERT_SQL,
  GITHUB_SOURCE_BINDING_INSERT_SQL,
  actionMutationReceiptParams,
  actionProposalInsertParams,
  actionProposalUpdateStatement,
  actionReceiptInsertParams,
  githubIngressDeliveryParams,
  githubIngressReceiptParams,
  githubSourceBindingParams,
  mapActionMutationReceipt,
  mapActionProposal,
  mapActionReceipt,
  mapGithubIngressDelivery,
  mapGithubIngressReceipt,
  mapGithubSourceBinding,
  type ActionMutationReceiptRow,
  type ActionProposalRow,
  type ActionReceiptRow,
  type GithubIngressDeliveryRow,
  type GithubIngressReceiptRow,
  type GithubSourceBindingRow,
} from "../store/action-proposal-records.js";
import {
  contributionsBeforeSql,
  contributionsSinceSql,
  countByStatusSql,
  countContributionsPageSql,
  countContributionsSinceSql,
  countDecisionsSql,
  countFindingsSql,
  countHistoricalFindingsSql,
  countRowsSql,
  countParticipantsSql,
  countRecordHistorySql,
  countTasksSql,
  mapListedParticipant,
  pageArtifactsSql,
  pageContributionsSql,
  pageDecisionsSql,
  pageFindingsSql,
  pageParticipantsSql,
  pageRecordHistorySql,
  pageTasksSql,
  recentContributionsSql,
  takeLimitPlusOne,
  type ObjectPage,
  type ParticipantPageRow,
  countWorkspaceMessagesSql,
  pageWorkspaceMessagesSql,
} from "../store/context-queries.js";
import {
  INSERT_MESSAGE_REFERENCE_SQL,
  INSERT_WORKSPACE_MESSAGE_SQL,
  mapMessageReference,
  mapWorkspaceMessage,
  messageReferenceInsertParams,
  workspaceMessageInsertParams,
  type MessageReferenceRow,
  type WorkspaceMessageRow,
} from "../store/conversation-records.js";
import {
  countRecallDecisionSetSql,
  countRecallSectionSql,
  mapRecallDecisionMemberRow,
  mapRecallGoalRow,
  mapRecallHitRow,
  recallDecisionSetSql,
  recallGoalSql,
  recallSectionSql,
} from "../store/recall-queries.js";

function asBufferedWriteConflict(error: unknown): unknown {
  const mapped = asCorrectionConflict(error);
  if (mapped instanceof Conflict) return mapped;
  const message =
    typeof error === "object" && error !== null && "message" in error && typeof error.message === "string"
      ? error.message
      : "";
  // claimOne/deleteOne CHECK guard: the buffered UPDATE matched no row.
  if (/campfire_delete_guard/i.test(message)) {
    return new Conflict("The record changed before this write could commit", { recoveryCode: "revision_mismatch" });
  }
  // ACT-001 parity with the SQLite store, which maps these writes to typed
  // conflicts: the service replays equal mutation input from the stored
  // receipt and surfaces the typed conflict otherwise.
  const constraint = /unique constraint failed/i.test(message) ||
    /primary key/i.test(message) ||
    /already exists/i.test(message);
  if (constraint) {
    // `action_receipts` is a substring of `action_mutation_receipts`: match
    // the longer table name first.
    if (/action_mutation_receipts/i.test(message)) {
      return new Conflict("This requestKey was already used with different input; use a new requestKey", {
        recoveryCode: "request_key_conflict",
        recovery: "Retry with a fresh requestKey, or replay the exact original input.",
      });
    }
    if (/action_target_reservations/i.test(message)) {
      return new Conflict("A provider target in this workspace is already reserved", {
        recoveryCode: "target_already_reserved",
        recovery: "A new provider run/attempt needs a new proposal and approval.",
      });
    }
    if (/action_receipts/i.test(message)) {
      return new Conflict("Duplicate action receipt for this proposal", {
        recoveryCode: "receipt_already_recorded",
      });
    }
  }
  return mapped;
}

function deviceMirrorIsLocal(): ValidationError {
  return new ValidationError("Device session mirror is local only", { field: "profile" });
}

/** Async mirror of `CampfireStore`: identical shape, Promise returns. */
export type AsyncCampfireStore = Omit<
  {
    [K in keyof CampfireStore]: CampfireStore[K] extends (...args: infer A) => infer R
      ? (...args: A) => Promise<Awaited<R>>
      : never;
  },
  "transaction" | "close"
> & {
  transaction<T>(fn: () => Promise<T>): Promise<T>;
  close(): Promise<void>;
};

interface OrganizationRow {
  id: string;
  name: string;
  created_at: string;
}

interface TeamRow {
  id: string;
  organization_id: string;
  name: string;
  created_at: string;
}

interface HumanRow {
  id: string;
  team_id: string;
  display_name: string;
  external_identity: string | null;
  created_at: string;
}

interface AgentRow {
  id: string;
  team_id: string;
  human_id: string | null;
  name: string;
  harness: string;
  model: string | null;
  instance_metadata: string | null;
  created_at: string;
}

interface AgentSessionRow {
  id: string;
  agent_id: string;
  human_id: string;
  workspace_id: string;
  harness: string;
  started_at: string;
  ended_at: string | null;
  task_id: string | null;
  /** migrations/0019. Written only by a publication import. */
  observed_title?: string | null;
}

interface AgentSessionRuntimeRow {
  session_id: string;
  workspace_id: string;
  task_id: string;
  state: string;
  origin: string;
  sequence: number;
  reported_at: string;
  expires_at: string | null;
  exit_code: number | null;
  failure_kind: string | null;
}

interface WorkspaceCreateRequestRow {
  actor_id: string;
  actor_type: string;
  request_id: string;
  body_digest: string;
  workspace_id: string;
  created_at: string;
}

interface WorkspaceCreateSessionClaimRow {
  agent_id: string;
  workspace_id: string;
  session_id: string;
  created_at: string;
}

interface WorkspaceRow {
  id: string;
  team_id: string;
  name: string;
  description: string | null;
  status: string;
  created_by_actor_id: string;
  created_by_actor_type: string;
  created_at: string;
  updated_at: string;
}

interface ParticipantRow {
  workspace_id: string;
  actor_id: string;
  actor_type: string;
  role: string;
  joined_at: string;
}

interface GoalRow {
  id: string;
  workspace_id: string;
  title: string;
  description: string | null;
  status: string;
  created_by_actor_id: string;
  created_by_actor_type: string;
  agent_session_id: string | null;
  created_at: string;
  updated_at: string;
}

interface TaskRow {
  id: string;
  workspace_id: string;
  title: string;
  description: string | null;
  status: string;
  assignee_actor_id: string | null;
  assignee_actor_type: string | null;
  created_by_actor_id: string;
  created_by_actor_type: string;
  agent_session_id: string | null;
  created_at: string;
  updated_at: string;
}

interface FindingRow {
  id: string;
  workspace_id: string;
  summary: string;
  detail: string | null;
  confidence: number | null;
  source_artifact_id: string | null;
  created_by_actor_id: string;
  created_by_actor_type: string;
  agent_session_id: string | null;
  created_at: string;
  currentness?: string | null;
  predecessor_id?: string | null;
  successor_id?: string | null;
  correction_reason?: string | null;
  corrected_by_actor_id?: string | null;
  corrected_by_actor_type?: string | null;
  corrected_session_id?: string | null;
  corrected_at?: string | null;
}

interface DecisionRow {
  id: string;
  workspace_id: string;
  summary: string;
  rationale: string | null;
  status: string;
  approved_by_actor_id: string | null;
  approved_by_actor_type: string | null;
  created_by_actor_id: string;
  created_by_actor_type: string;
  agent_session_id: string | null;
  created_at: string;
  updated_at: string;
  predecessor_id?: string | null;
  successor_id?: string | null;
  supersede_reason?: string | null;
  superseded_by_actor_id?: string | null;
  superseded_by_actor_type?: string | null;
  superseded_session_id?: string | null;
  superseded_at?: string | null;
}

interface ArtifactRow {
  id: string;
  workspace_id: string;
  type: string;
  title: string;
  uri_or_path: string;
  metadata: string | null;
  created_by_actor_id: string;
  created_by_actor_type: string;
  agent_session_id: string | null;
  created_at: string;
}

interface ContributionRow {
  id: string;
  workspace_id: string;
  actor_id: string;
  actor_type: string;
  agent_session_id: string | null;
  action: string;
  object_type: string;
  object_id: string;
  payload: string | null;
  append_position: number | bigint | string;
  created_at: string;
}

interface ActorTokenRow {
  id: string;
  actor_id: string;
  actor_type: string;
  token_hash: string;
  created_at: string;
  revoked_at: string | null;
}

interface WorkspaceInviteRow {
  id: string;
  workspace_id: string;
  actor_id: string;
  actor_type: string;
  role: string;
  invited_by_actor_id: string;
  invited_by_actor_type: string;
  created_at: string;
  consumed_at: string | null;
}

interface DomainEventRow {
  id: string;
  spec_version: string;
  type: string;
  occurred_at: string;
  workspace_id: string;
  actor_id: string;
  actor_type: string;
  subject_type: string;
  subject_id: string;
  summary: string;
  data: string;
  body: string;
  contribution_id: string;
  agent_session_id: string | null;
  on_behalf_of_actor_id: string | null;
  on_behalf_of_actor_type: string | null;
  created_at: string;
}

interface WebhookDeliveryRow {
  id: string;
  event_id: string;
  bridge_id: string;
  status: string;
  attempt_count: number;
  next_attempt_at: string | null;
  claimed_at: string | null;
  claim_token: string | null;
  last_error: string | null;
  delivered_at: string | null;
  config_fingerprint: string | null;
  created_at: string;
  updated_at: string;
}

function parseJson(value: string | null): Record<string, unknown> | undefined {
  if (value === null) return undefined;
  return JSON.parse(value) as Record<string, unknown>;
}

function provenanceOf(row: {
  created_by_actor_id: string;
  created_by_actor_type: string;
  agent_session_id: string | null;
  created_at: string;
}): Provenance {
  return {
    createdBy: {
      actorId: row.created_by_actor_id,
      actorType: row.created_by_actor_type as ActorType,
    },
    agentSessionId: row.agent_session_id ?? undefined,
    createdAt: row.created_at,
  };
}

function mapOrganization(row: OrganizationRow): Organization {
  return { id: row.id, name: row.name, createdAt: row.created_at };
}

function mapTeam(row: TeamRow): Team {
  return { id: row.id, organizationId: row.organization_id, name: row.name, createdAt: row.created_at };
}

function mapHuman(row: HumanRow): Human {
  return {
    id: row.id,
    teamId: row.team_id,
    displayName: row.display_name,
    externalIdentity: row.external_identity ?? undefined,
    createdAt: row.created_at,
  };
}

function mapAgent(row: AgentRow): Agent {
  return {
    id: row.id,
    teamId: row.team_id,
    humanId: row.human_id ?? undefined,
    name: row.name,
    harness: row.harness,
    model: row.model ?? undefined,
    instanceMetadata: parseJson(row.instance_metadata),
    createdAt: row.created_at,
  };
}

function mapAgentSession(row: AgentSessionRow): AgentSession {
  return {
    id: row.id,
    agentId: row.agent_id,
    humanId: row.human_id,
    workspaceId: row.workspace_id,
    taskId: row.task_id ?? undefined,
    harness: row.harness,
    startedAt: row.started_at,
    endedAt: row.ended_at ?? undefined,
    ...(row.observed_title == null ? {} : { observedTitle: row.observed_title }),
  };
}

function mapRuntime(row: AgentSessionRuntimeRow): AgentSessionRuntimeReport {
  return {
    sessionId: row.session_id,
    workspaceId: row.workspace_id,
    taskId: row.task_id,
    state: row.state as SessionRuntimeState,
    origin: "local_supervisor",
    sequence: row.sequence,
    reportedAt: row.reported_at,
    expiresAt: row.expires_at ?? undefined,
    exitCode: row.exit_code ?? undefined,
    failureKind: (row.failure_kind ?? undefined) as SessionFailureKind | undefined,
  };
}

function mapWorkspaceCreateRequest(row: WorkspaceCreateRequestRow): WorkspaceCreateRequest {
  return {
    actor: { actorId: row.actor_id, actorType: row.actor_type as ActorType },
    requestId: row.request_id,
    bodyDigest: row.body_digest,
    workspaceId: row.workspace_id,
    createdAt: row.created_at,
  };
}

function mapWorkspaceCreateSessionClaim(row: WorkspaceCreateSessionClaimRow): WorkspaceCreateSessionClaim {
  return {
    agentId: row.agent_id,
    workspaceId: row.workspace_id,
    sessionId: row.session_id,
    createdAt: row.created_at,
  };
}

function mapWorkspace(row: WorkspaceRow): Workspace {
  return {
    id: row.id,
    teamId: row.team_id,
    name: row.name,
    description: row.description ?? undefined,
    status: row.status as WorkspaceStatus,
    createdBy: {
      actorId: row.created_by_actor_id,
      actorType: row.created_by_actor_type as ActorType,
    },
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapParticipant(row: ParticipantRow): WorkspaceParticipant {
  return {
    workspaceId: row.workspace_id,
    actor: { actorId: row.actor_id, actorType: row.actor_type as ActorType },
    role: row.role as ParticipantRole,
    joinedAt: row.joined_at,
  };
}

function mapGoal(row: GoalRow): Goal {
  return {
    ...provenanceOf(row),
    id: row.id,
    workspaceId: row.workspace_id,
    title: row.title,
    description: row.description ?? undefined,
    status: row.status as GoalStatus,
    updatedAt: row.updated_at,
  };
}

function mapTask(row: TaskRow): Task {
  const assignee =
    row.assignee_actor_id !== null && row.assignee_actor_type !== null
      ? { actorId: row.assignee_actor_id, actorType: row.assignee_actor_type as ActorType }
      : undefined;
  return {
    ...provenanceOf(row),
    id: row.id,
    workspaceId: row.workspace_id,
    title: row.title,
    description: row.description ?? undefined,
    status: row.status as TaskStatus,
    assignee,
    updatedAt: row.updated_at,
  };
}

function mapFinding(row: FindingRow): Finding {
  return {
    ...provenanceOf(row),
    id: row.id,
    workspaceId: row.workspace_id,
    summary: row.summary,
    detail: row.detail ?? undefined,
    confidence: row.confidence ?? undefined,
    sourceArtifactId: row.source_artifact_id ?? undefined,
    ...findingCorrectionFields(row),
  };
}

function mapDecision(row: DecisionRow): Decision {
  const approvedBy =
    row.approved_by_actor_id !== null && row.approved_by_actor_type !== null
      ? { actorId: row.approved_by_actor_id, actorType: row.approved_by_actor_type as ActorType }
      : undefined;
  return {
    ...provenanceOf(row),
    id: row.id,
    workspaceId: row.workspace_id,
    summary: row.summary,
    rationale: row.rationale ?? undefined,
    status: row.status as DecisionStatus,
    approvedBy,
    updatedAt: row.updated_at,
    ...decisionCorrectionFields(row),
  };
}

function mapArtifact(row: ArtifactRow): Artifact {
  return {
    ...provenanceOf(row),
    id: row.id,
    workspaceId: row.workspace_id,
    type: row.type as ArtifactType,
    title: row.title,
    uriOrPath: row.uri_or_path,
    metadata: parseJson(row.metadata),
  };
}

function mapContribution(row: ContributionRow): Contribution {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    actor: { actorId: row.actor_id, actorType: row.actor_type as ActorType },
    agentSessionId: row.agent_session_id ?? undefined,
    action: row.action as ContributionAction,
    objectType: row.object_type as ContributionObjectType,
    objectId: row.object_id,
    payload: parseJson(row.payload),
    appendPosition: Number(row.append_position),
    createdAt: row.created_at,
  };
}

function mapActorToken(row: ActorTokenRow): ActorToken {
  return {
    id: row.id,
    actor: { actorId: row.actor_id, actorType: row.actor_type as ActorType },
    tokenHash: row.token_hash,
    createdAt: row.created_at,
    revokedAt: row.revoked_at ?? undefined,
  };
}

function mapWorkspaceInvite(row: WorkspaceInviteRow): WorkspaceInvite {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    actor: { actorId: row.actor_id, actorType: row.actor_type as ActorType },
    role: row.role as ParticipantRole,
    invitedBy: {
      actorId: row.invited_by_actor_id,
      actorType: row.invited_by_actor_type as ActorType,
    },
    createdAt: row.created_at,
    consumedAt: row.consumed_at ?? undefined,
  };
}

function mapDomainEvent(row: DomainEventRow): DomainEventRecord {
  const event: DomainEventRecord = {
    id: row.id,
    specVersion: row.spec_version as DomainEventRecord["specVersion"],
    type: row.type as DomainEventRecord["type"],
    occurredAt: row.occurred_at,
    workspaceId: row.workspace_id,
    actor: {
      actorId: row.actor_id,
      actorType: row.actor_type as DomainEventRecord["actor"]["actorType"],
    },
    subjectType: row.subject_type as DomainEventRecord["subjectType"],
    subjectId: row.subject_id,
    summary: row.summary,
    data: JSON.parse(row.data) as Record<string, unknown>,
    body: row.body,
    contributionId: row.contribution_id,
    createdAt: row.created_at,
  };
  if (row.agent_session_id !== null) event.agentSessionId = row.agent_session_id;
  if (row.on_behalf_of_actor_id !== null && row.on_behalf_of_actor_type !== null) {
    event.onBehalfOf = {
      actorId: row.on_behalf_of_actor_id,
      actorType: "human",
    };
  }
  return event;
}

function mapWebhookDelivery(row: WebhookDeliveryRow): WebhookDeliveryRecord {
  const delivery: WebhookDeliveryRecord = {
    id: row.id,
    eventId: row.event_id,
    bridgeId: row.bridge_id,
    status: row.status as WebhookDeliveryStatus,
    attemptCount: row.attempt_count,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
  if (row.next_attempt_at !== null) delivery.nextAttemptAt = row.next_attempt_at;
  if (row.claimed_at !== null) delivery.claimedAt = row.claimed_at;
  if (row.claim_token !== null) delivery.claimToken = row.claim_token;
  if (row.last_error !== null) delivery.lastError = row.last_error;
  if (row.delivered_at !== null) delivery.deliveredAt = row.delivered_at;
  if (row.config_fingerprint !== null) delivery.configFingerprint = row.config_fingerprint;
  return delivery;
}

function deliveryIsClaimable(row: WebhookDeliveryRow, now: string, leaseBefore: string): boolean {
  if (row.status === "pending") {
    return row.next_attempt_at === null || row.next_attempt_at <= now;
  }
  if (row.status === "delivering") {
    return row.claimed_at !== null && row.claimed_at <= leaseBefore;
  }
  return false;
}

function emptyDeliveryCounts(): WebhookDeliveryCounts {
  return { pending: 0, delivering: 0, delivered: 0, exhausted: 0 };
}

interface RankedRow {
  id: string;
  context_rank: number | bigint | string;
  updated_at?: string | null;
  created_at?: string | null;
}

function readCount(row: { count?: number | bigint | string | null } | undefined): number {
  if (row === undefined || row.count === undefined || row.count === null) return 0;
  return Number(row.count);
}

function rankedPage<TRow extends RankedRow, T>(
  rows: readonly TRow[],
  limit: number,
  total: number,
  mapRow: (row: TRow) => T,
): ObjectPage<T> {
  const page = takeLimitPlusOne(rows, limit);
  const last = page.items[page.items.length - 1];
  return {
    items: page.items.map(mapRow),
    total,
    hasMore: page.hasMore,
    ...(page.hasMore && last
      ? { next: { rank: Number(last.context_rank), at: last.updated_at ?? last.created_at ?? "", id: last.id } }
      : {}),
  };
}

/** The inner LIMIT keeps the newest rows; chronological order puts the extra oldest row first. */
function newestChronologicalWindow<T>(rows: readonly T[], limit: number): { items: T[]; hasMore: boolean } {
  const page = takeLimitPlusOne([...rows].reverse(), limit);
  return { items: [...page.items].reverse(), hasMore: page.hasMore };
}

const CONTRIBUTION_INSERT_SQL = `INSERT INTO contributions (
  id, workspace_id, actor_id, actor_type, agent_session_id, action, object_type, object_id, payload, append_position, created_at
) VALUES (
  ?, ?, ?, ?, ?, ?, ?, ?, ?,
  (SELECT COALESCE(MAX(append_position), 0) + 1 FROM contributions WHERE workspace_id = ?),
  ?
)`;

const APPEND_POSITION_ATTEMPTS = 3;

function instructionRevisionMismatch(): Conflict {
  return new Conflict("The record changed before this write could commit", { recoveryCode: "revision_mismatch" });
}

/** Only a lost race on the per-workspace position is retried. Other constraints propagate. */
function isAppendPositionConflict(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const code = "code" in error && typeof error.code === "string" ? error.code : "";
  const message = "message" in error && typeof error.message === "string" ? error.message : "";
  const constraint = code.startsWith("SQLITE_CONSTRAINT") || /unique constraint failed/i.test(message);
  return constraint && (message.includes("append_position") || message.includes("idx_contributions_workspace_position"));
}

/** Apply the Campfire schema to a D1 database (idempotent). */
export async function migrateD1(db: D1Database): Promise<void> {
  // migrations/0013 (additive column + partial unique index) rides in the same single exec. The
  // column check runs first: on a fresh database the table does not exist yet, so the ALTER is
  // appended after the CREATE TABLE; on an existing one it is added only when the column is missing.
  const present = await db.prepare("SELECT COUNT(*) AS n FROM pragma_table_info('enrollment_invitations') WHERE name = 'issue_request_id'").first<{ n: number }>();
  const alter = (present?.n ?? 0) === 0 ? `${ENROLLMENT_ISSUE_REQUEST_COLUMN_SQL};\n` : "";
  // migrations/0019, added the same way.
  const title = await db.prepare("SELECT COUNT(*) AS n FROM pragma_table_info('agent_sessions') WHERE name = 'observed_title'").first<{ n: number }>();
  const titleAlter = (title?.n ?? 0) === 0 ? `${SESSION_OBSERVED_TITLE_COLUMN_SQL};\n` : "";
  await db.exec(`${CAMPFIRE_D1_SCHEMA_SQL}${alter}${V13_SQL};\n${V14_SQL};\n${V15_SQL};\n${V16_SQL};\n${V17_SQL};\n${titleAlter}`);
}

export function createD1Store(db: D1Database): AsyncCampfireStore {
  let txnDepth = 0;
  let dirty = false;

  async function contributionAnchor(
    workspaceId: string,
    contributionId: string,
  ): Promise<{ occurredAt: string; rowid: number } | undefined> {
    const row = await first<{ entry_rowid: number; workspace_id: string; created_at: string }>(
      "SELECT rowid AS entry_rowid, workspace_id, created_at FROM contributions WHERE id = ?",
      contributionId,
    );
    if (row === undefined || row.workspace_id !== workspaceId) return undefined;
    return { occurredAt: row.created_at, rowid: Number(row.entry_rowid) };
  }
  // Batch commits the state change, Contribution, and domain event atomically; no network inside the transaction.
  const buffered: D1PreparedStatement[] = [];

  function assertReadable(): void {
    if (txnDepth > 0 && dirty) {
      throw new Error("D1 transaction cannot read uncommitted writes");
    }
  }

  async function first<T>(query: string, ...params: unknown[]): Promise<T | undefined> {
    assertReadable();
    const row = await db.prepare(query).bind(...params).first<T>();
    return row ?? undefined;
  }

  async function all<T>(query: string, ...params: unknown[]): Promise<T[]> {
    assertReadable();
    const result = await db.prepare(query).bind(...params).all<T>();
    return result.results;
  }

  async function run(
    query: string,
    ...params: unknown[]
  ): Promise<{ success: boolean; meta?: { changes?: number } }> {
    const statement = db.prepare(query).bind(...params);
    if (txnDepth > 0) {
      buffered.push(statement);
      dirty = true;
      return { success: true };
    }
    return statement.run();
  }

  async function runNow(
    query: string,
    ...params: unknown[]
  ): Promise<{ success: boolean; meta?: { changes?: number } }> {
    return db.prepare(query).bind(...params).run();
  }

  // A buffered D1 delete cannot see meta.changes until the batch commits.
  // The guard insert fails the whole batch when that delete matched no row,
  // so a following contribution cannot commit on its own.
  async function deleteOne(sql: string, ...params: unknown[]): Promise<boolean> {
    if (txnDepth > 0) {
      await runNow(
        `CREATE TEMP TABLE IF NOT EXISTS _campfire_delete_guard (
           n INTEGER NOT NULL CONSTRAINT campfire_delete_guard_one_row CHECK (n = 1)
         )`,
      );
      await run("DELETE FROM _campfire_delete_guard");
      await run(sql, ...params);
      await run("INSERT INTO _campfire_delete_guard (n) SELECT changes()");
      return true;
    }
    const result = await run(sql, ...params);
    return result.meta?.changes === 1;
  }

  // Guarded conditional write for buffered D1 transactions. The `changes()`
  // guard fails the whole batch when the UPDATE matched no row, so a lost
  // revision/status race cannot commit a following write on its own.
  async function claimOne(sql: string, ...params: unknown[]): Promise<boolean> {
    if (txnDepth > 0) {
      await runNow(
        `CREATE TEMP TABLE IF NOT EXISTS _campfire_delete_guard (
           n INTEGER NOT NULL CONSTRAINT campfire_delete_guard_one_row CHECK (n = 1)
         )`,
      );
      await run("DELETE FROM _campfire_delete_guard");
      await run(sql, ...params);
      await run("INSERT INTO _campfire_delete_guard (n) SELECT changes()");
      return true;
    }
    const result = await run(sql, ...params);
    return result.meta?.changes === 1;
  }

  async function applyClaim(statements: { insert: { sql: string; params: unknown[] }; update: { sql: string; params: unknown[] } }): Promise<void> {
    if (txnDepth > 0) {
      await run(statements.insert.sql, ...statements.insert.params);
      await run(statements.update.sql, ...statements.update.params);
      return;
    }
    try {
      await db.batch([
        db.prepare(statements.insert.sql).bind(...statements.insert.params),
        db.prepare(statements.update.sql).bind(...statements.update.params),
      ]);
    } catch (error) {
      throw asCorrectionConflict(error);
    }
  }

  async function executeEnrollment(statements: EnrollmentStatement[]): Promise<boolean> {
    // This operation owns its complete atomic batch. Letting an outer buffer
    // defer it would break its claim result and could split administrative state.
    if (txnDepth !== 0) throw new Error("Enrollment provisioning cannot nest inside a buffered D1 transaction");
    const prepared = statements.map((statement) => db.prepare(statement.sql).bind(...statement.values));
    let results: unknown[] = [];
    for (let attempt = 0; attempt < APPEND_POSITION_ATTEMPTS; attempt += 1) {
      try {
        results = await db.batch(prepared);
        break;
      } catch (error) {
        if (!isAppendPositionConflict(error) || attempt === APPEND_POSITION_ATTEMPTS - 1) throw error;
      }
    }
    const claim = results[0] as { success?: boolean; meta?: { changes?: number } } | undefined;
    if (claim?.success !== true) throw new Error("Enrollment persistence failed");
    return claim.meta?.changes === 1;
  }

  return {
    async createOrganization(organization) {
      await run("INSERT INTO organizations (id, name, created_at) VALUES (?, ?, ?)",
        organization.id, organization.name, organization.createdAt);
    },

    async getOrganization(id) {
      const row = await first<OrganizationRow>("SELECT * FROM organizations WHERE id = ?", id);
      return row ? mapOrganization(row) : undefined;
    },

    async createTeam(team) {
      await run("INSERT INTO teams (id, organization_id, name, created_at) VALUES (?, ?, ?, ?)",
        team.id, team.organizationId, team.name, team.createdAt);
    },

    async getTeam(id) {
      const row = await first<TeamRow>("SELECT * FROM teams WHERE id = ?", id);
      return row ? mapTeam(row) : undefined;
    },

    async createHuman(human) {
      await run(
        "INSERT INTO humans (id, team_id, display_name, external_identity, created_at) VALUES (?, ?, ?, ?, ?)",
        human.id, human.teamId, human.displayName, human.externalIdentity ?? null, human.createdAt);
    },

    async getHuman(id) {
      const row = await first<HumanRow>("SELECT * FROM humans WHERE id = ?", id);
      return row ? mapHuman(row) : undefined;
    },

    async listHumans(teamId) {
      return (await all<HumanRow>("SELECT * FROM humans WHERE team_id = ? ORDER BY created_at", teamId)).map(mapHuman);
    },

    async countHumans() {
      const row = await first<{ count: number }>("SELECT COUNT(*) AS count FROM humans");
      return row?.count ?? 0;
    },

    async createAgent(agent) {
      await run(
        "INSERT INTO agents (id, team_id, human_id, name, harness, model, instance_metadata, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        agent.id, agent.teamId, agent.humanId ?? null, agent.name, agent.harness,
        agent.model ?? null,
        agent.instanceMetadata === undefined ? null : JSON.stringify(agent.instanceMetadata),
        agent.createdAt);
    },

    async getAgent(id) {
      const row = await first<AgentRow>("SELECT * FROM agents WHERE id = ?", id);
      return row ? mapAgent(row) : undefined;
    },

    async listAgents(teamId) {
      return (await all<AgentRow>("SELECT * FROM agents WHERE team_id = ? ORDER BY created_at", teamId)).map(mapAgent);
    },

    async createAgentSession(session) {
      await run(
        "INSERT INTO agent_sessions (id, agent_id, human_id, workspace_id, harness, started_at, ended_at, task_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        session.id, session.agentId, session.humanId, session.workspaceId,
        session.harness, session.startedAt, session.endedAt ?? null, session.taskId ?? null);
    },

    async getAgentSession(id) {
      const row = await first<AgentSessionRow>("SELECT * FROM agent_sessions WHERE id = ?", id);
      return row ? mapAgentSession(row) : undefined;
    },

    async endAgentSession(id, endedAt) {
      await run("UPDATE agent_sessions SET ended_at = ? WHERE id = ?", endedAt, id);
    },

    async listAgentSessions(workspaceId) {
      return (await all<AgentSessionRow>(
        "SELECT * FROM agent_sessions WHERE workspace_id = ? ORDER BY started_at", workspaceId)).map(mapAgentSession);
    },

    // The device mirror is local only. D1 has no external key or folder name.
    async findAgentSessionByExternalKey() {
      throw deviceMirrorIsLocal();
    },

    async updateAgentSessionObservation() {
      throw deviceMirrorIsLocal();
    },

    async attachAgentSession() {
      throw deviceMirrorIsLocal();
    },

    async upsertAgentSessionRuntime(report: AgentSessionRuntimeReport) {
      await run(
        `INSERT INTO agent_session_runtime_reports
           (session_id, workspace_id, task_id, state, origin, sequence, reported_at, expires_at, exit_code, failure_kind)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(session_id) DO UPDATE SET
           workspace_id = excluded.workspace_id,
           task_id = excluded.task_id,
           state = excluded.state,
           origin = excluded.origin,
           sequence = excluded.sequence,
           reported_at = excluded.reported_at,
           expires_at = excluded.expires_at,
           exit_code = excluded.exit_code,
           failure_kind = excluded.failure_kind`,
        report.sessionId, report.workspaceId, report.taskId ?? null, report.state, report.origin,
        report.sequence, report.reportedAt, report.expiresAt ?? null, report.exitCode ?? null,
        report.failureKind ?? null);
    },

    async getAgentSessionRuntime(sessionId: string) {
      const row = await first<AgentSessionRuntimeRow>(
        "SELECT * FROM agent_session_runtime_reports WHERE session_id = ?", sessionId);
      return row ? mapRuntime(row) : undefined;
    },

    async countSessionContributions(workspaceId: string, sessionId: string) {
      const row = await first<{ count: number; newest: number | null }>(
        "SELECT COUNT(*) AS count, MAX(append_position) AS newest FROM contributions WHERE workspace_id = ? AND agent_session_id = ?",
        workspaceId, sessionId);
      return { count: row?.count ?? 0, newestPosition: row?.newest ?? null };
    },

    async listSessionContributions(workspaceId: string, sessionId: string, afterPosition: number, limit: number) {
      return (await all<ContributionRow>(
        "SELECT * FROM contributions WHERE workspace_id = ? AND agent_session_id = ? AND append_position > ? ORDER BY append_position LIMIT ?",
        workspaceId, sessionId, afterPosition, limit)).map(mapContribution);
    },

    async getAgentSessionShare(sessionId: string) {
      const row = await first<AgentSessionShareRow>("SELECT * FROM agent_session_shares WHERE session_id = ?", sessionId);
      return row ? mapShare(row) : undefined;
    },

    async shareAgentSession(share: { sessionId: string; workspaceId: string; sharedBy: string; sharedAt: string }) {
      await run(
        `INSERT INTO agent_session_shares (session_id, workspace_id, shared_by, shared_at, revoked_at)
         VALUES (?, ?, ?, ?, NULL)
         ON CONFLICT(session_id) DO UPDATE SET
           workspace_id = excluded.workspace_id,
           shared_by = excluded.shared_by, shared_at = excluded.shared_at, revoked_at = NULL
         WHERE agent_session_shares.revoked_at IS NOT NULL`,
        share.sessionId, share.workspaceId, share.sharedBy, share.sharedAt);
    },

    async revokeAgentSessionShare(sessionId: string, revokedAt: string) {
      await run("UPDATE agent_session_shares SET revoked_at = ? WHERE session_id = ? AND revoked_at IS NULL", revokedAt, sessionId);
    },

    async listActiveAgentSessionShareIds(workspaceId: string) {
      return (await all<{ session_id: string }>(
        "SELECT session_id FROM agent_session_shares WHERE workspace_id = ? AND revoked_at IS NULL", workspaceId))
        .map((row) => row.session_id);
    },

    async getAgentSessionControl(sessionId: string) {
      const row = await first<AgentSessionControlRow>("SELECT * FROM agent_session_control WHERE session_id = ?", sessionId);
      return row ? mapControl(row) : undefined;
    },

    async setAgentSessionControl(control) {
      // Inside a transaction the guard fails the whole batch when the compare-and-set matched no row.
      const applied = await claimOne(SET_CONTROL_SQL, ...setControlParams(control));
      if (!applied) throw instructionRevisionMismatch();
    },

    async insertAgentSessionInstruction(input) {
      for (let attempt = 0; ; attempt += 1) {
        try {
          // Not part of a buffered transaction: the caller needs the outcome of this one guarded statement.
          const result = await runNow(INSERT_INSTRUCTION_SQL, ...insertInstructionParams(input));
          if (result.meta?.changes !== 1) throw instructionRevisionMismatch();
          break;
        } catch (error) {
          if (isInstructionRequestConflict(error)) {
            throw new Conflict("This requestId was already used for an instruction", {
              recoveryCode: "instruction_request_exists",
            });
          }
          if (!isInstructionSeqConflict(error) || attempt === APPEND_POSITION_ATTEMPTS - 1) throw error;
        }
      }
      const row = await first<AgentSessionInstructionRow>("SELECT * FROM agent_session_instructions WHERE id = ?", input.id);
      if (row === undefined) throw instructionRevisionMismatch();
      return mapInstruction(row);
    },

    async getAgentSessionInstruction(id: string) {
      const row = await first<AgentSessionInstructionRow>("SELECT * FROM agent_session_instructions WHERE id = ?", id);
      return row ? mapInstruction(row) : undefined;
    },

    async getAgentSessionInstructionByRequest(sessionId: string, senderId: string, requestId: string) {
      const row = await first<AgentSessionInstructionRow>(
        "SELECT * FROM agent_session_instructions WHERE session_id = ? AND sender_id = ? AND request_id = ?",
        sessionId, senderId, requestId);
      return row ? mapInstruction(row) : undefined;
    },

    async listAgentSessionInstructions(sessionId: string, afterSeq: number, limit: number) {
      return (await all<AgentSessionInstructionRow>(
        "SELECT * FROM agent_session_instructions WHERE session_id = ? AND seq > ? ORDER BY seq LIMIT ?",
        sessionId, afterSeq, limit)).map(mapInstruction);
    },

    async listRecentAgentSessionInstructions(sessionId: string, limit: number) {
      return (await all<AgentSessionInstructionRow>(
        "SELECT * FROM agent_session_instructions WHERE session_id = ? ORDER BY seq DESC LIMIT ?",
        sessionId, limit)).map(mapInstruction);
    },

    async listOpenAgentSessionInstructions(sessionId: string, limit: number) {
      return (await all<AgentSessionInstructionRow>(SELECT_OPEN_INSTRUCTIONS_SQL, sessionId, limit)).map(mapInstruction);
    },

    async settleAgentSessionInstructions(settles) {
      for (const settle of settles) await run(SETTLE_INSTRUCTION_SQL, settle.reason, settle.at, settle.id, settle.from);
    },

    async redactAgentSessionInstructions(ids: string[], redactedAt: string) {
      for (const id of ids) await run(REDACT_INSTRUCTION_SQL, redactedAt, id);
    },

    async decideAgentSessionInstruction(input) {
      const result =
        input.decision === "accept"
          ? await runNow(DECIDE_ACCEPT_SQL, input.now, input.decidedBy, input.acceptedExpiresAt, input.id, input.now)
          : await runNow(DECIDE_DECLINE_SQL, input.now, input.decidedBy, input.id, input.now);
      return result.meta?.changes === 1;
    },

    async expireOpenAgentSessionInstructions(sessionId: string, reason, at: string) {
      await run(EXPIRE_OPEN_INSTRUCTIONS_SQL, reason, at, sessionId);
    },

    async redactAllAgentSessionInstructions(sessionId: string, redactedAt: string) {
      await run(REDACT_ALL_INSTRUCTIONS_SQL, redactedAt, sessionId);
    },

    async deliverAgentSessionInstructions(ids: string[], now: string) {
      if (ids.length === 0) return [];
      const rows = await all<AgentSessionInstructionRow>(deliverInstructionsSql(ids.length), now, ...ids, now);
      return rows.map(mapInstruction).sort((a, b) => a.seq - b.seq);
    },

    async createWorkspace(workspace) {
      await run(
        "INSERT INTO workspaces (id, team_id, name, description, status, created_by_actor_id, created_by_actor_type, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        workspace.id, workspace.teamId, workspace.name, workspace.description ?? null,
        workspace.status, workspace.createdBy.actorId, workspace.createdBy.actorType,
        workspace.createdAt, workspace.updatedAt);
    },

    async getWorkspaceCreateRequest(actor, requestId) {
      const row = await first<WorkspaceCreateRequestRow>(
        "SELECT * FROM workspace_create_requests WHERE actor_id = ? AND actor_type = ? AND request_id = ?",
        actor.actorId, actor.actorType, requestId);
      return row === undefined ? undefined : mapWorkspaceCreateRequest(row);
    },

    async insertWorkspaceCreateRequest(request) {
      await run(
        "INSERT INTO workspace_create_requests (actor_id, actor_type, request_id, body_digest, workspace_id, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        request.actor.actorId, request.actor.actorType, request.requestId, request.bodyDigest,
        request.workspaceId, request.createdAt);
    },

    async getWorkspaceCreateSessionClaim(agentId, workspaceId) {
      const row = await first<WorkspaceCreateSessionClaimRow>(
        "SELECT * FROM workspace_create_session_claims WHERE agent_id = ? AND workspace_id = ?",
        agentId, workspaceId);
      return row === undefined ? undefined : mapWorkspaceCreateSessionClaim(row);
    },

    async insertWorkspaceCreateSessionClaim(claim) {
      await run(
        "INSERT INTO workspace_create_session_claims (agent_id, workspace_id, session_id, created_at) VALUES (?, ?, ?, ?)",
        claim.agentId, claim.workspaceId, claim.sessionId, claim.createdAt);
    },

    async deleteWorkspaceCreateSessionClaim(agentId, workspaceId, sessionId) {
      await run(
        "DELETE FROM workspace_create_session_claims WHERE agent_id = ? AND workspace_id = ? AND session_id = ?",
        agentId, workspaceId, sessionId);
    },

    async getWorkspace(id) {
      const row = await first<WorkspaceRow>("SELECT * FROM workspaces WHERE id = ?", id);
      return row ? mapWorkspace(row) : undefined;
    },

    async updateWorkspace(id, patch: WorkspacePatch) {
      const sets = ["updated_at = ?"];
      const values: unknown[] = [patch.updatedAt];
      if (patch.name !== undefined) { sets.push("name = ?"); values.push(patch.name); }
      if (patch.description !== undefined) { sets.push("description = ?"); values.push(patch.description); }
      if (patch.status !== undefined) { sets.push("status = ?"); values.push(patch.status); }
      values.push(id);
      await run(`UPDATE workspaces SET ${sets.join(", ")} WHERE id = ?`, ...values);
    },

    async listWorkspaces() {
      return (await all<WorkspaceRow>("SELECT * FROM workspaces ORDER BY created_at")).map(mapWorkspace);
    },

    async listWorkspacesForActor(actor) {
      return (await all<WorkspaceRow>(
        `SELECT w.* FROM workspaces w
         JOIN workspace_participants p ON p.workspace_id = w.id
         WHERE p.actor_id = ? AND p.actor_type = ?
         ORDER BY w.created_at`,
        actor.actorId, actor.actorType)).map(mapWorkspace);
    },

    async addParticipant(participant) {
      await run(
        "INSERT INTO workspace_participants (workspace_id, actor_id, actor_type, role, joined_at) VALUES (?, ?, ?, ?, ?)",
        participant.workspaceId, participant.actor.actorId, participant.actor.actorType,
        participant.role, participant.joinedAt);
    },

    async getParticipant(workspaceId, actor) {
      const row = await first<ParticipantRow>(
        "SELECT * FROM workspace_participants WHERE workspace_id = ? AND actor_id = ? AND actor_type = ?",
        workspaceId, actor.actorId, actor.actorType);
      return row ? mapParticipant(row) : undefined;
    },

    async pageParticipants(workspaceId, query) {
      const listed = pageParticipantsSql(workspaceId, query);
      const counted = countParticipantsSql(workspaceId, query.humanOwnerId);
      const rows = await all<ParticipantPageRow>(listed.sql, ...listed.params);
      const total = readCount(await first<{ count: number }>(counted.sql, ...counted.params));
      const page = takeLimitPlusOne(rows, query.limit);
      return { items: page.items.map(mapListedParticipant), total, hasMore: page.hasMore };
    },

    async countParticipants(workspaceId, humanOwnerId) {
      const statement = countParticipantsSql(workspaceId, humanOwnerId);
      return readCount(await first<{ count: number }>(statement.sql, ...statement.params));
    },

    async listParticipants(workspaceId) {
      return (await all<ParticipantRow>(
        "SELECT * FROM workspace_participants WHERE workspace_id = ? ORDER BY joined_at", workspaceId)).map(mapParticipant);
    },

    async updateParticipantRole(workspaceId, actor, role) {
      await run(
        "UPDATE workspace_participants SET role = ? WHERE workspace_id = ? AND actor_id = ? AND actor_type = ?",
        role, workspaceId, actor.actorId, actor.actorType);
    },

    async createGoal(goal) {
      await run(
        "INSERT INTO goals (id, workspace_id, title, description, status, created_by_actor_id, created_by_actor_type, agent_session_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        goal.id, goal.workspaceId, goal.title, goal.description ?? null, goal.status,
        goal.createdBy.actorId, goal.createdBy.actorType, goal.agentSessionId ?? null,
        goal.createdAt, goal.updatedAt);
    },

    async getGoal(id) {
      const row = await first<GoalRow>("SELECT * FROM goals WHERE id = ?", id);
      return row ? mapGoal(row) : undefined;
    },

    async getGoalForWorkspace(workspaceId) {
      const active = await first<GoalRow>(
        `SELECT * FROM goals WHERE workspace_id = ? AND status = 'active'
         ORDER BY updated_at DESC, created_at DESC, rowid DESC LIMIT 1`, workspaceId);
      if (active !== undefined) return mapGoal(active);
      const row = await first<GoalRow>(
        `SELECT * FROM goals WHERE workspace_id = ?
         ORDER BY updated_at DESC, created_at DESC, rowid DESC LIMIT 1`, workspaceId);
      return row ? mapGoal(row) : undefined;
    },

    async updateGoal(id, patch: GoalPatch) {
      const sets = ["updated_at = ?"];
      const values: unknown[] = [patch.updatedAt];
      if (patch.title !== undefined) { sets.push("title = ?"); values.push(patch.title); }
      if (patch.description !== undefined) { sets.push("description = ?"); values.push(patch.description); }
      if (patch.status !== undefined) { sets.push("status = ?"); values.push(patch.status); }
      values.push(id);
      await run(`UPDATE goals SET ${sets.join(", ")} WHERE id = ?`, ...values);
    },

    async createTask(task) {
      await run(
        "INSERT INTO tasks (id, workspace_id, title, description, status, assignee_actor_id, assignee_actor_type, created_by_actor_id, created_by_actor_type, agent_session_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        task.id, task.workspaceId, task.title, task.description ?? null, task.status,
        task.assignee?.actorId ?? null, task.assignee?.actorType ?? null,
        task.createdBy.actorId, task.createdBy.actorType, task.agentSessionId ?? null,
        task.createdAt, task.updatedAt);
    },

    async getTask(id) {
      const row = await first<TaskRow>("SELECT * FROM tasks WHERE id = ?", id);
      return row ? mapTask(row) : undefined;
    },

    async listTasks(workspaceId) {
      return (await all<TaskRow>(
        "SELECT * FROM tasks WHERE workspace_id = ? ORDER BY created_at, rowid", workspaceId)).map(mapTask);
    },

    async updateTask(id, patch: TaskPatch) {
      const sets = ["updated_at = ?"];
      const values: unknown[] = [patch.updatedAt];
      if (patch.title !== undefined) { sets.push("title = ?"); values.push(patch.title); }
      if (patch.description !== undefined) { sets.push("description = ?"); values.push(patch.description); }
      if (patch.status !== undefined) { sets.push("status = ?"); values.push(patch.status); }
      if (patch.assignee !== undefined) {
        sets.push("assignee_actor_id = ?", "assignee_actor_type = ?");
        if (patch.assignee === null) values.push(null, null);
        else values.push(patch.assignee.actorId, patch.assignee.actorType);
      }
      values.push(id);
      await run(`UPDATE tasks SET ${sets.join(", ")} WHERE id = ?`, ...values);
    },

    async createFinding(finding) {
      try {
        await run(INSERT_FINDING_SQL, ...findingInsertParams(finding));
      } catch (error) {
        throw asCorrectionConflict(error);
      }
    },

    async getFinding(id) {
      const row = await first<FindingRow>("SELECT * FROM findings WHERE id = ?", id);
      return row ? mapFinding(row) : undefined;
    },

    async listFindings(workspaceId) {
      return (await all<FindingRow>(
        "SELECT * FROM findings WHERE workspace_id = ? ORDER BY created_at, rowid", workspaceId)).map(mapFinding);
    },

    async createDecision(decision) {
      try {
        await run(INSERT_DECISION_SQL, ...decisionInsertParams(decision));
      } catch (error) {
        throw asCorrectionConflict(error);
      }
    },

    async getDecision(id) {
      const row = await first<DecisionRow>("SELECT * FROM decisions WHERE id = ?", id);
      return row ? mapDecision(row) : undefined;
    },

    async listDecisions(workspaceId) {
      return (await all<DecisionRow>(
        "SELECT * FROM decisions WHERE workspace_id = ? ORDER BY created_at, rowid", workspaceId)).map(mapDecision);
    },

    async updateDecision(id, patch) {
      const sets = ["updated_at = ?"];
      const values: unknown[] = [patch.updatedAt];
      if (patch.summary !== undefined) { sets.push("summary = ?"); values.push(patch.summary); }
      if (patch.rationale !== undefined) { sets.push("rationale = ?"); values.push(patch.rationale); }
      if (patch.status !== undefined) { sets.push("status = ?"); values.push(patch.status); }
      if (patch.approvedBy !== undefined) {
        sets.push("approved_by_actor_id = ?", "approved_by_actor_type = ?");
        if (patch.approvedBy === null) values.push(null, null);
        else values.push(patch.approvedBy.actorId, patch.approvedBy.actorType);
      }
      values.push(id);
      await run(`UPDATE decisions SET ${sets.join(", ")} WHERE id = ?`, ...values);
    },

    async createArtifact(artifact) {
      await run(
        "INSERT INTO artifacts (id, workspace_id, type, title, uri_or_path, metadata, created_by_actor_id, created_by_actor_type, agent_session_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        artifact.id, artifact.workspaceId, artifact.type, artifact.title, artifact.uriOrPath,
        artifact.metadata === undefined ? null : JSON.stringify(artifact.metadata),
        artifact.createdBy.actorId, artifact.createdBy.actorType,
        artifact.agentSessionId ?? null, artifact.createdAt);
    },

    async getArtifact(id) {
      const row = await first<ArtifactRow>("SELECT * FROM artifacts WHERE id = ?", id);
      return row ? mapArtifact(row) : undefined;
    },

    async listArtifacts(workspaceId) {
      return (await all<ArtifactRow>(
        "SELECT * FROM artifacts WHERE workspace_id = ? ORDER BY created_at, rowid", workspaceId)).map(mapArtifact);
    },

    // --- workspace conversation ---
    async createWorkspaceMessage(message) {
      await run(INSERT_WORKSPACE_MESSAGE_SQL, ...workspaceMessageInsertParams(message));
    },

    async getWorkspaceMessage(id) {
      const row = await first<WorkspaceMessageRow>("SELECT * FROM workspace_messages WHERE id = ?", id);
      return row ? mapWorkspaceMessage(row) : undefined;
    },

    async getWorkspaceMessageByRequest(workspaceId, authorActorId, requestId) {
      const row = await first<WorkspaceMessageRow>(
        "SELECT * FROM workspace_messages WHERE workspace_id = ? AND created_by_actor_id = ? AND request_id = ? LIMIT 1",
        workspaceId, authorActorId, requestId,
      );
      return row ? mapWorkspaceMessage(row) : undefined;
    },

    async insertWorkspaceMessageReference(reference) {
      await run(INSERT_MESSAGE_REFERENCE_SQL, ...messageReferenceInsertParams(reference));
    },

    async listWorkspaceMessageReferences(messageId) {
      return (await all<MessageReferenceRow>(
        "SELECT * FROM workspace_message_references WHERE message_id = ? ORDER BY rowid", messageId,
      )).map(mapMessageReference);
    },

    async pageWorkspaceMessages(workspaceId, query) {
      const statement = pageWorkspaceMessagesSql(workspaceId, query);
      const rows = await all<WorkspaceMessageRow & { entry_rowid: number }>(statement.sql, ...statement.params);
      // Ascending rows; the extra oldest row (beyond `limit`) proves older rows exist.
      let olderExist = false;
      if (rows.length > query.limit) {
        olderExist = true;
        rows.shift();
      }
      return { items: rows.map(mapWorkspaceMessage), olderExist };
    },

    async countWorkspaceMessages(workspaceId) {
      const statement = countWorkspaceMessagesSql(workspaceId);
      return readCount(await first<{ count: number }>(statement.sql, ...statement.params));
    },

    async createContribution(contribution) {
      const params = [
        contribution.id, contribution.workspaceId, contribution.actor.actorId,
        contribution.actor.actorType, contribution.agentSessionId ?? null,
        contribution.action, contribution.objectType, contribution.objectId,
        contribution.payload === undefined ? null : JSON.stringify(contribution.payload),
        contribution.workspaceId, contribution.createdAt,
      ];
      // Inside a D1 transaction the statement is only buffered. The batch retry
      // below covers a unique position collision. A direct insert retries here.
      if (txnDepth > 0) {
        await run(CONTRIBUTION_INSERT_SQL, ...params);
        return;
      }
      for (let attempt = 0; attempt < APPEND_POSITION_ATTEMPTS; attempt += 1) {
        try {
          await run(CONTRIBUTION_INSERT_SQL, ...params);
          return;
        } catch (error) {
          if (!isAppendPositionConflict(error) || attempt === APPEND_POSITION_ATTEMPTS - 1) throw error;
        }
      }
    },

    async getContribution(id) {
      const row = await first<ContributionRow>("SELECT * FROM contributions WHERE id = ?", id);
      return row ? mapContribution(row) : undefined;
    },

    async listContributions(workspaceId) {
      return (await all<ContributionRow>(
        "SELECT * FROM contributions WHERE workspace_id = ? ORDER BY created_at, rowid", workspaceId)).map(mapContribution);
    },

    async maxAppendPosition(workspaceId) {
      const row = await first<{ append_position: number | bigint | string | null }>(
        "SELECT COALESCE(MAX(append_position), 0) AS append_position FROM contributions WHERE workspace_id = ?",
        workspaceId,
      );
      return Number(row?.append_position ?? 0);
    },

    async countObjectsByStatus(kind, workspaceId) {
      const statement = countByStatusSql(kind, workspaceId);
      const rows = await all<{ status: string; count: number | bigint | string }>(statement.sql, ...statement.params);
      return rows.map((row) => ({ status: row.status, count: Number(row.count) }));
    },

    async countObjects(kind, workspaceId) {
      const statement = countRowsSql(kind, workspaceId);
      return readCount(await first<{ count: number }>(statement.sql, ...statement.params));
    },

    async pageDecisions(workspaceId, query) {
      const listed = pageDecisionsSql(workspaceId, query);
      const counted = countDecisionsSql(workspaceId, query.statuses);
      const rows = await all<DecisionRow & RankedRow>(listed.sql, ...listed.params);
      const total = readCount(await first<{ count: number }>(counted.sql, ...counted.params));
      return rankedPage(rows, query.limit, total, mapDecision);
    },

    async countDecisions(workspaceId, statuses) {
      const statement = countDecisionsSql(workspaceId, statuses);
      return readCount(await first<{ count: number }>(statement.sql, ...statement.params));
    },

    async pageTasks(workspaceId, query) {
      const listed = pageTasksSql(workspaceId, query);
      const counted = countTasksSql(workspaceId, query.statuses);
      const rows = await all<TaskRow & RankedRow>(listed.sql, ...listed.params);
      const total = readCount(await first<{ count: number }>(counted.sql, ...counted.params));
      return rankedPage(rows, query.limit, total, mapTask);
    },

    async countTasks(workspaceId, statuses) {
      const statement = countTasksSql(workspaceId, statuses);
      return readCount(await first<{ count: number }>(statement.sql, ...statement.params));
    },

    async pageFindings(workspaceId, query) {
      const listed = pageFindingsSql(workspaceId, query);
      const counted = countFindingsSql(workspaceId, query.currentness);
      const rows = await all<FindingRow & RankedRow>(listed.sql, ...listed.params);
      const total = readCount(await first<{ count: number }>(counted.sql, ...counted.params));
      return rankedPage(rows, query.limit, total, mapFinding);
    },

    async pageArtifacts(workspaceId, query) {
      const listed = pageArtifactsSql(workspaceId, query);
      const counted = countRowsSql("artifacts", workspaceId);
      const rows = await all<ArtifactRow & RankedRow>(listed.sql, ...listed.params);
      const total = readCount(await first<{ count: number }>(counted.sql, ...counted.params));
      return rankedPage(rows, query.limit, total, mapArtifact);
    },

    async readMemoryHealthSnapshot(workspaceId) {
      // D1 gives no read snapshot: bracket the source reads with the contribution tip and retry on a concurrent append.
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const before = await first<MemoryHealthTipRow>(MEMORY_HEALTH_TIP_SQL, workspaceId);
        const rows = assembleMemoryHealthRows({
          decisions: await all<DecisionJoinRow>(MEMORY_HEALTH_DECISIONS_SQL, workspaceId),
          findings: await all<FindingJoinRow>(MEMORY_HEALTH_FINDINGS_SQL, workspaceId),
          tasks: await all<TaskJoinRow>(MEMORY_HEALTH_TASKS_SQL, workspaceId),
          proposals: await all<ProposalJoinRow>(MEMORY_HEALTH_PROPOSALS_SQL, workspaceId),
        });
        const after = await first<MemoryHealthTipRow>(MEMORY_HEALTH_TIP_SQL, workspaceId);
        if (before?.id === after?.id) return { tip: mapMemoryHealthTip(after), rows };
      }
      throw new Conflict("Workspace changed during the memory-health read", {
        recoveryCode: "memory_health_concurrent_write",
        nextAction: "retry",
      });
    },

    /**
     * FAC-001 D1 twin of the SQLite snapshot read. ONE tip bracket around ALL
     * reads (memory-health sources plus the authored-reason scans and counts),
     * 3 attempts, then Conflict attention_concurrent_write (A2.3). SELECT only.
     * Statement plan and row assembly are phase A's shared functions.
     */
    async readAttentionSnapshot(workspaceId, request) {
      for (let attempt = 0; attempt < ATTENTION_D1_BRACKET_ATTEMPTS; attempt += 1) {
        const before = await first<AttentionTipSqlRow>(ATTENTION_TIP_SQL, workspaceId);
        const memoryHealth = assembleMemoryHealthRows({
          decisions: await all<DecisionJoinRow>(MEMORY_HEALTH_DECISIONS_SQL, workspaceId),
          findings: await all<FindingJoinRow>(MEMORY_HEALTH_FINDINGS_SQL, workspaceId),
          tasks: await all<TaskJoinRow>(MEMORY_HEALTH_TASKS_SQL, workspaceId),
          proposals: await all<ProposalJoinRow>(MEMORY_HEALTH_PROPOSALS_SQL, workspaceId),
        });
        const scans: AttentionScanResult[] = [];
        for (const statement of attentionScanStatements(workspaceId, request)) {
          scans.push({
            key: statement.key,
            rows: await all<unknown>(statement.list.sql, ...statement.list.params),
            count: await first<AttentionCountSqlRow>(statement.count.sql, ...statement.count.params),
          });
        }
        const after = await first<AttentionTipSqlRow>(ATTENTION_TIP_SQL, workspaceId);
        if (before?.id === after?.id) return assembleAttentionSnapshot({ tip: after, memoryHealth, scans });
      }
      throw new Conflict("Workspace changed during the attention read", {
        recoveryCode: ATTENTION_RECOVERY_CODES.concurrentWrite,
        nextAction: ATTENTION_NEXT_ACTIONS.retry,
      });
    },

    async recallSection(workspaceId, section, query) {
      const listed = recallSectionSql(workspaceId, section, query);
      const counted = countRecallSectionSql(workspaceId, section, query.normalizedQuery);
      const rows = await all<Parameters<typeof mapRecallHitRow>[0]>(listed.sql, ...listed.params);
      const total = readCount(await first<{ count: number }>(counted.sql, ...counted.params));
      const page = takeLimitPlusOne(rows, query.limit);
      return { items: page.items.map(mapRecallHitRow), total, hasMore: page.hasMore };
    },

    async recallGoal(workspaceId, normalizedQuery) {
      const statement = recallGoalSql(workspaceId, normalizedQuery);
      const row = await first<Parameters<typeof mapRecallGoalRow>[0]>(statement.sql, ...statement.params);
      return row === undefined ? undefined : mapRecallGoalRow(row);
    },

    async recallDecisionSet(workspaceId, query) {
      const listed = recallDecisionSetSql(workspaceId, query);
      const counted = countRecallDecisionSetSql(workspaceId, query.normalizedQuery);
      const rows = await all<Parameters<typeof mapRecallDecisionMemberRow>[0]>(listed.sql, ...listed.params);
      const total = readCount(await first<{ count: number }>(counted.sql, ...counted.params));
      const page = takeLimitPlusOne(rows, query.limit);
      return { members: page.items.map(mapRecallDecisionMemberRow), total, hasMore: page.hasMore };
    },

    async pageRecordHistory(workspaceId, query) {
      const listed = pageRecordHistorySql(workspaceId, query);
      const counted = countRecordHistorySql(workspaceId, query);
      const rows = await all<ContributionRow>(listed.sql, ...listed.params);
      const total = readCount(await first<{ count: number }>(counted.sql, ...counted.params));
      const page = takeLimitPlusOne(rows, query.limit);
      return { items: page.items.map(mapContribution), total, hasMore: page.hasMore };
    },

    async pageContributions(workspaceId, query) {
      const listed = pageContributionsSql(workspaceId, query);
      const counted = countContributionsPageSql(workspaceId, query);
      const rows = await all<ContributionRow>(listed.sql, ...listed.params);
      const total = readCount(await first<{ count: number }>(counted.sql, ...counted.params));
      const page = takeLimitPlusOne(rows, query.limit);
      const last = page.items[page.items.length - 1];
      return {
        items: page.items.map(mapContribution),
        total,
        hasMore: page.hasMore,
        ...(page.hasMore && last ? { next: { rank: 0, at: last.created_at, id: last.id } } : {}),
      };
    },

    async listRecentContributionWindow(workspaceId, limit) {
      const listed = recentContributionsSql(workspaceId, limit);
      const rows = await all<ContributionRow>(listed.sql, ...listed.params);
      const total = await this.countObjects("contributions", workspaceId);
      return { items: rows.map(mapContribution), total, hasMore: total > rows.length };
    },

    async listContributionsSince(workspaceId, contributionId, limit) {
      const anchor = await contributionAnchor(workspaceId, contributionId);
      if (anchor === undefined) return { found: false, items: [], total: 0, hasMore: false };
      const listed = contributionsSinceSql(workspaceId, anchor, limit);
      const counted = countContributionsSinceSql(workspaceId, anchor);
      const rows = await all<ContributionRow>(listed.sql, ...listed.params);
      const total = readCount(await first<{ count: number }>(counted.sql, ...counted.params));
      const page = newestChronologicalWindow(rows, limit);
      return { found: true, items: page.items.map(mapContribution), total, hasMore: page.hasMore };
    },

    async listContributionsBefore(workspaceId, contributionId, limit) {
      const anchor = await contributionAnchor(workspaceId, contributionId);
      if (anchor === undefined) return { found: false, items: [], total: 0, hasMore: false };
      const listed = contributionsBeforeSql(workspaceId, anchor, limit);
      const rows = await all<ContributionRow>(listed.sql, ...listed.params);
      const total = await this.countObjects("contributions", workspaceId);
      const page = newestChronologicalWindow(rows, limit);
      return { found: true, items: page.items.map(mapContribution), total, hasMore: page.hasMore };
    },

    async createActorToken(token) {
      await run(
        "INSERT INTO actor_tokens (id, actor_id, actor_type, token_hash, created_at, revoked_at) VALUES (?, ?, ?, ?, ?, ?)",
        token.id, token.actor.actorId, token.actor.actorType,
        token.tokenHash, token.createdAt, token.revokedAt ?? null);
    },

    async getActorTokenByHash(tokenHash) {
      const row = await first<ActorTokenRow>(
        "SELECT * FROM actor_tokens WHERE token_hash = ?", tokenHash);
      return row ? mapActorToken(row) : undefined;
    },

    async revokeActorToken(id, revokedAt) {
      await run("UPDATE actor_tokens SET revoked_at = ? WHERE id = ?", revokedAt, id);
    },

    async createInvite(invite) {
      await run(
        "INSERT INTO workspace_invites (id, workspace_id, actor_id, actor_type, role, invited_by_actor_id, invited_by_actor_type, created_at, consumed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        invite.id, invite.workspaceId, invite.actor.actorId, invite.actor.actorType,
        invite.role, invite.invitedBy.actorId, invite.invitedBy.actorType,
        invite.createdAt, invite.consumedAt ?? null);
    },

    async getOpenInvite(workspaceId, actor) {
      const row = await first<WorkspaceInviteRow>(
        `SELECT * FROM workspace_invites
         WHERE workspace_id = ? AND actor_id = ? AND actor_type = ? AND consumed_at IS NULL
         ORDER BY created_at, rowid LIMIT 1`,
        workspaceId, actor.actorId, actor.actorType);
      return row ? mapWorkspaceInvite(row) : undefined;
    },

    async consumeInvite(id, consumedAt) {
      await run("UPDATE workspace_invites SET consumed_at = ? WHERE id = ?", consumedAt, id);
    },

    async listInvites(workspaceId) {
      return (await all<WorkspaceInviteRow>(
        "SELECT * FROM workspace_invites WHERE workspace_id = ? ORDER BY created_at, rowid", workspaceId)).map(mapWorkspaceInvite);
    },

    async createEnrollmentInvitation(invitation, contribution) {
      try {
        return await executeEnrollment(issueEnrollmentStatements(invitation, contribution, globalThis.crypto.randomUUID()));
      } catch (error) {
        if (isIssueRequestConflict(error)) return false;
        throw error;
      }
    },
    async getEnrollmentInvitationByIssueRequest(workspaceId, issuedByHumanId, issueRequestId) {
      const row = await first<EnrollmentInvitationRow>(ENROLLMENT_BY_ISSUE_REQUEST_SQL, workspaceId, issuedByHumanId, issueRequestId);
      return row === undefined ? undefined : mapEnrollmentInvitation(row);
    },
    async getEnrollmentInvitation(id) {
      const row = await first<EnrollmentInvitationRow>("SELECT * FROM enrollment_invitations WHERE id = ?", id);
      return row === undefined ? undefined : mapEnrollmentInvitation(row);
    },
    async listActiveEnrollmentInvitations(workspaceId, now) {
      return (await all<EnrollmentInvitationRow>(LIST_ACTIVE_ENROLLMENT_INVITATIONS_SQL, workspaceId, now)).map(mapEnrollmentInvitation);
    },
    async getEnrollmentInvitationByHash(secretHash) {
      const row = await first<EnrollmentInvitationRow>("SELECT * FROM enrollment_invitations WHERE secret_hash = ?", secretHash);
      return row === undefined ? undefined : mapEnrollmentInvitation(row);
    },
    async revokeEnrollmentInvitation(input) {
      return executeEnrollment(revokeEnrollmentStatements(input, globalThis.crypto.randomUUID()));
    },
    async declineEnrollmentInvitation(input) {
      return executeEnrollment(declineEnrollmentStatements(input, globalThis.crypto.randomUUID()));
    },
    async provisionEnrollment(plan) {
      return executeEnrollment(provisionEnrollmentStatements(plan, globalThis.crypto.randomUUID()));
    },
    async getOwnedAgentEnrollment(workspaceId, humanId, harness) {
      const row = await first<OwnedAgentEnrollmentRow>("SELECT * FROM managed_agent_slots WHERE workspace_id = ? AND human_id = ? AND harness = ?", workspaceId, humanId, harness);
      return row === undefined ? undefined : mapOwnedAgentEnrollment(row);
    },
    async provisionOwnedAgent(plan) {
      return executeEnrollment(provisionOwnedAgentStatements(plan, globalThis.crypto.randomUUID()));
    },

    async createDomainEvent(event) {
      await run(
        "INSERT INTO domain_events (id, spec_version, type, occurred_at, workspace_id, actor_id, actor_type, subject_type, subject_id, summary, data, body, contribution_id, agent_session_id, on_behalf_of_actor_id, on_behalf_of_actor_type, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        event.id, event.specVersion, event.type, event.occurredAt, event.workspaceId,
        event.actor.actorId, event.actor.actorType, event.subjectType, event.subjectId,
        event.summary, JSON.stringify(event.data), event.body, event.contributionId,
        event.agentSessionId ?? null, event.onBehalfOf?.actorId ?? null,
        event.onBehalfOf?.actorType ?? null, event.createdAt);
    },

    async getDomainEvent(id) {
      const row = await first<DomainEventRow>("SELECT * FROM domain_events WHERE id = ?", id);
      return row ? mapDomainEvent(row) : undefined;
    },

    async listDomainEventsForWorkspace(workspaceId) {
      return (await all<DomainEventRow>(
        "SELECT * FROM domain_events WHERE workspace_id = ? ORDER BY occurred_at, rowid", workspaceId)).map(mapDomainEvent);
    },

    // Operational delivery state, not Contributions.
    async createWebhookDelivery(delivery) {
      await run(
        "INSERT INTO webhook_deliveries (id, event_id, bridge_id, status, attempt_count, next_attempt_at, claimed_at, claim_token, last_error, delivered_at, config_fingerprint, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        delivery.id, delivery.eventId, delivery.bridgeId, delivery.status, delivery.attemptCount,
        delivery.nextAttemptAt ?? null, delivery.claimedAt ?? null, delivery.claimToken ?? null,
        delivery.lastError ?? null, delivery.deliveredAt ?? null, delivery.configFingerprint ?? null,
        delivery.createdAt, delivery.updatedAt);
    },

    async getWebhookDelivery(id) {
      const row = await first<WebhookDeliveryRow>("SELECT * FROM webhook_deliveries WHERE id = ?", id);
      return row ? mapWebhookDelivery(row) : undefined;
    },

    async listWebhookDeliveries() {
      return (await all<WebhookDeliveryRow>(
        "SELECT * FROM webhook_deliveries ORDER BY created_at, rowid")).map(mapWebhookDelivery);
    },

    async countWebhookDeliveries() {
      const rows = await all<{ status: string; count: number }>(
        "SELECT status, COUNT(*) AS count FROM webhook_deliveries GROUP BY status");
      const counts = emptyDeliveryCounts();
      for (const row of rows) {
        if (
          row.status === "pending" ||
          row.status === "delivering" ||
          row.status === "delivered" ||
          row.status === "exhausted"
        ) {
          counts[row.status] = row.count;
        }
      }
      return counts;
    },

    async listDueWebhookDeliveries(input) {
      // Bounded in SQL (PSA-001 / P1). On D1 the win is not just local latency:
      // rows read from D1 are rows billed, so an unbounded sweep over a backlog
      // charged for every due row on every eligible request.
      return (await all<WebhookDeliveryRow>(
        `SELECT * FROM webhook_deliveries
         WHERE bridge_id = ?
           AND config_fingerprint = ?
           AND (
             (status = 'pending' AND (next_attempt_at IS NULL OR next_attempt_at <= ?))
             OR (status = 'delivering' AND claimed_at IS NOT NULL AND claimed_at <= ?)
           )
         ORDER BY created_at, rowid
         LIMIT ?`,
        input.bridgeId, input.configFingerprint, input.now, input.leaseBefore,
        normalizeDeliveryLimit(input.limit))).map(mapWebhookDelivery);
    },

    async claimWebhookDelivery(id, input) {
      const row = await first<WebhookDeliveryRow>("SELECT * FROM webhook_deliveries WHERE id = ?", id);
      if (
        row === undefined ||
        row.config_fingerprint !== input.configFingerprint ||
        !deliveryIsClaimable(row, input.now, input.leaseBefore)
      ) {
        return undefined;
      }
      const result = await runNow(
        `UPDATE webhook_deliveries
         SET status = 'delivering', claim_token = ?, claimed_at = ?, updated_at = ?
         WHERE id = ?
           AND (
             (status = 'pending' AND (next_attempt_at IS NULL OR next_attempt_at <= ?))
             OR (status = 'delivering' AND claimed_at IS NOT NULL AND claimed_at <= ?)
           )
           AND (claim_token IS NULL OR claim_token = ?)
           AND config_fingerprint = ?`,
        input.claimToken, input.now, input.now, id, input.now, input.leaseBefore, row.claim_token,
        input.configFingerprint);
      if (result.meta?.changes !== 1) return undefined;
      const updated = await first<WebhookDeliveryRow>("SELECT * FROM webhook_deliveries WHERE id = ?", id);
      return updated ? mapWebhookDelivery(updated) : undefined;
    },

    async markWebhookDeliveryDelivered(id, claimToken, deliveredAt) {
      const result = await runNow(
        `UPDATE webhook_deliveries
         SET status = 'delivered', delivered_at = ?, attempt_count = attempt_count + 1,
             claim_token = NULL, next_attempt_at = NULL, last_error = NULL, updated_at = ?
         WHERE id = ? AND claim_token = ? AND status = 'delivering'`,
        deliveredAt, deliveredAt, id, claimToken);
      return result.meta?.changes === 1;
    },

    async markWebhookDeliveryRetry(id, claimToken, input) {
      const result = await runNow(
        `UPDATE webhook_deliveries
         SET status = ?, attempt_count = ?, next_attempt_at = ?, last_error = ?,
             claim_token = NULL, claimed_at = NULL, updated_at = ?
         WHERE id = ? AND claim_token = ? AND status = 'delivering'`,
        input.status, input.attemptCount,
        input.status === "exhausted" ? null : (input.nextAttemptAt ?? null),
        input.lastError ?? null, input.updatedAt, id, claimToken);
      return result.meta?.changes === 1;
    },

    async countFindings(workspaceId, currentness) {
      const statement = countFindingsSql(workspaceId, currentness);
      return readCount(await first<{ count: number }>(statement.sql, ...statement.params));
    },

    async countHistoricalFindings(workspaceId) {
      const statement = countHistoricalFindingsSql(workspaceId);
      return readCount(await first<{ count: number }>(statement.sql, ...statement.params));
    },

    async listFindingEvidence(findingIds) {
      const statement = listFindingEvidenceSql(findingIds);
      if (statement === undefined) return [];
      return (await all<EvidenceRow>(statement.sql, ...statement.params)).map(mapEvidence);
    },

    async getFindingEvidence(id) {
      const row = await first<EvidenceRow>("SELECT * FROM finding_evidence WHERE id = ?", id);
      return row === undefined ? undefined : mapEvidence(row);
    },

    async insertFindingEvidence(evidence) {
      try {
        await run(INSERT_FINDING_EVIDENCE_SQL, ...evidenceInsertParams(evidence));
      } catch (error) {
        throw asCorrectionConflict(error);
      }
    },

    async deleteFindingEvidence(findingId, artifactId) {
      return deleteOne(
        "DELETE FROM finding_evidence WHERE finding_id = ? AND artifact_id = ?",
        findingId,
        artifactId,
      );
    },

    async claimFindingTransition(claim) {
      await applyClaim(findingClaimStatements(claim));
    },

    async listDecisionCitations(decisionIds) {
      const statement = listDecisionCitationsSql(decisionIds);
      if (statement === undefined) return [];
      return (await all<CitationRow>(statement.sql, ...statement.params)).map(mapCitation);
    },

    async getDecisionCitation(id) {
      const row = await first<CitationRow>("SELECT * FROM decision_citations WHERE id = ?", id);
      return row === undefined ? undefined : mapCitation(row);
    },

    async listStaleCitedFindingIds(decisionIds) {
      const statement = listStaleCitedFindingIdsSql(decisionIds);
      if (statement === undefined) return [];
      const rows = await all<{ finding_id: string }>(statement.sql, ...statement.params);
      return rows.map((row) => row.finding_id);
    },

    async insertDecisionCitation(citation) {
      try {
        await run(INSERT_DECISION_CITATION_SQL, ...citationInsertParams(citation));
      } catch (error) {
        throw asCorrectionConflict(error);
      }
    },

    async deleteDecisionCitation(decisionId, findingId) {
      return deleteOne(
        "DELETE FROM decision_citations WHERE decision_id = ? AND finding_id = ?",
        decisionId,
        findingId,
      );
    },

    async claimDecisionTransition(claim) {
      await applyClaim(decisionClaimStatements(claim));
    },

    // --- action proposals (ACT-001) ---
    async createActionProposal(proposal, intentJson, targetKey) {
      await run(ACTION_PROPOSAL_INSERT_SQL, ...actionProposalInsertParams(proposal, intentJson, targetKey));
    },

    async getActionProposal(id) {
      const row = await first<ActionProposalRow>("SELECT * FROM action_proposals WHERE id = ?", id);
      return row === undefined ? undefined : mapActionProposal(row);
    },

    async countActionProposals(workspaceId) {
      return readCount(
        await first<{ count: number }>("SELECT COUNT(*) AS count FROM action_proposals WHERE workspace_id = ?", workspaceId),
      );
    },

    async pageActionProposals(workspaceId, query) {
      const params: unknown[] = [workspaceId];
      let afterSql = "";
      if (query.after !== undefined) {
        afterSql = "AND (updated_at < ? OR (updated_at = ? AND id > ?))";
        params.push(query.after.at, query.after.at, query.after.id);
      }
      const rows = await all<ActionProposalRow>(
        `SELECT * FROM action_proposals WHERE workspace_id = ? ${afterSql} ORDER BY updated_at DESC, id ASC LIMIT ?`,
        ...params,
        query.limit + 1,
      );
      const page = takeLimitPlusOne(rows, query.limit);
      const last = page.items[page.items.length - 1];
      return {
        items: page.items.map(mapActionProposal),
        total: await this.countActionProposals(workspaceId),
        hasMore: page.hasMore,
        ...(page.hasMore && last ? { next: { at: last.updated_at, id: last.id } } : {}),
      };
    },

    async updateActionProposal(id, patch, expected) {
      const statement = actionProposalUpdateStatement(id, patch, expected);
      return claimOne(statement.sql, ...statement.params);
    },

    async createActionTargetReservation(input) {
      await run(
        "INSERT INTO action_target_reservations (workspace_id, target_key, proposal_id, reservation_id, reserved_at) VALUES (?, ?, ?, ?, ?)",
        input.workspaceId,
        input.targetKey,
        input.proposalId,
        input.reservationId,
        input.reservedAt,
      );
    },

    async getActionTargetReservation(workspaceId, targetKey) {
      const row = await first<{ proposal_id: string; reservation_id: string }>(
        "SELECT proposal_id, reservation_id FROM action_target_reservations WHERE workspace_id = ? AND target_key = ?",
        workspaceId,
        targetKey,
      );
      return row === undefined ? undefined : { proposalId: row.proposal_id, reservationId: row.reservation_id };
    },

    async createActionReceipt(receipt) {
      await run(ACTION_RECEIPT_INSERT_SQL, ...actionReceiptInsertParams(receipt));
    },

    async getActionReceipt(id) {
      const row = await first<ActionReceiptRow>("SELECT * FROM action_receipts WHERE id = ?", id);
      return row === undefined ? undefined : mapActionReceipt(row);
    },

    async getActionReceiptByRequestKey(proposalId, actor, requestKey) {
      const row = await first<ActionReceiptRow>(
        "SELECT * FROM action_receipts WHERE proposal_id = ? AND recorded_by_actor_id = ? AND recorded_by_actor_type = ? AND request_key = ?",
        proposalId,
        actor.actorId,
        actor.actorType,
        requestKey,
      );
      return row === undefined ? undefined : mapActionReceipt(row);
    },

    async countActionReceipts(workspaceId, proposalId) {
      return readCount(
        await first<{ count: number }>(
          "SELECT COUNT(*) AS count FROM action_receipts WHERE workspace_id = ? AND proposal_id = ?",
          workspaceId,
          proposalId,
        ),
      );
    },

    async pageActionReceipts(workspaceId, proposalId, query) {
      const params: unknown[] = [workspaceId, proposalId];
      let afterSql = "";
      if (query.after !== undefined) {
        // Keep newest-first/insertion-order in sync with the SQLite store:
        // same-timestamp receipts page in commit order, cursor format unchanged.
        afterSql =
          "AND (recorded_at < ? OR (recorded_at = ? AND rowid < (SELECT rowid FROM action_receipts WHERE id = ?)))";
        params.push(query.after.at, query.after.at, query.after.id);
      }
      const rows = await all<ActionReceiptRow>(
        `SELECT * FROM action_receipts WHERE workspace_id = ? AND proposal_id = ? ${afterSql} ORDER BY recorded_at DESC, rowid DESC LIMIT ?`,
        ...params,
        query.limit + 1,
      );
      const page = takeLimitPlusOne(rows, query.limit);
      const last = page.items[page.items.length - 1];
      return {
        items: page.items.map(mapActionReceipt),
        total: await this.countActionReceipts(workspaceId, proposalId),
        hasMore: page.hasMore,
        ...(page.hasMore && last ? { next: { at: last.recorded_at, id: last.id } } : {}),
      };
    },

    async getActionMutationReceipt(workspaceId, actorId, actorType, method, requestKey) {
      const row = await first<ActionMutationReceiptRow>(
        "SELECT * FROM action_mutation_receipts WHERE workspace_id = ? AND actor_id = ? AND actor_type = ? AND method = ? AND request_key = ?",
        workspaceId,
        actorId,
        actorType,
        method,
        requestKey,
      );
      return row === undefined ? undefined : mapActionMutationReceipt(row);
    },

    async putActionMutationReceipt(receipt) {
      await run(ACTION_MUTATION_RECEIPT_INSERT_SQL, ...actionMutationReceiptParams(receipt));
    },

    async getGithubSourceBinding(sourceId) {
      const row = await first<GithubSourceBindingRow>(
        "SELECT * FROM github_source_bindings WHERE source_id = ?",
        sourceId,
      );
      return row === undefined ? undefined : mapGithubSourceBinding(row);
    },

    async createGithubSourceBinding(binding) {
      try {
        await run(GITHUB_SOURCE_BINDING_INSERT_SQL, ...githubSourceBindingParams(binding));
      } catch {
        throw new Conflict(`GitHub source ${binding.sourceId} is already bound`, {
          recoveryCode: "source_already_bound",
        });
      }
    },

    async updateGithubSourceBindingFingerprint(sourceId, authorityFingerprint) {
      await run("UPDATE github_source_bindings SET authority_fingerprint = ? WHERE source_id = ?", authorityFingerprint, sourceId);
    },

    async listGithubSourceBindings(workspaceId) {
      const rows = await all<GithubSourceBindingRow>(
        "SELECT * FROM github_source_bindings WHERE workspace_id = ? ORDER BY first_used_at, source_id",
        workspaceId,
      );
      return rows.map(mapGithubSourceBinding);
    },

    async getGithubIngressDelivery(sourceId, deliveryId) {
      const row = await first<GithubIngressDeliveryRow>(
        "SELECT * FROM github_ingress_deliveries WHERE source_id = ? AND delivery_id = ?",
        sourceId,
        deliveryId,
      );
      return row === undefined ? undefined : mapGithubIngressDelivery(row);
    },

    async createGithubIngressDelivery(delivery) {
      try {
        await run(GITHUB_INGRESS_DELIVERY_INSERT_SQL, ...githubIngressDeliveryParams(delivery));
      } catch {
        throw new Conflict("GitHub delivery identity already recorded", {
          recoveryCode: "delivery_conflict",
        });
      }
    },

    async getGithubIngressReceiptByAttempt(workspaceId, attemptKey) {
      const row = await first<GithubIngressReceiptRow>(
        "SELECT * FROM github_ingress_receipts WHERE workspace_id = ? AND attempt_key = ?",
        workspaceId,
        attemptKey,
      );
      return row === undefined ? undefined : mapGithubIngressReceipt(row);
    },

    async listGithubIngressReceiptsForProposal(workspaceId, proposalId) {
      const rows = await all<GithubIngressReceiptRow>(
        `SELECT * FROM github_ingress_receipts
         WHERE workspace_id = ? AND proposal_id = ?
         ORDER BY received_at DESC, finding_id ASC`,
        workspaceId,
        proposalId,
      );
      return rows.map(mapGithubIngressReceipt);
    },

    async createGithubIngressReceipt(receipt) {
      try {
        await run(GITHUB_INGRESS_RECEIPT_INSERT_SQL, ...githubIngressReceiptParams(receipt));
      } catch {
        throw new Conflict("GitHub completion receipt already recorded", {
          recoveryCode: "semantic_conflict",
        });
      }
    },

    async transaction<T>(fn: () => Promise<T>): Promise<T> {
      const outer = txnDepth === 0;
      txnDepth += 1;
      try {
        const result = await fn();
        if (outer && buffered.length > 0) {
          const statements = buffered.splice(0, buffered.length);
          dirty = false;
          // The batch is atomic. A position collision retries the same statements;
          // any other failure is not retried.
          for (let attempt = 0; attempt < APPEND_POSITION_ATTEMPTS; attempt += 1) {
            try {
              await db.batch(statements);
              break;
            } catch (error) {
              if (!isAppendPositionConflict(error) || attempt === APPEND_POSITION_ATTEMPTS - 1) {
                throw asBufferedWriteConflict(error);
              }
            }
          }
        }
        return result;
      } catch (error) {
        buffered.length = 0;
        dirty = false;
        throw asBufferedWriteConflict(error);
      } finally {
        txnDepth -= 1;
      }
    },

    async close(): Promise<void> {
      // D1 connections are managed by the runtime; nothing to close.
    },
  };
}
