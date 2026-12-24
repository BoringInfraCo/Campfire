import {
  ATTENTION_TIP_SQL,
  assembleAttentionSnapshot,
  attentionScanStatements,
  type AttentionCountSqlRow,
  type AttentionTipSqlRow,
} from "./attention-queries.js";
import { chmodSync, copyFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { normalizeDeliveryLimit } from "../bridge/retry.js";
import { Conflict } from "../domain/errors.js";
import { mapShare, type AgentSessionShareRow } from "./agent-session-share-schema.js";
import {
  DECIDE_ACCEPT_SQL, DECIDE_DECLINE_SQL, EXPIRE_OPEN_INSTRUCTIONS_SQL, INSERT_INSTRUCTION_SQL, REDACT_ALL_INSTRUCTIONS_SQL,
  REDACT_INSTRUCTION_SQL, SELECT_OPEN_INSTRUCTIONS_SQL, SETTLE_INSTRUCTION_SQL, SET_CONTROL_SQL, deliverInstructionsSql,
  insertInstructionParams, isInstructionRequestConflict, isInstructionSeqConflict, mapControl, mapInstruction, setControlParams,
  type AgentSessionControlRow, type AgentSessionInstructionRow,
} from "./agent-session-instruction-schema.js";
import type { AgentSessionRuntimeReport, SessionFailureKind, SessionRuntimeState } from "../domain/session-runtime.js";
import { applyMigrations } from "./migrations.js";
import { issueEnrollmentStatements, revokeEnrollmentStatements, declineEnrollmentStatements, provisionEnrollmentStatements, provisionOwnedAgentStatements,
  LIST_ACTIVE_ENROLLMENT_INVITATIONS_SQL, ENROLLMENT_BY_ISSUE_REQUEST_SQL, isIssueRequestConflict, mapEnrollmentInvitation, mapOwnedAgentEnrollment, type EnrollmentStatement, type EnrollmentInvitationRow, type OwnedAgentEnrollmentRow } from "./enrollment-sql.js";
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
  DomainEventRecord,
  WebhookDeliveryCounts,
  WebhookDeliveryRecord,
  WebhookDeliveryStatus,
} from "../domain/events.js";
import type { CampfireStore, DecisionPatch, GoalPatch, TaskPatch, WorkspaceCreateRequest, WorkspaceCreateSessionClaim, WorkspacePatch } from "./store.js";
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
} from "./memory-health-queries.js";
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
} from "./action-proposal-records.js";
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
} from "./correction-records.js";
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
  countWorkspaceMessagesSql,
  pageWorkspaceMessagesSql,
  type ObjectPage,
  type ParticipantPageRow,
} from "./context-queries.js";
import {
  INSERT_MESSAGE_REFERENCE_SQL,
  INSERT_WORKSPACE_MESSAGE_SQL,
  isMessageRequestConflict,
  mapMessageReference,
  mapWorkspaceMessage,
  messageReferenceInsertParams,
  workspaceMessageInsertParams,
  type MessageReferenceRow,
  type WorkspaceMessageRow,
} from "./conversation-records.js";
import {
  countRecallDecisionSetSql,
  countRecallSectionSql,
  mapRecallDecisionMemberRow,
  mapRecallGoalRow,
  mapRecallHitRow,
  recallDecisionSetSql,
  recallGoalSql,
  recallSectionSql,
} from "./recall-queries.js";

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
  external_key: string | null;
  observed_title: string | null;
  folder_name: string | null;
}

interface AgentSessionRuntimeRow {
  session_id: string;
  workspace_id: string;
  task_id: string | null;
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
    ...(row.external_key === null ? {} : { externalKey: row.external_key }),
    ...(row.observed_title === null ? {} : { observedTitle: row.observed_title }),
    ...(row.folder_name === null ? {} : { folderName: row.folder_name }),
  };
}

function mapRuntime(row: AgentSessionRuntimeRow): AgentSessionRuntimeReport {
  return {
    sessionId: row.session_id,
    workspaceId: row.workspace_id,
    ...(row.task_id === null ? {} : { taskId: row.task_id }),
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

/** Only a lost race on the per-workspace position is retried. Other constraints propagate. */
function instructionRevisionMismatch(): Conflict {
  return new Conflict("The record changed before this write could commit", { recoveryCode: "revision_mismatch" });
}

function isAppendPositionConflict(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const code = "code" in error && typeof error.code === "string" ? error.code : "";
  const message = "message" in error && typeof error.message === "string" ? error.message : "";
  const constraint = code.startsWith("SQLITE_CONSTRAINT") || /unique constraint failed/i.test(message);
  return constraint && (message.includes("append_position") || message.includes("idx_contributions_workspace_position"));
}

function createSqliteStore(db: Database.Database): CampfireStore {
  function contributionAnchor(
    workspaceId: string,
    contributionId: string,
  ): { occurredAt: string; rowid: number } | undefined {
    const row = db
      .prepare("SELECT rowid AS entry_rowid, workspace_id, created_at FROM contributions WHERE id = ?")
      .get(contributionId) as { entry_rowid: number; workspace_id: string; created_at: string } | undefined;
    if (row === undefined || row.workspace_id !== workspaceId) return undefined;
    return { occurredAt: row.created_at, rowid: Number(row.entry_rowid) };
  }

  function executeEnrollment(statements: EnrollmentStatement[]): boolean {
    const run = db.transaction(() => {
      let claimed = false;
      for (const [index, statement] of statements.entries()) {
        const result = db.prepare(statement.sql).run(...statement.values);
        if (index === 0) claimed = result.changes === 1;
      }
      return claimed;
    });
    for (let attempt = 0; attempt < APPEND_POSITION_ATTEMPTS; attempt += 1) {
      try {
        return run.immediate();
      } catch (error) {
        if (!isAppendPositionConflict(error) || attempt === APPEND_POSITION_ATTEMPTS - 1) throw error;
      }
    }
    return false;
  }
  return {
    // --- identity ---
    createOrganization(organization) {
      db.prepare("INSERT INTO organizations (id, name, created_at) VALUES (?, ?, ?)").run(
        organization.id,
        organization.name,
        organization.createdAt,
      );
    },

    getOrganization(id) {
      const row = db.prepare("SELECT * FROM organizations WHERE id = ?").get(id) as OrganizationRow | undefined;
      return row ? mapOrganization(row) : undefined;
    },

    createTeam(team) {
      db.prepare("INSERT INTO teams (id, organization_id, name, created_at) VALUES (?, ?, ?, ?)").run(
        team.id,
        team.organizationId,
        team.name,
        team.createdAt,
      );
    },

    getTeam(id) {
      const row = db.prepare("SELECT * FROM teams WHERE id = ?").get(id) as TeamRow | undefined;
      return row ? mapTeam(row) : undefined;
    },

    createHuman(human) {
      db.prepare(
        "INSERT INTO humans (id, team_id, display_name, external_identity, created_at) VALUES (?, ?, ?, ?, ?)",
      ).run(human.id, human.teamId, human.displayName, human.externalIdentity ?? null, human.createdAt);
    },

    getHuman(id) {
      const row = db.prepare("SELECT * FROM humans WHERE id = ?").get(id) as HumanRow | undefined;
      return row ? mapHuman(row) : undefined;
    },

    listHumans(teamId) {
      const rows = db.prepare("SELECT * FROM humans WHERE team_id = ? ORDER BY created_at").all(teamId) as HumanRow[];
      return rows.map(mapHuman);
    },

    countHumans() {
      const row = db.prepare("SELECT COUNT(*) AS count FROM humans").get() as { count: number };
      return row.count;
    },

    createAgent(agent) {
      db.prepare(
        "INSERT INTO agents (id, team_id, human_id, name, harness, model, instance_metadata, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      ).run(
        agent.id,
        agent.teamId,
        agent.humanId ?? null,
        agent.name,
        agent.harness,
        agent.model ?? null,
        agent.instanceMetadata === undefined ? null : JSON.stringify(agent.instanceMetadata),
        agent.createdAt,
      );
    },

    getAgent(id) {
      const row = db.prepare("SELECT * FROM agents WHERE id = ?").get(id) as AgentRow | undefined;
      return row ? mapAgent(row) : undefined;
    },

    listAgents(teamId) {
      const rows = db.prepare("SELECT * FROM agents WHERE team_id = ? ORDER BY created_at").all(teamId) as AgentRow[];
      return rows.map(mapAgent);
    },

    createAgentSession(session) {
      db.prepare(
        `INSERT INTO agent_sessions (
           id, agent_id, human_id, workspace_id, harness, started_at, ended_at, task_id,
           external_key, observed_title, folder_name
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        session.id,
        session.agentId,
        session.humanId,
        session.workspaceId,
        session.harness,
        session.startedAt,
        session.endedAt ?? null,
        session.taskId ?? null,
        session.externalKey ?? null,
        session.observedTitle ?? null,
        session.folderName ?? null,
      );
    },

    getAgentSession(id) {
      const row = db.prepare("SELECT * FROM agent_sessions WHERE id = ?").get(id) as AgentSessionRow | undefined;
      return row ? mapAgentSession(row) : undefined;
    },

    findAgentSessionByExternalKey(externalKey) {
      const row = db.prepare("SELECT * FROM agent_sessions WHERE external_key = ?").get(externalKey) as
        | AgentSessionRow
        | undefined;
      return row ? mapAgentSession(row) : undefined;
    },

    updateAgentSessionObservation(id, patch) {
      if (patch.folderName === undefined) {
        db.prepare("UPDATE agent_sessions SET observed_title = ? WHERE id = ?").run(patch.observedTitle, id);
        return;
      }
      db.prepare("UPDATE agent_sessions SET observed_title = ?, folder_name = ? WHERE id = ?").run(
        patch.observedTitle,
        patch.folderName,
        id,
      );
    },

    attachAgentSession(id, patch) {
      db.prepare("UPDATE agent_sessions SET workspace_id = ?, task_id = ? WHERE id = ?").run(
        patch.workspaceId,
        patch.taskId ?? null,
        id,
      );
      db.prepare("UPDATE agent_session_runtime_reports SET workspace_id = ?, task_id = ? WHERE session_id = ?").run(
        patch.workspaceId,
        patch.taskId ?? null,
        id,
      );
    },

    endAgentSession(id, endedAt) {
      db.prepare("UPDATE agent_sessions SET ended_at = ? WHERE id = ?").run(endedAt, id);
    },

    listAgentSessions(workspaceId) {
      const rows = db
        .prepare("SELECT * FROM agent_sessions WHERE workspace_id = ? ORDER BY started_at")
        .all(workspaceId) as AgentSessionRow[];
      return rows.map(mapAgentSession);
    },

    upsertAgentSessionRuntime(report) {
      db.prepare(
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
      ).run(
        report.sessionId,
        report.workspaceId,
        report.taskId ?? null,
        report.state,
        report.origin,
        report.sequence,
        report.reportedAt,
        report.expiresAt ?? null,
        report.exitCode ?? null,
        report.failureKind ?? null,
      );
    },

    getAgentSessionRuntime(sessionId) {
      const row = db
        .prepare("SELECT * FROM agent_session_runtime_reports WHERE session_id = ?")
        .get(sessionId) as AgentSessionRuntimeRow | undefined;
      return row ? mapRuntime(row) : undefined;
    },

    countSessionContributions(workspaceId, sessionId) {
      const row = db
        .prepare(
          "SELECT COUNT(*) AS count, MAX(append_position) AS newest FROM contributions WHERE workspace_id = ? AND agent_session_id = ?",
        )
        .get(workspaceId, sessionId) as { count: number; newest: number | null };
      return { count: row.count, newestPosition: row.newest };
    },

    listSessionContributions(workspaceId, sessionId, afterPosition, limit) {
      const rows = db
        .prepare(
          "SELECT * FROM contributions WHERE workspace_id = ? AND agent_session_id = ? AND append_position > ? ORDER BY append_position LIMIT ?",
        )
        .all(workspaceId, sessionId, afterPosition, limit) as ContributionRow[];
      return rows.map(mapContribution);
    },

    getAgentSessionShare(sessionId) {
      const row = db.prepare("SELECT * FROM agent_session_shares WHERE session_id = ?").get(sessionId) as
        | AgentSessionShareRow
        | undefined;
      return row ? mapShare(row) : undefined;
    },

    shareAgentSession(share) {
      db.prepare(
        `INSERT INTO agent_session_shares (session_id, workspace_id, shared_by, shared_at, revoked_at)
         VALUES (?, ?, ?, ?, NULL)
         ON CONFLICT(session_id) DO UPDATE SET
           workspace_id = excluded.workspace_id,
           shared_by = excluded.shared_by, shared_at = excluded.shared_at, revoked_at = NULL
         WHERE agent_session_shares.revoked_at IS NOT NULL`,
      ).run(share.sessionId, share.workspaceId, share.sharedBy, share.sharedAt);
    },

    revokeAgentSessionShare(sessionId, revokedAt) {
      db.prepare("UPDATE agent_session_shares SET revoked_at = ? WHERE session_id = ? AND revoked_at IS NULL").run(
        revokedAt,
        sessionId,
      );
    },

    listActiveAgentSessionShareIds(workspaceId) {
      const rows = db
        .prepare("SELECT session_id FROM agent_session_shares WHERE workspace_id = ? AND revoked_at IS NULL")
        .all(workspaceId) as Array<{ session_id: string }>;
      return rows.map((row) => row.session_id);
    },

    getAgentSessionControl(sessionId) {
      const row = db.prepare("SELECT * FROM agent_session_control WHERE session_id = ?").get(sessionId) as
        | AgentSessionControlRow
        | undefined;
      return row ? mapControl(row) : undefined;
    },

    setAgentSessionControl(control) {
      const result = db.prepare(SET_CONTROL_SQL).run(...setControlParams(control));
      if (result.changes !== 1) throw instructionRevisionMismatch();
    },

    insertAgentSessionInstruction(input) {
      for (let attempt = 0; ; attempt += 1) {
        try {
          const result = db.prepare(INSERT_INSTRUCTION_SQL).run(...insertInstructionParams(input));
          if (result.changes !== 1) throw instructionRevisionMismatch();
          break;
        } catch (error) {
          if (isInstructionRequestConflict(error)) {
            throw new Conflict("This requestId was already used for an instruction", {
              recoveryCode: "instruction_request_exists",
            });
          }
          if (!isInstructionSeqConflict(error) || attempt === 2) throw error;
        }
      }
      const row = db.prepare("SELECT * FROM agent_session_instructions WHERE id = ?").get(input.id) as AgentSessionInstructionRow;
      return mapInstruction(row);
    },

    getAgentSessionInstruction(id) {
      const row = db.prepare("SELECT * FROM agent_session_instructions WHERE id = ?").get(id) as
        | AgentSessionInstructionRow
        | undefined;
      return row ? mapInstruction(row) : undefined;
    },

    getAgentSessionInstructionByRequest(sessionId, senderId, requestId) {
      const row = db
        .prepare("SELECT * FROM agent_session_instructions WHERE session_id = ? AND sender_id = ? AND request_id = ?")
        .get(sessionId, senderId, requestId) as AgentSessionInstructionRow | undefined;
      return row ? mapInstruction(row) : undefined;
    },

    listAgentSessionInstructions(sessionId, afterSeq, limit) {
      return (
        db
          .prepare("SELECT * FROM agent_session_instructions WHERE session_id = ? AND seq > ? ORDER BY seq LIMIT ?")
          .all(sessionId, afterSeq, limit) as AgentSessionInstructionRow[]
      ).map(mapInstruction);
    },

    listRecentAgentSessionInstructions(sessionId, limit) {
      return (
        db
          .prepare("SELECT * FROM agent_session_instructions WHERE session_id = ? ORDER BY seq DESC LIMIT ?")
          .all(sessionId, limit) as AgentSessionInstructionRow[]
      ).map(mapInstruction);
    },

    listOpenAgentSessionInstructions(sessionId, limit) {
      return (db.prepare(SELECT_OPEN_INSTRUCTIONS_SQL).all(sessionId, limit) as AgentSessionInstructionRow[]).map(mapInstruction);
    },

    settleAgentSessionInstructions(settles) {
      for (const settle of settles) db.prepare(SETTLE_INSTRUCTION_SQL).run(settle.reason, settle.at, settle.id, settle.from);
    },

    redactAgentSessionInstructions(ids, redactedAt) {
      for (const id of ids) db.prepare(REDACT_INSTRUCTION_SQL).run(redactedAt, id);
    },

    decideAgentSessionInstruction(input) {
      const result =
        input.decision === "accept"
          ? db.prepare(DECIDE_ACCEPT_SQL).run(input.now, input.decidedBy, input.acceptedExpiresAt, input.id, input.now)
          : db.prepare(DECIDE_DECLINE_SQL).run(input.now, input.decidedBy, input.id, input.now);
      return result.changes === 1;
    },

    expireOpenAgentSessionInstructions(sessionId, reason, at) {
      db.prepare(EXPIRE_OPEN_INSTRUCTIONS_SQL).run(reason, at, sessionId);
    },

    redactAllAgentSessionInstructions(sessionId, redactedAt) {
      db.prepare(REDACT_ALL_INSTRUCTIONS_SQL).run(redactedAt, sessionId);
    },

    deliverAgentSessionInstructions(ids, now) {
      if (ids.length === 0) return [];
      const rows = db.prepare(deliverInstructionsSql(ids.length)).all(now, ...ids, now) as AgentSessionInstructionRow[];
      return rows.map(mapInstruction).sort((a, b) => a.seq - b.seq);
    },

    // --- workspaces ---
    createWorkspace(workspace) {
      db.prepare(
        "INSERT INTO workspaces (id, team_id, name, description, status, created_by_actor_id, created_by_actor_type, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      ).run(
        workspace.id,
        workspace.teamId,
        workspace.name,
        workspace.description ?? null,
        workspace.status,
        workspace.createdBy.actorId,
        workspace.createdBy.actorType,
        workspace.createdAt,
        workspace.updatedAt,
      );
    },

    getWorkspaceCreateRequest(actor, requestId) {
      const row = db
        .prepare(
          "SELECT * FROM workspace_create_requests WHERE actor_id = ? AND actor_type = ? AND request_id = ?",
        )
        .get(actor.actorId, actor.actorType, requestId) as WorkspaceCreateRequestRow | undefined;
      return row === undefined ? undefined : mapWorkspaceCreateRequest(row);
    },

    insertWorkspaceCreateRequest(request) {
      db.prepare(
        "INSERT INTO workspace_create_requests (actor_id, actor_type, request_id, body_digest, workspace_id, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      ).run(
        request.actor.actorId,
        request.actor.actorType,
        request.requestId,
        request.bodyDigest,
        request.workspaceId,
        request.createdAt,
      );
    },

    getWorkspaceCreateSessionClaim(agentId, workspaceId) {
      const row = db
        .prepare("SELECT * FROM workspace_create_session_claims WHERE agent_id = ? AND workspace_id = ?")
        .get(agentId, workspaceId) as WorkspaceCreateSessionClaimRow | undefined;
      return row === undefined ? undefined : mapWorkspaceCreateSessionClaim(row);
    },

    insertWorkspaceCreateSessionClaim(claim) {
      db.prepare(
        "INSERT INTO workspace_create_session_claims (agent_id, workspace_id, session_id, created_at) VALUES (?, ?, ?, ?)",
      ).run(claim.agentId, claim.workspaceId, claim.sessionId, claim.createdAt);
    },

    deleteWorkspaceCreateSessionClaim(agentId, workspaceId, sessionId) {
      db.prepare(
        "DELETE FROM workspace_create_session_claims WHERE agent_id = ? AND workspace_id = ? AND session_id = ?",
      ).run(agentId, workspaceId, sessionId);
    },

    getWorkspace(id) {
      const row = db.prepare("SELECT * FROM workspaces WHERE id = ?").get(id) as WorkspaceRow | undefined;
      return row ? mapWorkspace(row) : undefined;
    },

    updateWorkspace(id, patch) {
      const sets = ["updated_at = ?"];
      const values: unknown[] = [patch.updatedAt];
      if (patch.name !== undefined) {
        sets.push("name = ?");
        values.push(patch.name);
      }
      if (patch.description !== undefined) {
        sets.push("description = ?");
        values.push(patch.description);
      }
      if (patch.status !== undefined) {
        sets.push("status = ?");
        values.push(patch.status);
      }
      values.push(id);
      db.prepare(`UPDATE workspaces SET ${sets.join(", ")} WHERE id = ?`).run(...values);
    },

    listWorkspaces() {
      const rows = db.prepare("SELECT * FROM workspaces ORDER BY created_at").all() as WorkspaceRow[];
      return rows.map(mapWorkspace);
    },

    listWorkspacesForActor(actor) {
      const rows = db
        .prepare(
          `SELECT w.* FROM workspaces w
           JOIN workspace_participants p ON p.workspace_id = w.id
           WHERE p.actor_id = ? AND p.actor_type = ?
           ORDER BY w.created_at`,
        )
        .all(actor.actorId, actor.actorType) as WorkspaceRow[];
      return rows.map(mapWorkspace);
    },

    addParticipant(participant) {
      db.prepare(
        "INSERT INTO workspace_participants (workspace_id, actor_id, actor_type, role, joined_at) VALUES (?, ?, ?, ?, ?)",
      ).run(
        participant.workspaceId,
        participant.actor.actorId,
        participant.actor.actorType,
        participant.role,
        participant.joinedAt,
      );
    },

    getParticipant(workspaceId, actor) {
      const row = db
        .prepare("SELECT * FROM workspace_participants WHERE workspace_id = ? AND actor_id = ? AND actor_type = ?")
        .get(workspaceId, actor.actorId, actor.actorType) as ParticipantRow | undefined;
      return row ? mapParticipant(row) : undefined;
    },

    listParticipants(workspaceId) {
      const rows = db
        .prepare("SELECT * FROM workspace_participants WHERE workspace_id = ? ORDER BY joined_at")
        .all(workspaceId) as ParticipantRow[];
      return rows.map(mapParticipant);
    },

    pageParticipants(workspaceId, query) {
      const listed = pageParticipantsSql(workspaceId, query);
      const counted = countParticipantsSql(workspaceId, query.humanOwnerId);
      const rows = db.prepare(listed.sql).all(...listed.params) as ParticipantPageRow[];
      const total = readCount(db.prepare(counted.sql).get(...counted.params) as { count: number } | undefined);
      const page = takeLimitPlusOne(rows, query.limit);
      return { items: page.items.map(mapListedParticipant), total, hasMore: page.hasMore };
    },

    countParticipants(workspaceId, humanOwnerId) {
      const statement = countParticipantsSql(workspaceId, humanOwnerId);
      return readCount(db.prepare(statement.sql).get(...statement.params) as { count: number } | undefined);
    },

    updateParticipantRole(workspaceId, actor, role) {
      db.prepare(
        "UPDATE workspace_participants SET role = ? WHERE workspace_id = ? AND actor_id = ? AND actor_type = ?",
      ).run(role, workspaceId, actor.actorId, actor.actorType);
    },

    // --- contribution objects ---
    createGoal(goal) {
      db.prepare(
        "INSERT INTO goals (id, workspace_id, title, description, status, created_by_actor_id, created_by_actor_type, agent_session_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      ).run(
        goal.id,
        goal.workspaceId,
        goal.title,
        goal.description ?? null,
        goal.status,
        goal.createdBy.actorId,
        goal.createdBy.actorType,
        goal.agentSessionId ?? null,
        goal.createdAt,
        goal.updatedAt,
      );
    },

    getGoal(id) {
      const row = db.prepare("SELECT * FROM goals WHERE id = ?").get(id) as GoalRow | undefined;
      return row ? mapGoal(row) : undefined;
    },

    getGoalForWorkspace(workspaceId) {
      const active = db
        .prepare(
          `SELECT * FROM goals WHERE workspace_id = ? AND status = 'active'
           ORDER BY updated_at DESC, created_at DESC, rowid DESC LIMIT 1`,
        )
        .get(workspaceId) as GoalRow | undefined;
      if (active !== undefined) {
        return mapGoal(active);
      }
      const row = db
        .prepare(
          `SELECT * FROM goals WHERE workspace_id = ?
           ORDER BY updated_at DESC, created_at DESC, rowid DESC LIMIT 1`,
        )
        .get(workspaceId) as GoalRow | undefined;
      return row ? mapGoal(row) : undefined;
    },

    updateGoal(id, patch) {
      const sets = ["updated_at = ?"];
      const values: unknown[] = [patch.updatedAt];
      if (patch.title !== undefined) {
        sets.push("title = ?");
        values.push(patch.title);
      }
      if (patch.description !== undefined) {
        sets.push("description = ?");
        values.push(patch.description);
      }
      if (patch.status !== undefined) {
        sets.push("status = ?");
        values.push(patch.status);
      }
      values.push(id);
      db.prepare(`UPDATE goals SET ${sets.join(", ")} WHERE id = ?`).run(...values);
    },

    createTask(task) {
      db.prepare(
        "INSERT INTO tasks (id, workspace_id, title, description, status, assignee_actor_id, assignee_actor_type, created_by_actor_id, created_by_actor_type, agent_session_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      ).run(
        task.id,
        task.workspaceId,
        task.title,
        task.description ?? null,
        task.status,
        task.assignee?.actorId ?? null,
        task.assignee?.actorType ?? null,
        task.createdBy.actorId,
        task.createdBy.actorType,
        task.agentSessionId ?? null,
        task.createdAt,
        task.updatedAt,
      );
    },

    getTask(id) {
      const row = db.prepare("SELECT * FROM tasks WHERE id = ?").get(id) as TaskRow | undefined;
      return row ? mapTask(row) : undefined;
    },

    listTasks(workspaceId) {
      const rows = db
        .prepare("SELECT * FROM tasks WHERE workspace_id = ? ORDER BY created_at, rowid")
        .all(workspaceId) as TaskRow[];
      return rows.map(mapTask);
    },

    updateTask(id, patch) {
      const sets = ["updated_at = ?"];
      const values: unknown[] = [patch.updatedAt];
      if (patch.title !== undefined) {
        sets.push("title = ?");
        values.push(patch.title);
      }
      if (patch.description !== undefined) {
        sets.push("description = ?");
        values.push(patch.description);
      }
      if (patch.status !== undefined) {
        sets.push("status = ?");
        values.push(patch.status);
      }
      if (patch.assignee !== undefined) {
        if (patch.assignee === null) {
          sets.push("assignee_actor_id = ?", "assignee_actor_type = ?");
          values.push(null, null);
        } else {
          sets.push("assignee_actor_id = ?", "assignee_actor_type = ?");
          values.push(patch.assignee.actorId, patch.assignee.actorType);
        }
      }
      values.push(id);
      db.prepare(`UPDATE tasks SET ${sets.join(", ")} WHERE id = ?`).run(...values);
    },

    createFinding(finding) {
      try {
        db.prepare(INSERT_FINDING_SQL).run(...findingInsertParams(finding));
      } catch (error) {
        throw asCorrectionConflict(error);
      }
    },

    getFinding(id) {
      const row = db.prepare("SELECT * FROM findings WHERE id = ?").get(id) as FindingRow | undefined;
      return row ? mapFinding(row) : undefined;
    },

    listFindings(workspaceId) {
      const rows = db
        .prepare("SELECT * FROM findings WHERE workspace_id = ? ORDER BY created_at, rowid")
        .all(workspaceId) as FindingRow[];
      return rows.map(mapFinding);
    },

    createDecision(decision) {
      try {
        db.prepare(INSERT_DECISION_SQL).run(...decisionInsertParams(decision));
      } catch (error) {
        throw asCorrectionConflict(error);
      }
    },

    getDecision(id) {
      const row = db.prepare("SELECT * FROM decisions WHERE id = ?").get(id) as DecisionRow | undefined;
      return row ? mapDecision(row) : undefined;
    },

    listDecisions(workspaceId) {
      const rows = db
        .prepare("SELECT * FROM decisions WHERE workspace_id = ? ORDER BY created_at, rowid")
        .all(workspaceId) as DecisionRow[];
      return rows.map(mapDecision);
    },

    updateDecision(id, patch) {
      const sets = ["updated_at = ?"];
      const values: unknown[] = [patch.updatedAt];
      if (patch.summary !== undefined) {
        sets.push("summary = ?");
        values.push(patch.summary);
      }
      if (patch.rationale !== undefined) {
        sets.push("rationale = ?");
        values.push(patch.rationale);
      }
      if (patch.status !== undefined) {
        sets.push("status = ?");
        values.push(patch.status);
      }
      if (patch.approvedBy !== undefined) {
        if (patch.approvedBy === null) {
          sets.push("approved_by_actor_id = ?", "approved_by_actor_type = ?");
          values.push(null, null);
        } else {
          sets.push("approved_by_actor_id = ?", "approved_by_actor_type = ?");
          values.push(patch.approvedBy.actorId, patch.approvedBy.actorType);
        }
      }
      values.push(id);
      db.prepare(`UPDATE decisions SET ${sets.join(", ")} WHERE id = ?`).run(...values);
    },

    createArtifact(artifact) {
      db.prepare(
        "INSERT INTO artifacts (id, workspace_id, type, title, uri_or_path, metadata, created_by_actor_id, created_by_actor_type, agent_session_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      ).run(
        artifact.id,
        artifact.workspaceId,
        artifact.type,
        artifact.title,
        artifact.uriOrPath,
        artifact.metadata === undefined ? null : JSON.stringify(artifact.metadata),
        artifact.createdBy.actorId,
        artifact.createdBy.actorType,
        artifact.agentSessionId ?? null,
        artifact.createdAt,
      );
    },

    getArtifact(id) {
      const row = db.prepare("SELECT * FROM artifacts WHERE id = ?").get(id) as ArtifactRow | undefined;
      return row ? mapArtifact(row) : undefined;
    },

    listArtifacts(workspaceId) {
      const rows = db
        .prepare("SELECT * FROM artifacts WHERE workspace_id = ? ORDER BY created_at, rowid")
        .all(workspaceId) as ArtifactRow[];
      return rows.map(mapArtifact);
    },

    // --- workspace conversation ---
    createWorkspaceMessage(message) {
      db.prepare(INSERT_WORKSPACE_MESSAGE_SQL).run(...workspaceMessageInsertParams(message));
    },

    getWorkspaceMessage(id) {
      const row = db.prepare("SELECT * FROM workspace_messages WHERE id = ?").get(id) as WorkspaceMessageRow | undefined;
      return row ? mapWorkspaceMessage(row) : undefined;
    },

    getWorkspaceMessageByRequest(workspaceId, authorActorId, requestId) {
      const row = db
        .prepare(
          "SELECT * FROM workspace_messages WHERE workspace_id = ? AND created_by_actor_id = ? AND request_id = ? LIMIT 1",
        )
        .get(workspaceId, authorActorId, requestId) as WorkspaceMessageRow | undefined;
      return row ? mapWorkspaceMessage(row) : undefined;
    },

    insertWorkspaceMessageReference(reference) {
      db.prepare(INSERT_MESSAGE_REFERENCE_SQL).run(...messageReferenceInsertParams(reference));
    },

    listWorkspaceMessageReferences(messageId) {
      const rows = db
        .prepare("SELECT * FROM workspace_message_references WHERE message_id = ? ORDER BY rowid")
        .all(messageId) as MessageReferenceRow[];
      return rows.map(mapMessageReference);
    },

    pageWorkspaceMessages(workspaceId, query) {
      const statement = pageWorkspaceMessagesSql(workspaceId, query);
      const rows = db
        .prepare(statement.sql)
        .all(...statement.params) as Array<WorkspaceMessageRow & { entry_rowid: number }>;
      // Ascending rows; the extra oldest row (beyond `limit`) proves older rows exist.
      let olderExist = false;
      if (rows.length > query.limit) {
        olderExist = true;
        rows.shift();
      }
      return { items: rows.map(mapWorkspaceMessage), olderExist };
    },

    countWorkspaceMessages(workspaceId) {
      const statement = countWorkspaceMessagesSql(workspaceId);
      return readCount(db.prepare(statement.sql).get(...statement.params) as { count: number } | undefined);
    },

    // --- action proposals (ACT-001) ---
    createActionProposal(proposal, intentJson, targetKey) {
      try {
        db.prepare(ACTION_PROPOSAL_INSERT_SQL).run(...actionProposalInsertParams(proposal, intentJson, targetKey));
      } catch (error) {
        throw asCorrectionConflict(error);
      }
    },

    getActionProposal(id) {
      const row = db.prepare("SELECT * FROM action_proposals WHERE id = ?").get(id) as
        | ActionProposalRow
        | undefined;
      return row ? mapActionProposal(row) : undefined;
    },

    countActionProposals(workspaceId) {
      const row = db
        .prepare("SELECT COUNT(*) AS count FROM action_proposals WHERE workspace_id = ?")
        .get(workspaceId) as { count: number | bigint } | undefined;
      return Number(row?.count ?? 0);
    },

    pageActionProposals(workspaceId, query) {
      const params: unknown[] = [workspaceId];
      let afterSql = "";
      if (query.after !== undefined) {
        afterSql = "AND (updated_at < ? OR (updated_at = ? AND id > ?))";
        params.push(query.after.at, query.after.at, query.after.id);
      }
      const rows = db
        .prepare(
          `SELECT * FROM action_proposals WHERE workspace_id = ? ${afterSql}
           ORDER BY updated_at DESC, id ASC LIMIT ?`,
        )
        .all(...params, query.limit + 1) as ActionProposalRow[];
      const page = takeLimitPlusOne(rows, query.limit);
      const last = page.items[page.items.length - 1];
      return {
        items: page.items.map(mapActionProposal),
        total: this.countActionProposals(workspaceId),
        hasMore: page.hasMore,
        ...(page.hasMore && last
          ? { next: { at: last.updated_at, id: last.id } }
          : {}),
      };
    },

    updateActionProposal(id, patch, expected) {
      const statement = actionProposalUpdateStatement(id, patch, expected);
      try {
        const info = db.prepare(statement.sql).run(...statement.params);
        return info.changes === 1;
      } catch (error) {
        throw asCorrectionConflict(error);
      }
    },

    createActionTargetReservation(input) {
      try {
        db.prepare(
          "INSERT INTO action_target_reservations (workspace_id, target_key, proposal_id, reservation_id, reserved_at) VALUES (?, ?, ?, ?, ?)",
        ).run(input.workspaceId, input.targetKey, input.proposalId, input.reservationId, input.reservedAt);
      } catch (error) {
        throw new Conflict(
          `Provider target ${input.targetKey} in workspace ${input.workspaceId} is already reserved`,
          { recoveryCode: "target_already_reserved", workspaceId: input.workspaceId },
        );
      }
    },

    getActionTargetReservation(workspaceId, targetKey) {
      const row = db
        .prepare("SELECT proposal_id, reservation_id FROM action_target_reservations WHERE workspace_id = ? AND target_key = ?")
        .get(workspaceId, targetKey) as { proposal_id: string; reservation_id: string } | undefined;
      return row ? { proposalId: row.proposal_id, reservationId: row.reservation_id } : undefined;
    },

    createActionReceipt(receipt) {
      try {
        db.prepare(ACTION_RECEIPT_INSERT_SQL).run(...actionReceiptInsertParams(receipt));
      } catch (error) {
        throw new Conflict(`Duplicate action receipt for proposal ${receipt.proposalId}`, {
          recoveryCode: "receipt_already_recorded",
          proposalId: receipt.proposalId,
        });
      }
    },

    getActionReceipt(id) {
      const row = db.prepare("SELECT * FROM action_receipts WHERE id = ?").get(id) as
        | ActionReceiptRow
        | undefined;
      return row ? mapActionReceipt(row) : undefined;
    },

    getActionReceiptByRequestKey(proposalId, actor, requestKey) {
      const row = db
        .prepare("SELECT * FROM action_receipts WHERE proposal_id = ? AND recorded_by_actor_id = ? AND recorded_by_actor_type = ? AND request_key = ?")
        .get(proposalId, actor.actorId, actor.actorType, requestKey) as ActionReceiptRow | undefined;
      return row ? mapActionReceipt(row) : undefined;
    },

    countActionReceipts(workspaceId, proposalId) {
      const row = db
        .prepare("SELECT COUNT(*) AS count FROM action_receipts WHERE workspace_id = ? AND proposal_id = ?")
        .get(workspaceId, proposalId) as { count: number | bigint } | undefined;
      return Number(row?.count ?? 0);
    },

    pageActionReceipts(workspaceId, proposalId, query) {
      const params: unknown[] = [workspaceId, proposalId];
      let afterSql = "";
      if (query.after !== undefined) {
        // Newest-first with insertion-order tiebreak: receipts committed under
        // the same recorded_at (frozen clocks, fast reconciliations) must page
        // in commit order, not random-UUID order. The cursor keeps carrying the
        // receipt id; its rowid is resolved inline so old cursors stay valid.
        afterSql =
          "AND (recorded_at < ? OR (recorded_at = ? AND rowid < (SELECT rowid FROM action_receipts WHERE id = ?)))";
        params.push(query.after.at, query.after.at, query.after.id);
      }
      const rows = db
        .prepare(
          `SELECT * FROM action_receipts WHERE workspace_id = ? AND proposal_id = ? ${afterSql}
           ORDER BY recorded_at DESC, rowid DESC LIMIT ?`,
        )
        .all(...params, query.limit + 1) as ActionReceiptRow[];
      const page = takeLimitPlusOne(rows, query.limit);
      const last = page.items[page.items.length - 1];
      return {
        items: page.items.map(mapActionReceipt),
        total: this.countActionReceipts(workspaceId, proposalId),
        hasMore: page.hasMore,
        ...(page.hasMore && last
          ? { next: { at: last.recorded_at, id: last.id } }
          : {}),
      };
    },

    getActionMutationReceipt(workspaceId, actorId, actorType, method, requestKey) {
      const row = db
        .prepare(
          "SELECT * FROM action_mutation_receipts WHERE workspace_id = ? AND actor_id = ? AND actor_type = ? AND method = ? AND request_key = ?",
        )
        .get(workspaceId, actorId, actorType, method, requestKey) as ActionMutationReceiptRow | undefined;
      return row ? mapActionMutationReceipt(row) : undefined;
    },

    putActionMutationReceipt(receipt) {
      db.prepare(ACTION_MUTATION_RECEIPT_INSERT_SQL).run(...actionMutationReceiptParams(receipt));
    },

    getGithubSourceBinding(sourceId) {
      const row = db.prepare("SELECT * FROM github_source_bindings WHERE source_id = ?").get(sourceId) as
        | GithubSourceBindingRow
        | undefined;
      return row ? mapGithubSourceBinding(row) : undefined;
    },

    createGithubSourceBinding(binding) {
      try {
        db.prepare(GITHUB_SOURCE_BINDING_INSERT_SQL).run(...githubSourceBindingParams(binding));
      } catch (error) {
        throw new Conflict(`GitHub source ${binding.sourceId} is already bound`, {
          recoveryCode: "source_already_bound",
        });
      }
    },

    listGithubSourceBindings(workspaceId) {
      const rows = db
        .prepare("SELECT * FROM github_source_bindings WHERE workspace_id = ? ORDER BY first_used_at, source_id")
        .all(workspaceId) as GithubSourceBindingRow[];
      return rows.map(mapGithubSourceBinding);
    },

    updateGithubSourceBindingFingerprint(sourceId, authorityFingerprint) {
      db.prepare("UPDATE github_source_bindings SET authority_fingerprint = ? WHERE source_id = ?").run(
        authorityFingerprint,
        sourceId,
      );
    },

    getGithubIngressDelivery(sourceId, deliveryId) {
      const row = db
        .prepare("SELECT * FROM github_ingress_deliveries WHERE source_id = ? AND delivery_id = ?")
        .get(sourceId, deliveryId) as GithubIngressDeliveryRow | undefined;
      return row ? mapGithubIngressDelivery(row) : undefined;
    },

    createGithubIngressDelivery(delivery) {
      try {
        db.prepare(GITHUB_INGRESS_DELIVERY_INSERT_SQL).run(...githubIngressDeliveryParams(delivery));
      } catch {
        throw new Conflict("GitHub delivery identity already recorded", {
          recoveryCode: "delivery_conflict",
        });
      }
    },

    getGithubIngressReceiptByAttempt(workspaceId, attemptKey) {
      const row = db
        .prepare("SELECT * FROM github_ingress_receipts WHERE workspace_id = ? AND attempt_key = ?")
        .get(workspaceId, attemptKey) as GithubIngressReceiptRow | undefined;
      return row ? mapGithubIngressReceipt(row) : undefined;
    },

    listGithubIngressReceiptsForProposal(workspaceId, proposalId) {
      const rows = db
        .prepare(
          `SELECT * FROM github_ingress_receipts
           WHERE workspace_id = ? AND proposal_id = ?
           ORDER BY received_at DESC, finding_id ASC`,
        )
        .all(workspaceId, proposalId) as GithubIngressReceiptRow[];
      return rows.map(mapGithubIngressReceipt);
    },

    createGithubIngressReceipt(receipt) {
      try {
        db.prepare(GITHUB_INGRESS_RECEIPT_INSERT_SQL).run(...githubIngressReceiptParams(receipt));
      } catch {
        throw new Conflict("GitHub completion receipt already recorded", {
          recoveryCode: "semantic_conflict",
        });
      }
    },

    // --- activity / provenance ---
    createContribution(contribution) {
      const params = [
        contribution.id,
        contribution.workspaceId,
        contribution.actor.actorId,
        contribution.actor.actorType,
        contribution.agentSessionId ?? null,
        contribution.action,
        contribution.objectType,
        contribution.objectId,
        contribution.payload === undefined ? null : JSON.stringify(contribution.payload),
        contribution.workspaceId,
        contribution.createdAt,
      ];
      // The position subquery runs with the insert, including inside a transaction.
      // A JavaScript read would be wrong under D1, and a unique collision is retried.
      const insert = db.prepare(CONTRIBUTION_INSERT_SQL);
      for (let attempt = 0; attempt < APPEND_POSITION_ATTEMPTS; attempt += 1) {
        try {
          insert.run(...params);
          return;
        } catch (error) {
          if (!isAppendPositionConflict(error) || attempt === APPEND_POSITION_ATTEMPTS - 1) throw error;
        }
      }
    },

    getContribution(id) {
      const row = db.prepare("SELECT * FROM contributions WHERE id = ?").get(id) as ContributionRow | undefined;
      return row ? mapContribution(row) : undefined;
    },

    listContributions(workspaceId) {
      const rows = db
        .prepare("SELECT * FROM contributions WHERE workspace_id = ? ORDER BY created_at, rowid")
        .all(workspaceId) as ContributionRow[];
      return rows.map(mapContribution);
    },

    maxAppendPosition(workspaceId) {
      const row = db
        .prepare(
          "SELECT COALESCE(MAX(append_position), 0) AS append_position FROM contributions WHERE workspace_id = ?",
        )
        .get(workspaceId) as { append_position: number | bigint | string | null } | undefined;
      return Number(row?.append_position ?? 0);
    },

    countObjectsByStatus(kind, workspaceId) {
      const statement = countByStatusSql(kind, workspaceId);
      const rows = db.prepare(statement.sql).all(...statement.params) as Array<{ status: string; count: number | bigint | string }>;
      return rows.map((row) => ({ status: row.status, count: Number(row.count) }));
    },

    countObjects(kind, workspaceId) {
      const statement = countRowsSql(kind, workspaceId);
      return readCount(db.prepare(statement.sql).get(...statement.params) as { count: number } | undefined);
    },

    pageDecisions(workspaceId, query) {
      const listed = pageDecisionsSql(workspaceId, query);
      const counted = countDecisionsSql(workspaceId, query.statuses);
      const rows = db.prepare(listed.sql).all(...listed.params) as Array<DecisionRow & RankedRow>;
      const total = readCount(db.prepare(counted.sql).get(...counted.params) as { count: number } | undefined);
      return rankedPage(rows, query.limit, total, mapDecision);
    },

    countDecisions(workspaceId, statuses) {
      const statement = countDecisionsSql(workspaceId, statuses);
      return readCount(db.prepare(statement.sql).get(...statement.params) as { count: number } | undefined);
    },

    pageTasks(workspaceId, query) {
      const listed = pageTasksSql(workspaceId, query);
      const counted = countTasksSql(workspaceId, query.statuses);
      const rows = db.prepare(listed.sql).all(...listed.params) as Array<TaskRow & RankedRow>;
      const total = readCount(db.prepare(counted.sql).get(...counted.params) as { count: number } | undefined);
      return rankedPage(rows, query.limit, total, mapTask);
    },

    countTasks(workspaceId, statuses) {
      const statement = countTasksSql(workspaceId, statuses);
      return readCount(db.prepare(statement.sql).get(...statement.params) as { count: number } | undefined);
    },

    pageFindings(workspaceId, query) {
      const listed = pageFindingsSql(workspaceId, query);
      const counted = countFindingsSql(workspaceId, query.currentness);
      const rows = db.prepare(listed.sql).all(...listed.params) as Array<FindingRow & RankedRow>;
      const total = readCount(db.prepare(counted.sql).get(...counted.params) as { count: number } | undefined);
      return rankedPage(rows, query.limit, total, mapFinding);
    },

    pageArtifacts(workspaceId, query) {
      const listed = pageArtifactsSql(workspaceId, query);
      const counted = countRowsSql("artifacts", workspaceId);
      const rows = db.prepare(listed.sql).all(...listed.params) as Array<ArtifactRow & RankedRow>;
      const total = readCount(db.prepare(counted.sql).get(...counted.params) as { count: number } | undefined);
      return rankedPage(rows, query.limit, total, mapArtifact);
    },

    readMemoryHealthSnapshot(workspaceId) {
      const run = <T>(sql: string): T[] => db.prepare(sql).all(workspaceId) as T[];
      const tip = db.prepare(MEMORY_HEALTH_TIP_SQL).get(workspaceId) as MemoryHealthTipRow | undefined;
      const rows = assembleMemoryHealthRows({
        decisions: run<DecisionJoinRow>(MEMORY_HEALTH_DECISIONS_SQL),
        findings: run<FindingJoinRow>(MEMORY_HEALTH_FINDINGS_SQL),
        tasks: run<TaskJoinRow>(MEMORY_HEALTH_TASKS_SQL),
        proposals: run<ProposalJoinRow>(MEMORY_HEALTH_PROPOSALS_SQL),
      });
      return { tip: mapMemoryHealthTip(tip), rows };
    },

    readAttentionSnapshot(workspaceId, request) {
      const run = <T>(sql: string): T[] => db.prepare(sql).all(workspaceId) as T[];
      const tip = db.prepare(ATTENTION_TIP_SQL).get(workspaceId) as AttentionTipSqlRow | undefined;
      const memoryHealth = assembleMemoryHealthRows({
        decisions: run<DecisionJoinRow>(MEMORY_HEALTH_DECISIONS_SQL),
        findings: run<FindingJoinRow>(MEMORY_HEALTH_FINDINGS_SQL),
        tasks: run<TaskJoinRow>(MEMORY_HEALTH_TASKS_SQL),
        proposals: run<ProposalJoinRow>(MEMORY_HEALTH_PROPOSALS_SQL),
      });
      const scans = attentionScanStatements(workspaceId, request).map((statement) => ({
        key: statement.key,
        rows: db.prepare(statement.list.sql).all(...statement.list.params) as unknown[],
        count: db.prepare(statement.count.sql).get(...statement.count.params) as AttentionCountSqlRow | undefined,
      }));
      return assembleAttentionSnapshot({ tip, memoryHealth, scans });
    },

    recallSection(workspaceId, section, query) {
      const listed = recallSectionSql(workspaceId, section, query);
      const counted = countRecallSectionSql(workspaceId, section, query.normalizedQuery);
      const rows = db.prepare(listed.sql).all(...listed.params) as Parameters<typeof mapRecallHitRow>[0][];
      const total = readCount(db.prepare(counted.sql).get(...counted.params) as { count: number } | undefined);
      const page = takeLimitPlusOne(rows, query.limit);
      return { items: page.items.map(mapRecallHitRow), total, hasMore: page.hasMore };
    },

    recallGoal(workspaceId, normalizedQuery) {
      const statement = recallGoalSql(workspaceId, normalizedQuery);
      const row = db.prepare(statement.sql).get(...statement.params) as Parameters<typeof mapRecallGoalRow>[0] | undefined;
      return row === undefined ? undefined : mapRecallGoalRow(row);
    },

    recallDecisionSet(workspaceId, query) {
      const listed = recallDecisionSetSql(workspaceId, query);
      const counted = countRecallDecisionSetSql(workspaceId, query.normalizedQuery);
      const rows = db.prepare(listed.sql).all(...listed.params) as Parameters<typeof mapRecallDecisionMemberRow>[0][];
      const total = readCount(db.prepare(counted.sql).get(...counted.params) as { count: number } | undefined);
      const page = takeLimitPlusOne(rows, query.limit);
      return { members: page.items.map(mapRecallDecisionMemberRow), total, hasMore: page.hasMore };
    },

    pageRecordHistory(workspaceId, query) {
      const listed = pageRecordHistorySql(workspaceId, query);
      const counted = countRecordHistorySql(workspaceId, query);
      const rows = db.prepare(listed.sql).all(...listed.params) as ContributionRow[];
      const total = readCount(db.prepare(counted.sql).get(...counted.params) as { count: number } | undefined);
      const page = takeLimitPlusOne(rows, query.limit);
      return { items: page.items.map(mapContribution), total, hasMore: page.hasMore };
    },

    pageContributions(workspaceId, query) {
      const listed = pageContributionsSql(workspaceId, query);
      const counted = countContributionsPageSql(workspaceId, query);
      const rows = db.prepare(listed.sql).all(...listed.params) as ContributionRow[];
      const total = readCount(db.prepare(counted.sql).get(...counted.params) as { count: number } | undefined);
      const page = takeLimitPlusOne(rows, query.limit);
      const last = page.items[page.items.length - 1];
      return {
        items: page.items.map(mapContribution),
        total,
        hasMore: page.hasMore,
        ...(page.hasMore && last ? { next: { rank: 0, at: last.created_at, id: last.id } } : {}),
      };
    },

    listRecentContributionWindow(workspaceId, limit) {
      const listed = recentContributionsSql(workspaceId, limit);
      const rows = db.prepare(listed.sql).all(...listed.params) as ContributionRow[];
      const total = this.countObjects("contributions", workspaceId);
      return { items: rows.map(mapContribution), total, hasMore: total > rows.length };
    },

    listContributionsSince(workspaceId, contributionId, limit) {
      const anchor = contributionAnchor(workspaceId, contributionId);
      if (anchor === undefined) return { found: false, items: [], total: 0, hasMore: false };
      const listed = contributionsSinceSql(workspaceId, anchor, limit);
      const counted = countContributionsSinceSql(workspaceId, anchor);
      const rows = db.prepare(listed.sql).all(...listed.params) as ContributionRow[];
      const total = readCount(db.prepare(counted.sql).get(...counted.params) as { count: number } | undefined);
      const page = newestChronologicalWindow(rows, limit);
      return { found: true, items: page.items.map(mapContribution), total, hasMore: page.hasMore };
    },

    listContributionsBefore(workspaceId, contributionId, limit) {
      const anchor = contributionAnchor(workspaceId, contributionId);
      if (anchor === undefined) return { found: false, items: [], total: 0, hasMore: false };
      const listed = contributionsBeforeSql(workspaceId, anchor, limit);
      const rows = db.prepare(listed.sql).all(...listed.params) as ContributionRow[];
      const total = this.countObjects("contributions", workspaceId);
      const page = newestChronologicalWindow(rows, limit);
      return { found: true, items: page.items.map(mapContribution), total, hasMore: page.hasMore };
    },

    // --- actor tokens (hashes only) ---
    createActorToken(token) {
      db.prepare(
        "INSERT INTO actor_tokens (id, actor_id, actor_type, token_hash, created_at, revoked_at) VALUES (?, ?, ?, ?, ?, ?)",
      ).run(
        token.id,
        token.actor.actorId,
        token.actor.actorType,
        token.tokenHash,
        token.createdAt,
        token.revokedAt ?? null,
      );
    },

    getActorTokenByHash(tokenHash) {
      const row = db
        .prepare("SELECT * FROM actor_tokens WHERE token_hash = ?")
        .get(tokenHash) as ActorTokenRow | undefined;
      return row ? mapActorToken(row) : undefined;
    },

    revokeActorToken(id, revokedAt) {
      db.prepare("UPDATE actor_tokens SET revoked_at = ? WHERE id = ?").run(revokedAt, id);
    },

    // --- workspace invites ---
    createInvite(invite) {
      db.prepare(
        "INSERT INTO workspace_invites (id, workspace_id, actor_id, actor_type, role, invited_by_actor_id, invited_by_actor_type, created_at, consumed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      ).run(
        invite.id,
        invite.workspaceId,
        invite.actor.actorId,
        invite.actor.actorType,
        invite.role,
        invite.invitedBy.actorId,
        invite.invitedBy.actorType,
        invite.createdAt,
        invite.consumedAt ?? null,
      );
    },

    getOpenInvite(workspaceId, actor) {
      const row = db
        .prepare(
          `SELECT * FROM workspace_invites
           WHERE workspace_id = ? AND actor_id = ? AND actor_type = ? AND consumed_at IS NULL
           ORDER BY created_at, rowid LIMIT 1`,
        )
        .get(workspaceId, actor.actorId, actor.actorType) as WorkspaceInviteRow | undefined;
      return row ? mapWorkspaceInvite(row) : undefined;
    },

    consumeInvite(id, consumedAt) {
      db.prepare("UPDATE workspace_invites SET consumed_at = ? WHERE id = ?").run(consumedAt, id);
    },

    listInvites(workspaceId) {
      const rows = db
        .prepare("SELECT * FROM workspace_invites WHERE workspace_id = ? ORDER BY created_at, rowid")
        .all(workspaceId) as WorkspaceInviteRow[];
      return rows.map(mapWorkspaceInvite);
    },

    createEnrollmentInvitation(invitation, contribution) {
      try {
        return executeEnrollment(issueEnrollmentStatements(invitation, contribution, globalThis.crypto.randomUUID()));
      } catch (error) {
        if (isIssueRequestConflict(error)) return false;
        throw error;
      }
    },
    getEnrollmentInvitationByIssueRequest(workspaceId, issuedByHumanId, issueRequestId) {
      const row = db.prepare(ENROLLMENT_BY_ISSUE_REQUEST_SQL).get(workspaceId, issuedByHumanId, issueRequestId) as EnrollmentInvitationRow | undefined;
      return row === undefined ? undefined : mapEnrollmentInvitation(row);
    },
    getEnrollmentInvitation(id) {
      const row = db.prepare("SELECT * FROM enrollment_invitations WHERE id = ?").get(id) as EnrollmentInvitationRow | undefined;
      return row === undefined ? undefined : mapEnrollmentInvitation(row);
    },
    listActiveEnrollmentInvitations(workspaceId, now) {
      return (db.prepare(LIST_ACTIVE_ENROLLMENT_INVITATIONS_SQL).all(workspaceId, now) as EnrollmentInvitationRow[]).map(mapEnrollmentInvitation);
    },
    getEnrollmentInvitationByHash(secretHash) {
      const row = db.prepare("SELECT * FROM enrollment_invitations WHERE secret_hash = ?").get(secretHash) as EnrollmentInvitationRow | undefined;
      return row === undefined ? undefined : mapEnrollmentInvitation(row);
    },
    revokeEnrollmentInvitation(input) {
      return executeEnrollment(revokeEnrollmentStatements(input, globalThis.crypto.randomUUID()));
    },
    declineEnrollmentInvitation(input) {
      return executeEnrollment(declineEnrollmentStatements(input, globalThis.crypto.randomUUID()));
    },
    provisionEnrollment(plan) {
      return executeEnrollment(provisionEnrollmentStatements(plan, globalThis.crypto.randomUUID()));
    },
    getOwnedAgentEnrollment(workspaceId, humanId, harness) {
      const row = db.prepare("SELECT * FROM managed_agent_slots WHERE workspace_id = ? AND human_id = ? AND harness = ?")
        .get(workspaceId, humanId, harness) as OwnedAgentEnrollmentRow | undefined;
      return row === undefined ? undefined : mapOwnedAgentEnrollment(row);
    },
    provisionOwnedAgent(plan) {
      return executeEnrollment(provisionOwnedAgentStatements(plan, globalThis.crypto.randomUUID()));
    },

    // --- domain events ---
    createDomainEvent(event) {
      db.prepare(
        "INSERT INTO domain_events (id, spec_version, type, occurred_at, workspace_id, actor_id, actor_type, subject_type, subject_id, summary, data, body, contribution_id, agent_session_id, on_behalf_of_actor_id, on_behalf_of_actor_type, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      ).run(
        event.id,
        event.specVersion,
        event.type,
        event.occurredAt,
        event.workspaceId,
        event.actor.actorId,
        event.actor.actorType,
        event.subjectType,
        event.subjectId,
        event.summary,
        JSON.stringify(event.data),
        event.body,
        event.contributionId,
        event.agentSessionId ?? null,
        event.onBehalfOf?.actorId ?? null,
        event.onBehalfOf?.actorType ?? null,
        event.createdAt,
      );
    },

    getDomainEvent(id) {
      const row = db.prepare("SELECT * FROM domain_events WHERE id = ?").get(id) as DomainEventRow | undefined;
      return row ? mapDomainEvent(row) : undefined;
    },

    listDomainEventsForWorkspace(workspaceId) {
      const rows = db
        .prepare("SELECT * FROM domain_events WHERE workspace_id = ? ORDER BY occurred_at, rowid")
        .all(workspaceId) as DomainEventRow[];
      return rows.map(mapDomainEvent);
    },

    // Operational delivery state, not Contributions.
    createWebhookDelivery(delivery) {
      db.prepare(
        "INSERT INTO webhook_deliveries (id, event_id, bridge_id, status, attempt_count, next_attempt_at, claimed_at, claim_token, last_error, delivered_at, config_fingerprint, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      ).run(
        delivery.id,
        delivery.eventId,
        delivery.bridgeId,
        delivery.status,
        delivery.attemptCount,
        delivery.nextAttemptAt ?? null,
        delivery.claimedAt ?? null,
        delivery.claimToken ?? null,
        delivery.lastError ?? null,
        delivery.deliveredAt ?? null,
        delivery.configFingerprint ?? null,
        delivery.createdAt,
        delivery.updatedAt,
      );
    },

    getWebhookDelivery(id) {
      const row = db.prepare("SELECT * FROM webhook_deliveries WHERE id = ?").get(id) as
        | WebhookDeliveryRow
        | undefined;
      return row ? mapWebhookDelivery(row) : undefined;
    },

    listWebhookDeliveries() {
      const rows = db
        .prepare("SELECT * FROM webhook_deliveries ORDER BY created_at, rowid")
        .all() as WebhookDeliveryRow[];
      return rows.map(mapWebhookDelivery);
    },

    countWebhookDeliveries() {
      const rows = db
        .prepare("SELECT status, COUNT(*) AS count FROM webhook_deliveries GROUP BY status")
        .all() as Array<{ status: string; count: number }>;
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

    listDueWebhookDeliveries(input) {
      // LIMIT in the statement, not a slice after the read (PSA-001 / P1): a
      // 10k-row backlog must not be read and mapped in full for a 20-row batch.
      // ORDER BY is unchanged, so the bound keeps taking the oldest due rows and
      // a backlog still drains oldest-first across successive sweeps.
      const rows = db
        .prepare(
          `SELECT * FROM webhook_deliveries
           WHERE bridge_id = ?
             AND config_fingerprint = ?
             AND (
               (status = 'pending' AND (next_attempt_at IS NULL OR next_attempt_at <= ?))
               OR (status = 'delivering' AND claimed_at IS NOT NULL AND claimed_at <= ?)
             )
           ORDER BY created_at, rowid
           LIMIT ?`,
        )
        .all(
          input.bridgeId,
          input.configFingerprint,
          input.now,
          input.leaseBefore,
          normalizeDeliveryLimit(input.limit),
        ) as WebhookDeliveryRow[];
      return rows.map(mapWebhookDelivery);
    },

    claimWebhookDelivery(id, input) {
      const claim = db.transaction(() => {
        const row = db.prepare("SELECT * FROM webhook_deliveries WHERE id = ?").get(id) as
          | WebhookDeliveryRow
          | undefined;
        if (
          row === undefined ||
          row.config_fingerprint !== input.configFingerprint ||
          !deliveryIsClaimable(row, input.now, input.leaseBefore)
        ) {
          return undefined;
        }
        const info = db
          .prepare(
            `UPDATE webhook_deliveries
             SET status = 'delivering', claim_token = ?, claimed_at = ?, updated_at = ?
             WHERE id = ? AND claim_token IS NOT DISTINCT FROM ?
               AND config_fingerprint = ?`,
          )
          .run(input.claimToken, input.now, input.now, id, row.claim_token, input.configFingerprint);
        if (info.changes !== 1) return undefined;
        const updated = db.prepare("SELECT * FROM webhook_deliveries WHERE id = ?").get(id) as
          | WebhookDeliveryRow
          | undefined;
        return updated ? mapWebhookDelivery(updated) : undefined;
      });
      return claim();
    },

    markWebhookDeliveryDelivered(id, claimToken, deliveredAt) {
      const info = db
        .prepare(
          `UPDATE webhook_deliveries
           SET status = 'delivered', delivered_at = ?, attempt_count = attempt_count + 1,
               claim_token = NULL, next_attempt_at = NULL, last_error = NULL, updated_at = ?
           WHERE id = ? AND claim_token = ? AND status = 'delivering'`,
        )
        .run(deliveredAt, deliveredAt, id, claimToken);
      return info.changes === 1;
    },

    markWebhookDeliveryRetry(id, claimToken, input) {
      const info = db
        .prepare(
          `UPDATE webhook_deliveries
           SET status = ?, attempt_count = ?, next_attempt_at = ?, last_error = ?,
               claim_token = NULL, claimed_at = NULL, updated_at = ?
           WHERE id = ? AND claim_token = ? AND status = 'delivering'`,
        )
        .run(
          input.status,
          input.attemptCount,
          input.status === "exhausted" ? null : (input.nextAttemptAt ?? null),
          input.lastError ?? null,
          input.updatedAt,
          id,
          claimToken,
        );
      return info.changes === 1;
    },

    countFindings(workspaceId, currentness) {
      const statement = countFindingsSql(workspaceId, currentness);
      return readCount(db.prepare(statement.sql).get(...statement.params) as { count: number } | undefined);
    },

    countHistoricalFindings(workspaceId) {
      const statement = countHistoricalFindingsSql(workspaceId);
      return readCount(db.prepare(statement.sql).get(...statement.params) as { count: number } | undefined);
    },

    listFindingEvidence(findingIds) {
      const statement = listFindingEvidenceSql(findingIds);
      if (statement === undefined) return [];
      return (db.prepare(statement.sql).all(...statement.params) as EvidenceRow[]).map(mapEvidence);
    },

    getFindingEvidence(id) {
      const row = db.prepare("SELECT * FROM finding_evidence WHERE id = ?").get(id) as EvidenceRow | undefined;
      return row === undefined ? undefined : mapEvidence(row);
    },

    insertFindingEvidence(evidence) {
      try {
        db.prepare(INSERT_FINDING_EVIDENCE_SQL).run(...evidenceInsertParams(evidence));
      } catch (error) {
        throw asCorrectionConflict(error);
      }
    },

    deleteFindingEvidence(findingId, artifactId) {
      const result = db.prepare("DELETE FROM finding_evidence WHERE finding_id = ? AND artifact_id = ?").run(findingId, artifactId);
      return result.changes === 1;
    },

    claimFindingTransition(claim) {
      const statements = findingClaimStatements(claim);
      const apply = db.transaction(() => {
        try {
          db.prepare(statements.insert.sql).run(...(statements.insert.params as never[]));
          const updated = db.prepare(statements.update.sql).run(...(statements.update.params as never[]));
          if (updated.changes !== 1) {
            throw new Conflict("The record changed before this correction could commit");
          }
        } catch (error) {
          throw asCorrectionConflict(error);
        }
      });
      apply();
    },

    listDecisionCitations(decisionIds) {
      const statement = listDecisionCitationsSql(decisionIds);
      if (statement === undefined) return [];
      return (db.prepare(statement.sql).all(...statement.params) as CitationRow[]).map(mapCitation);
    },

    getDecisionCitation(id) {
      const row = db.prepare("SELECT * FROM decision_citations WHERE id = ?").get(id) as CitationRow | undefined;
      return row === undefined ? undefined : mapCitation(row);
    },

    listStaleCitedFindingIds(decisionIds) {
      const statement = listStaleCitedFindingIdsSql(decisionIds);
      if (statement === undefined) return [];
      const rows = db.prepare(statement.sql).all(...statement.params) as Array<{ finding_id: string }>;
      return rows.map((row) => row.finding_id);
    },

    insertDecisionCitation(citation) {
      try {
        db.prepare(INSERT_DECISION_CITATION_SQL).run(...citationInsertParams(citation));
      } catch (error) {
        throw asCorrectionConflict(error);
      }
    },

    deleteDecisionCitation(decisionId, findingId) {
      const result = db
        .prepare("DELETE FROM decision_citations WHERE decision_id = ? AND finding_id = ?")
        .run(decisionId, findingId);
      return result.changes === 1;
    },

    claimDecisionTransition(claim) {
      const statements = decisionClaimStatements(claim);
      const apply = db.transaction(() => {
        try {
          db.prepare(statements.insert.sql).run(...(statements.insert.params as never[]));
          const updated = db.prepare(statements.update.sql).run(...(statements.update.params as never[]));
          if (updated.changes !== 1) {
            throw new Conflict("The record changed before this correction could commit");
          }
        } catch (error) {
          throw asCorrectionConflict(error);
        }
      });
      apply();
    },

    // --- infrastructure ---
    transaction(fn) {
      return db.transaction(fn)();
    },

    close() {
      db.close();
    },
  };
}

export interface SqliteStoreOptions {
  observeQuery?: (sql: string) => void;
}

export function openSqliteStore(databasePath: string, options?: SqliteStoreOptions): CampfireStore {
  const db = new Database(databasePath);
  db.pragma("foreign_keys = ON");
  if (!db.memory) {
    db.pragma("journal_mode = WAL");
  }
  applyMigrations(db);
  if (options?.observeQuery !== undefined) {
    const observeQuery = options.observeQuery;
    const prepare = db.prepare.bind(db);
    db.prepare = ((sql: string) => {
      observeQuery(sql);
      return prepare(sql);
    }) as Database.Database["prepare"];
  }
  return createSqliteStore(db);
}

export function openInMemoryStore(options?: SqliteStoreOptions): CampfireStore {
  return openSqliteStore(":memory:", options);
}

/**
 * An in-memory copy of a database that must not change. The file and its journal
 * are only read: they are copied into a private directory, loaded, and the copy
 * is removed. The copy is migrated; writes through the returned store fail.
 */
export function openSnapshotSqliteStore(databasePath: string): CampfireStore {
  const staging = mkdtempSync(join(tmpdir(), "campfire-snapshot-"));
  let image: Buffer;
  try {
    const copy = join(staging, "snapshot.db");
    for (const suffix of ["", "-wal"]) {
      if (suffix !== "" && !existsSync(`${databasePath}${suffix}`)) continue;
      copyFileSync(databasePath + suffix, copy + suffix);
      chmodSync(copy + suffix, 0o600);
    }
    const source = new Database(copy);
    try {
      // Folds the journal into the copy. An in-memory image cannot be in WAL mode.
      source.pragma("journal_mode = DELETE");
      image = source.serialize();
    } finally {
      source.close();
    }
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
  const db = new Database(image);
  db.pragma("foreign_keys = ON");
  applyMigrations(db);
  db.pragma("query_only = ON");
  return createSqliteStore(db);
}

/** Read-only open for operator inspection. Does not migrate or take the write lock. */
export function openReadonlySqliteStore(databasePath: string): CampfireStore {
  const db = new Database(databasePath, { readonly: true, fileMustExist: true });
  return createSqliteStore(db);
}
