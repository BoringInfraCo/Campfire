/**
 * Async Campfire application service for Workers/D1.
 *
 * Mechanical async port of `src/service/campfire-service.ts`: identical
 * orchestration, authorization, domain rules, and provenance semantics
 * (AGENTS.md invariant 5). Storage stays behind the async store boundary
 * (AGENTS.md invariant 7). No new domain entities.
 */
import { MEMORY_HEALTH_REASONS, validateMemoryHealthInput } from "../domain/memory-health.js";
import type { MemoryHealthResult } from "../domain/memory-health.js";
import { memoryHealthFromSnapshot, type GetMemoryHealthInput } from "../service/memory-health-read.js";
import type { AttentionCatchUp, AttentionResult, AttentionAuthority, GetWorkspaceAttentionInput } from "../domain/attention.js";
import { assembleAttentionCatchUp, notRequestedCatchUp, planAttentionCatchUp, type SinceCursor } from "../domain/attention-catchup.js";
import { assertAttentionSnapshotFresh, attentionFromSnapshot, prepareAttentionRequest, snapshotTip } from "../service/attention-read.js";
import type { ActorContext } from "../service/authorization.js";
import { harnessesMatch, prepareRuntimeReport, type AgentSessionRuntimeReport } from "../domain/session-runtime.js";
import { projectAgentSessionPage } from "../service/session-list.js";
import { projectAgentSessionWatch } from "../service/session-watch.js";
import { clampWatchLimit, isShareActive, parseWatchAfter } from "../domain/session-watch.js";
import { deriveSessionWatchState } from "../domain/session-watch.js";
import {
  attentionItemToInboxItem,
  livePresencePeople,
  pageNeedsYouInbox,
  sharedSessionToInboxItem,
  validateNeedsYouLimit,
  type ListNeedsYouInput,
  type ListWorkspacePresenceInput,
  type NeedsYouInboxItem,
  type NeedsYouInboxResult,
  type WorkspacePresenceResult,
} from "../service/needs-you-read.js";
import {
  INSTRUCTION_ACCEPTED_TTL_MS,
  INSTRUCTION_PENDING_MAX,
  INSTRUCTION_RECENT_LIMIT,
  INSTRUCTION_SEND_INTERVAL_MS,
  INSTRUCTION_SETTLE_BATCH,
  INSTRUCTION_STORED_MAX,
  addMs,
  clampInstructionLimit,
  decisionOutcome,
  deriveEffectiveControl,
  deriveInstruction,
  instructionDigestInput,
  parseExpectedVersion,
  parseInstructionAfterSeq,
  parseInstructionDecision,
  validateInstructionRequestId,
  validateInstructionText,
  type AgentSessionInstruction,
  type EffectiveControl,
} from "../domain/session-instruction.js";
import {
  INSTRUCTION_WRITE_ATTEMPTS,
  controlContribution,
  controlVersionMismatch,
  countLive,
  countPending,
  deliverableInstructions,
  instructionLimit,
  instructionRequestConflict,
  isLostInstructionRace,
  notController,
  planInstructionSettlement,
  projectControlView,
  projectInstructionDetail,
  projectInstructionMessage,
  projectInstructionReceipt,
  projectInstructionSummary,
  sendTooSoon,
  sessionBusy,
  sessionNotLive,
  type HumanNames,
  type InstructionContext,
  type SessionAccess,
  type SettledInstructions,
} from "../service/session-instruction.js";

import { ENROLLMENT_HARNESSES, ENROLLMENT_INVITATION_TTL_MS, MAX_ACTIVE_ENROLLMENT_INVITATIONS, normalizeListEnrollmentInvitationsInput, type EnrollmentInvitationList, buildEnrollmentPlan, buildEnrollmentPreview, buildOwnedAgentPlan, declineReceipt, invitationPreviewStatus, invitationLifecycleStatus, invitationView, normalizeEnrollOwnedAgentInput, normalizeEnrollmentCapabilityLookup, normalizeInvitationLookup, normalizeIssueEnrollmentInput, normalizeRedeemEnrollmentInput, revocationReceipt, type EnrollmentInvitation, type EnrollmentReceipt, type OwnedAgentEnrollmentRecord, type OwnedAgentReceipt } from "../domain/enrollment.js";
import type { ListEnrollmentInvitationsInput, EnrollmentDeclineReceipt, EnrollmentInvitationPreview, EnrollmentInvitationView, EnrollmentRevocationReceipt, EnrollOwnedAgentInput, IssueEnrollmentInvitationInput, IssuedEnrollmentInvitation, RedeemEnrollmentInput, RevokeEnrollmentInvitationInput } from "../domain/enrollment.js";
import { createAsyncAuthorizer, type AsyncAuthorizer } from "./async-authorizer.js";
import { assembleWorkspaceContext } from "../service/context-assembly.js";
import { createAsyncCorrectionActions } from "../service/async-correction-actions.js";
import { createAsyncActionProposalActions } from "../service/async-action-proposal-actions.js";
import { attachCitations, attachEvidence } from "../service/correction-read.js";
import { assertFindingCurrentness } from "../store/context-queries.js";
import {
  affectedObjectIds,
  assertCursorWorkspace,
  assertHistoryObjectType,
  assembleCatchUp,
  clampBoundedLimit,
  clampPageLimit,
  compareDecisionKeyset,
  CONTEXT_SCHEMA_VERSION,
  contributionCursor,
  decodeContextCursor,
  decisionFetchLimits,
  decisionRank,
  DEFAULT_CONTEXT_BUDGET,
  DEFAULT_PARTICIPANT_PAGE_SIZE,
  DEFAULT_RECORD_HISTORY_PAGE_SIZE,
  encodeContextCursor,
  genesisContributionCursor,
  MAX_PAGE_SIZE,
  MAX_RECORD_HISTORY_PAGE_SIZE,
  objectCursor,
  ORIENTATION_CHANGE_LOOKAHEAD,
  readParticipantCursor,
  readRecordHistoryCursor,
  selectRecentChanges,
  toContextSlice,
  type ContextBudget,
  type HistoryObjectType,
} from "../domain/context-policy.js";
import {
  deriveRecordedAlignment,
  ORIENTATION_PROVENANCE_LIMIT,
  type ActivityPage,
  type AcceptDecisionOptions,
  type ActionProposalPage,
  type ActionProposalView,
  type ActionReceiptPage,
  type AddArtifactInput,
  type AddDecisionInput,
  type AddFindingInput,
  type CancelActionInput,
  type CiteDecisionBasisInput,
  type CiteFindingEvidenceInput,
  type CorrectFindingInput,
  type AttentionItem,
  type AttentionReason,
  type CheckReadinessInput,
  type CreateAgentInput,
  type CreateGoalInput,
  type CreateHumanInput,
  type CreateTaskInput,
  type CreatedWorkspace,
  type CreateWorkspaceInput,
  type CurrentWork,
  type GetActionProposalInput,
  type GetActivityInput,
  type GetRecordHistoryInput,
  type GetWorkspaceChangesInput,
  type GetWorkspaceContextOptions,
  type ListWorkspaceParticipantsInput,
  type ListWorkspaceMessagesInput,
  type ProjectHandoffPacketInput,
  type RecallWorkspaceInput,
  type InviteToWorkspaceInput,
  type ListActionProposalsInput,
  type ListActionReceiptsInput,
  type ListWorkspaceObjectsInput,
  type JoinWorkspaceInput,
  type ParticipantView,
  type ProposeActionInput,
  type ReadinessStatus,
  type RecordActionOutcomeInput,
  type RecordHistoryPage,
  type RegisterAgentSessionInput,
  type ReportAgentSessionRuntimeInput,
  type ListAgentSessionsInput,
  type AgentSessionListPage,
  type ShareAgentSessionInput,
  type AgentSessionShareResult,
  type AgentSessionUnshareResult,
  type GetAgentSessionWatchInput,
  type AgentSessionWatch,
  type InstructAgentSessionInput,
  type InstructAgentSessionResult,
  type DecideAgentSessionInstructionInput,
  type DecideAgentSessionInstructionResult,
  type GrantAgentSessionControlInput,
  type RevokeAgentSessionControlInput,
  type ListAgentSessionInstructionsInput,
  type AgentSessionInstructionPage,
  type AgentSessionInstructionMessage,
  type AgentSessionControlResult,
  type RemoveDecisionBasisInput,
  type RemoveFindingEvidenceInput,
  type ReserveActionInput,
  type RetireDecisionInput,
  type ReviewActionInput,
  type SinceProjection,
  type SendWorkspaceMessageInput,
  type SuggestedNextAction,
  type UpdateGoalInput,
  type UpdateTaskInput,
  type UpdateWorkspaceInput,
  type WithdrawFindingInput,
  type WorkspaceCatchUp,
  type WorkspaceContext,
  type WorkspaceMessageAuthor,
  type WorkspaceMessagePage,
  type WorkspaceMessageReferenceView,
  type WorkspaceMessageView,
  type WorkspaceObjectPage,
  type WorkspaceParticipantPage,
  type WorkspaceSummary,
  type WorkspaceView,
} from "../service/service.js";
import type {
  ActorRef,
  Agent,
  AgentSession,
  Artifact,
  Contribution,
  ContributionAction,
  ContributionObjectType,
  Decision,
  DecisionCitation,
  DecisionStatus,
  Finding,
  FindingEvidence,
  Goal,
  Human,
  MessageReference,
  MessageReferenceKind,
  Task,
  TaskStatus,
  Workspace,
  WorkspaceInvite,
  WorkspaceMessage,
  WorkspaceParticipant,
} from "../domain/types.js";
import { MESSAGE_REFERENCE_KINDS } from "../domain/types.js";
import { generateRawTokenWeb as generateRawToken, hashTokenWeb as hashTokenAsync } from "./crypto.js";
import {
  readOptionalIdentifier,
  workspaceCreateBody,
  workspaceCreateDisagreement,
  workspaceCreateRequestConflict,
} from "../service/workspace-create.js";
import { isWorkspaceCreateRequestConflict } from "../store/workspace-create-request-schema.js";
import { isWorkspaceCreateSessionClaimConflict } from "../store/workspace-create-session-claim-schema.js";
import type { WorkspaceCreateRequest } from "../store/store.js";
import type { ActionReceipt } from "../domain/action-proposal.js";
import { createId, nowIso } from "../domain/ids.js";
import type { IdSource } from "../domain/ids.js";
import { InvitationAlreadyIssued, InvitationLimitReached,
  ActorNotFound,
  ArtifactNotFound,
  Conflict,
  CrossWorkspaceReference,
  DecisionNotFound,
  FindingNotFound,
  GoalNotFound,
  ParticipantRequired,
  SessionNotFound,
  TaskNotFound,
  TeamNotFound,
  Unauthorized,
  ValidationError,
  WorkspaceNotFound,
} from "../domain/errors.js";
import {
  boundedDecisionRationale,
  decodeRecallCursor,
  prepareRecallQuery,
  projectHandoffPacket as fitHandoffPacket,
  recallLimit,
  type CampfireHandoffPacket,
  type WorkspaceRecall,
} from "../domain/recall.js";
import { projectRecallAsync } from "../service/recall-read.js";
import { normalizeArtifactUri } from "../domain/artifacts.js";
import { assertTaskTransition, assertWorkspaceTransition } from "../domain/lifecycle.js";
import type { GoalPatch, TaskPatch } from "../store/store.js";
import { isMessageRequestConflict } from "../store/conversation-records.js";
import type { AsyncCampfireStore } from "./d1-store.js";
import type { QualifyingMutation } from "../domain/event-qualify.js";
import type { DomainEventSubjectType } from "../domain/events.js";
import { bridgeFromEnv, definedData, planOutbox, resolveOnBehalfOf } from "../service/outbox.js";

export interface AsyncCampfireServiceOptions {
  store: AsyncCampfireStore;
  idSource?: IdSource;
  clock?: () => string;
  /** Operator webhook env. Defaults to process.env. A bad bridge does not fail the mutation. */
  webhookEnv?: Record<string, string | undefined>;
}

/**
 * Async mirror of `CampfireService`: identical operations, Promise returns.
 * The Worker fetch handler depends on this, never on D1 details.
 */
export interface AsyncCampfireService {
  issueEnrollmentInvitation(ctx: ActorContext, input: IssueEnrollmentInvitationInput): Promise<IssuedEnrollmentInvitation>;
  listEnrollmentInvitations(ctx: ActorContext, input: ListEnrollmentInvitationsInput): Promise<EnrollmentInvitationList>;
  getEnrollmentInvitation(ctx: ActorContext, input: RevokeEnrollmentInvitationInput): Promise<EnrollmentInvitationView>;
  revokeEnrollmentInvitation(ctx: ActorContext, input: RevokeEnrollmentInvitationInput): Promise<EnrollmentRevocationReceipt>;
  previewEnrollment(secret: string, input: unknown): Promise<EnrollmentInvitationPreview>;
  declineEnrollment(secret: string, input: unknown): Promise<EnrollmentDeclineReceipt>;
  redeemEnrollment(secret: string, input: RedeemEnrollmentInput): Promise<EnrollmentReceipt>;
  enrollOwnedAgent(ctx: ActorContext, input: EnrollOwnedAgentInput): Promise<OwnedAgentReceipt>;
  checkReadiness(ctx: ActorContext, input: CheckReadinessInput): Promise<ReadinessStatus>;
  createWorkspace(ctx: ActorContext, input: CreateWorkspaceInput): Promise<CreatedWorkspace>;
  updateWorkspace(ctx: ActorContext, input: UpdateWorkspaceInput): Promise<Workspace>;
  listWorkspaces(ctx: ActorContext): Promise<WorkspaceSummary[]>;
  getWorkspace(ctx: ActorContext, workspaceId: string): Promise<WorkspaceView>;
  getWorkspaceContext(ctx: ActorContext, workspaceId: string, options?: GetWorkspaceContextOptions): Promise<WorkspaceContext>;
  listWorkspaceParticipants(ctx: ActorContext, input: ListWorkspaceParticipantsInput): Promise<WorkspaceParticipantPage>;
  getRecordHistory(ctx: ActorContext, input: GetRecordHistoryInput): Promise<RecordHistoryPage>;
  getWorkspaceChanges(ctx: ActorContext, input: GetWorkspaceChangesInput): Promise<WorkspaceCatchUp>;
  recallWorkspace(ctx: ActorContext, input: RecallWorkspaceInput): Promise<WorkspaceRecall>;
  getMemoryHealth(ctx: ActorContext, input: GetMemoryHealthInput): Promise<MemoryHealthResult>;
  /** FAC-001: authorized, read-only, deterministic attention cues (D1 twin; same pure core as SQLite). */
  getWorkspaceAttention(ctx: ActorContext, input: GetWorkspaceAttentionInput): Promise<AttentionResult>;
  listNeedsYou(ctx: ActorContext, input?: ListNeedsYouInput): Promise<NeedsYouInboxResult>;
  listWorkspacePresence(ctx: ActorContext, input: ListWorkspacePresenceInput): Promise<WorkspacePresenceResult>;
  projectHandoffPacket(ctx: ActorContext, input: ProjectHandoffPacketInput): Promise<CampfireHandoffPacket>;
  listDecisionsPage(ctx: ActorContext, input: ListWorkspaceObjectsInput): Promise<WorkspaceObjectPage<Decision>>;
  getDecisionInWorkspace(ctx: ActorContext, workspaceId: string, decisionId: string): Promise<Decision>;
  listFindingsPage(ctx: ActorContext, input: ListWorkspaceObjectsInput): Promise<WorkspaceObjectPage<Finding>>;
  getFindingInWorkspace(ctx: ActorContext, workspaceId: string, findingId: string): Promise<Finding>;
  listTasksPage(ctx: ActorContext, input: ListWorkspaceObjectsInput): Promise<WorkspaceObjectPage<Task>>;
  getTaskInWorkspace(ctx: ActorContext, workspaceId: string, taskId: string): Promise<Task>;
  listArtifactsPage(ctx: ActorContext, input: ListWorkspaceObjectsInput): Promise<WorkspaceObjectPage<Artifact>>;
  getArtifactInWorkspace(ctx: ActorContext, workspaceId: string, artifactId: string): Promise<Artifact>;
  getActivity(ctx: ActorContext, input: GetActivityInput): Promise<ActivityPage>;
  createHuman(ctx: ActorContext | undefined, input: CreateHumanInput): Promise<{ human: Human; token: string }>;
  createAgent(ctx: ActorContext, input: CreateAgentInput): Promise<{ agent: Agent; token: string }>;
  issueToken(ctx: ActorContext, actor: ActorRef): Promise<{ token: string; actor: ActorRef }>;
  revokeToken(ctx: ActorContext, rawToken: string): Promise<{ revokedTokenId: string; actor: ActorRef }>;
  resolveToken(rawToken: string): Promise<ActorRef>;
  joinWorkspace(ctx: ActorContext, input: JoinWorkspaceInput): Promise<WorkspaceParticipant>;
  inviteToWorkspace(ctx: ActorContext, input: InviteToWorkspaceInput): Promise<WorkspaceInvite>;
  registerAgentSession(ctx: ActorContext, input: RegisterAgentSessionInput): Promise<AgentSession>;
  reportAgentSessionRuntime(ctx: ActorContext, input: ReportAgentSessionRuntimeInput): Promise<AgentSessionRuntimeReport>;
  listAgentSessions(ctx: ActorContext, input: ListAgentSessionsInput): Promise<AgentSessionListPage>;
  endAgentSession(ctx: ActorContext, sessionId: string): Promise<void>;
  shareAgentSession(ctx: ActorContext, input: ShareAgentSessionInput): Promise<AgentSessionShareResult>;
  unshareAgentSession(ctx: ActorContext, input: ShareAgentSessionInput): Promise<AgentSessionUnshareResult>;
  getAgentSessionWatch(ctx: ActorContext, input: GetAgentSessionWatchInput): Promise<AgentSessionWatch>;
  instructAgentSession(ctx: ActorContext, input: InstructAgentSessionInput): Promise<InstructAgentSessionResult>;
  decideAgentSessionInstruction(ctx: ActorContext, input: DecideAgentSessionInstructionInput): Promise<DecideAgentSessionInstructionResult>;
  grantAgentSessionControl(ctx: ActorContext, input: GrantAgentSessionControlInput): Promise<AgentSessionControlResult>;
  revokeAgentSessionControl(ctx: ActorContext, input: RevokeAgentSessionControlInput): Promise<AgentSessionControlResult>;
  listAgentSessionInstructions(ctx: ActorContext, input: ListAgentSessionInstructionsInput): Promise<AgentSessionInstructionPage>;
  takeAgentSessionInstructions(ctx: ActorContext, workspaceId: string): Promise<AgentSessionInstructionMessage[]>;
  createGoal(ctx: ActorContext, input: CreateGoalInput): Promise<Goal>;
  updateGoal(ctx: ActorContext, input: UpdateGoalInput): Promise<Goal>;
  addFinding(ctx: ActorContext, input: AddFindingInput): Promise<Finding>;
  correctFinding(ctx: ActorContext, input: CorrectFindingInput): Promise<Finding>;
  withdrawFinding(ctx: ActorContext, input: WithdrawFindingInput): Promise<Finding>;
  citeFindingEvidence(ctx: ActorContext, input: CiteFindingEvidenceInput): Promise<FindingEvidence>;
  removeFindingEvidence(ctx: ActorContext, input: RemoveFindingEvidenceInput): Promise<FindingEvidence>;
  addDecision(ctx: ActorContext, input: AddDecisionInput): Promise<Decision>;
  acceptDecision(ctx: ActorContext, decisionId: string, options?: AcceptDecisionOptions): Promise<Decision>;
  retireDecision(ctx: ActorContext, input: RetireDecisionInput): Promise<Decision>;
  citeDecisionBasis(ctx: ActorContext, input: CiteDecisionBasisInput): Promise<DecisionCitation>;
  removeDecisionBasis(ctx: ActorContext, input: RemoveDecisionBasisInput): Promise<DecisionCitation>;
  createTask(ctx: ActorContext, input: CreateTaskInput): Promise<Task>;
  updateTask(ctx: ActorContext, input: UpdateTaskInput): Promise<Task>;
  addArtifact(ctx: ActorContext, input: AddArtifactInput): Promise<Artifact>;

  /**
   * Async twin of `CampfireService.sendMessage`. Conversation is not a work
   * mutation: no contribution, no outbox event, no webhook. Idempotent per
   * (workspace, author, requestId) — same requestId and text replays, different
   * text is a Conflict.
   */
  sendMessage(ctx: ActorContext, input: SendWorkspaceMessageInput): Promise<WorkspaceMessageView>;
  /** Async twin of `listMessagesPage`: newest page ascending with an older-exists flag. */
  listMessagesPage(ctx: ActorContext, input: ListWorkspaceMessagesInput): Promise<WorkspaceMessagePage>;

  propose_action(ctx: ActorContext, input: ProposeActionInput): Promise<ActionProposalView>;
  review_action(ctx: ActorContext, input: ReviewActionInput): Promise<ActionProposalView>;
  cancel_action(ctx: ActorContext, input: CancelActionInput): Promise<ActionProposalView>;
  reserve_action_execution(ctx: ActorContext, input: ReserveActionInput): Promise<ActionProposalView>;
  record_action_outcome(ctx: ActorContext, input: RecordActionOutcomeInput): Promise<ActionReceipt>;
  get_action_proposal(ctx: ActorContext, input: GetActionProposalInput): Promise<ActionProposalView>;
  list_action_proposals(ctx: ActorContext, input: ListActionProposalsInput): Promise<ActionProposalPage>;
  list_action_receipts(ctx: ActorContext, input: ListActionReceiptsInput): Promise<ActionReceiptPage>;
  close(): void;
}

function assertNonEmpty(value: string, field: string): void {
  if (value.trim().length === 0) {
    throw new ValidationError(`${field} must not be empty`, { field });
  }
}

// --- workspace conversation ---
// Conversation, not a work mutation: a message is never a Contribution, domain
// event or webhook, so the activity audit feed stays about durable work state.
const MESSAGE_TEXT_MAX_CHARS = 4_000;
/** Same rule as the publication parser: newline and tab allowed, no other control characters. */
const MESSAGE_TEXT_CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const MESSAGE_REQUEST_ID_MAX_CHARS = 200;
const MESSAGE_REFERENCE_MAX = 4;
const MESSAGE_REFERENCE_TITLE_MAX_CHARS = 300;
const DEFAULT_MESSAGE_PAGE_SIZE = 50;

function assertMessageText(text: string): void {
  if (typeof text !== "string" || text.trim().length === 0) {
    throw new ValidationError("Message text must not be empty", { field: "text" });
  }
  if (text.length > MESSAGE_TEXT_MAX_CHARS) {
    throw new ValidationError(`Message text must be at most ${MESSAGE_TEXT_MAX_CHARS} characters`, {
      field: "text",
      length: text.length,
    });
  }
  if (MESSAGE_TEXT_CONTROL_RE.test(text)) {
    throw new ValidationError("Message text must not contain control characters beyond newline and tab", {
      field: "text",
    });
  }
}

function assertMessageRequestId(requestId: string): void {
  if (typeof requestId !== "string" || requestId.trim().length === 0) {
    throw new ValidationError("Message requestId must not be empty", { field: "requestId" });
  }
  if (requestId.length > MESSAGE_REQUEST_ID_MAX_CHARS) {
    throw new ValidationError(
      `Message requestId must be at most ${MESSAGE_REQUEST_ID_MAX_CHARS} characters`,
      { field: "requestId", length: requestId.length },
    );
  }
  if (/[\u0000-\u001f\u007f]/.test(requestId)) {
    throw new ValidationError("Message requestId must not contain control characters", { field: "requestId" });
  }
}

/** Shape, count, closed-kind, and duplicate validation. Existence is the service's store lookup. */
function validateMessageReferences(
  references: SendWorkspaceMessageInput["references"],
): Array<{ kind: MessageReferenceKind; id: string; title?: string }> {
  if (references === undefined) return [];
  if (!Array.isArray(references)) {
    throw new ValidationError("references must be an array", { field: "references" });
  }
  if (references.length > MESSAGE_REFERENCE_MAX) {
    throw new ValidationError(`A message carries at most ${MESSAGE_REFERENCE_MAX} references`, {
      field: "references",
      count: references.length,
    });
  }
  const seen = new Set<string>();
  return references.map((entry, index) => {
    if (typeof entry !== "object" || entry === null) {
      throw new ValidationError("references item must be an object", { field: "references", index });
    }
    const kind = (entry as { kind?: unknown }).kind;
    if (typeof kind !== "string" || !(MESSAGE_REFERENCE_KINDS as readonly string[]).includes(kind)) {
      throw new ValidationError("Invalid message reference kind", { field: "references.kind", index, kind });
    }
    const id = (entry as { id?: unknown }).id;
    if (typeof id !== "string" || id.trim().length === 0) {
      throw new ValidationError("references.id is required", { field: "references.id", index });
    }
    const key = `${kind}:${id}`;
    if (seen.has(key)) {
      throw new ValidationError("A message references the same record once", { field: "references", index });
    }
    seen.add(key);
    const title = (entry as { title?: unknown }).title;
    if (
      title !== undefined &&
      (typeof title !== "string" ||
        title.length > MESSAGE_REFERENCE_TITLE_MAX_CHARS ||
        MESSAGE_TEXT_CONTROL_RE.test(title))
    ) {
      throw new ValidationError("Invalid message reference title", { field: "references.title", index });
    }
    return {
      kind: kind as MessageReferenceKind,
      id,
      ...(typeof title === "string" && title.length > 0 ? { title } : {}),
    };
  });
}

function buildWorkspace(ctx: ActorContext, input: CreateWorkspaceInput, now: string, ids: IdSource): Workspace {
  return {
    id: ids("workspace"),
    teamId: input.teamId,
    name: input.name,
    description: input.description,
    status: "active",
    createdBy: ctx.actor,
    createdAt: now,
    updatedAt: now,
  };
}

async function commitWorkspace(
  store: AsyncCampfireStore,
  ctx: ActorContext,
  workspace: Workspace,
  now: string,
  humanId: string | undefined,
  write: (
    ctx: ActorContext,
    workspaceId: string,
    action: ContributionAction,
    objectType: ContributionObjectType,
    objectId: string,
    payload: Record<string, unknown> | undefined,
    createdAt: string,
  ) => Promise<unknown>,
  request?: WorkspaceCreateRequest,
): Promise<void> {
  await store.transaction(async () => {
    await store.createWorkspace(workspace);
    await store.addParticipant({ workspaceId: workspace.id, actor: ctx.actor, role: "owner", joinedAt: now });
    await write(ctx, workspace.id, "create", "workspace", workspace.id, { name: workspace.name }, now);
    await write(ctx, workspace.id, "join", "participant", ctx.actor.actorId, { role: "owner" }, now);
    // The Viewer is opened as the owning human. An agent-created workspace
    // is visible to that human without a second invite. This does not give
    // the agent the human's other workspaces.
    if (humanId !== undefined) {
      await store.addParticipant({
        workspaceId: workspace.id,
        actor: { actorId: humanId, actorType: "human" },
        role: "owner",
        joinedAt: now,
      });
      await write(ctx, workspace.id, "join", "participant", humanId, { role: "owner" }, now);
    }
    if (request !== undefined) await store.insertWorkspaceCreateRequest(request);
  });
}

async function requireReplayWorkspace(
  store: AsyncCampfireStore,
  workspaceId: string,
  actor: ActorRef,
  humanId: string | undefined,
): Promise<Workspace> {
  const workspace = await store.getWorkspace(workspaceId);
  if (workspace === undefined) throw new WorkspaceNotFound(workspaceId);
  if (await store.getParticipant(workspaceId, actor) === undefined) {
    throw new ParticipantRequired(`Actor ${actor.actorId} is not a participant of workspace ${workspaceId}`);
  }
  if (workspace.status !== "active") {
    throw new ValidationError("Workspace is not active", { workspaceId, status: workspace.status });
  }
  if (humanId !== undefined && await store.getParticipant(workspaceId, { actorId: humanId, actorType: "human" }) === undefined) {
    throw new ParticipantRequired(`Owning human ${humanId} is not a participant of workspace ${workspaceId}`);
  }
  return workspace;
}

async function rememberWorkspaceCreateRequest(
  store: AsyncCampfireStore,
  actor: ActorRef,
  requestId: string,
  digest: string,
  workspaceId: string,
  now: string,
  workspaceDigest: string,
): Promise<void> {
  if (digest !== workspaceDigest) throw workspaceCreateDisagreement();
  const existing = await store.getWorkspaceCreateRequest(actor, requestId);
  if (existing !== undefined) {
    if (existing.workspaceId !== workspaceId || existing.bodyDigest !== digest) throw workspaceCreateDisagreement();
    return;
  }
  try {
    await store.insertWorkspaceCreateRequest({ actor, requestId, bodyDigest: digest, workspaceId, createdAt: now });
  } catch (error) {
    if (!isWorkspaceCreateRequestConflict(error)) throw error;
    const winner = await store.getWorkspaceCreateRequest(actor, requestId);
    if (winner === undefined || winner.workspaceId !== workspaceId || winner.bodyDigest !== digest) {
      throw workspaceCreateDisagreement();
    }
  }
}

export function createAsyncCampfireService(options: AsyncCampfireServiceOptions): AsyncCampfireService {
  const store = options.store;
  const idSource: IdSource = options.idSource ?? ((kind) => createId(kind));
  const clock: () => string = options.clock ?? nowIso;
  const authorizer: AsyncAuthorizer = createAsyncAuthorizer(store);
  const webhookEnv = options.webhookEnv ?? process.env;

  async function assertEnrollmentOwner(ctx: ActorContext, workspaceId: string): Promise<Workspace> {
    (await authorizer.assertAllowed(ctx, "workspace:read", workspaceId));
    const workspace = (await store.getWorkspace(workspaceId));
    if (ctx.actor.actorType !== "human" || (await store.getParticipant(workspaceId, ctx.actor))?.role !== "owner" || workspace === undefined) {
      throw new Unauthorized("Only a human workspace owner may administer enrollment invitations", { recoveryCode: "owner_required" });
    }
    return workspace;
  }

  async function assertInvitationUsable(invitation: EnrollmentInvitation | undefined, invitationId: string, now: string): Promise<EnrollmentInvitation> {
    if (invitation === undefined || invitation.id !== invitationId || invitation.revokedAt !== undefined || invitation.expiresAt <= now) {
      throw new Unauthorized("Invalid enrollment invitation", { recoveryCode: "invalid_enrollment_invitation" });
    }
    const workspace = (await store.getWorkspace(invitation.workspaceId));
    const issuer = (await store.getHuman(invitation.issuedByHumanId));
    const participant = (await store.getParticipant(invitation.workspaceId, { actorId: invitation.issuedByHumanId, actorType: "human" }));
    if (workspace?.status !== "active" || workspace.teamId !== invitation.teamId || issuer?.teamId !== invitation.teamId || participant?.role !== "owner") {
      throw new Unauthorized("Invalid enrollment invitation", { recoveryCode: "invalid_enrollment_invitation" });
    }
    return invitation;
  }

  async function enrollmentOwnerStillValid(invitation: EnrollmentInvitation): Promise<boolean> {
    const workspace = await store.getWorkspace(invitation.workspaceId);
    const issuer = await store.getHuman(invitation.issuedByHumanId);
    const participant = await store.getParticipant(invitation.workspaceId, { actorId: invitation.issuedByHumanId, actorType: "human" });
    return workspace?.status === "active" && workspace.teamId === invitation.teamId && issuer?.teamId === invitation.teamId && participant?.role === "owner";
  }

  async function loadInvitationCapability(secret: string, rawInput: unknown): Promise<{ invitation: EnrollmentInvitation; secretHash: string }> {
    const input = normalizeEnrollmentCapabilityLookup(rawInput);
    if (typeof secret !== "string" || !/^cfe_[a-f0-9]{32}$/.test(secret)) {
      throw new Unauthorized("Invalid enrollment invitation", { recoveryCode: "invalid_enrollment_invitation" });
    }
    const secretHash = await hashTokenAsync(secret);
    const invitation = await store.getEnrollmentInvitationByHash(secretHash);
    const workspace = invitation === undefined ? undefined : await store.getWorkspace(invitation.workspaceId);
    const issuer = invitation === undefined ? undefined : await store.getHuman(invitation.issuedByHumanId);
    if (invitation === undefined || invitation.id !== input.invitationId || workspace === undefined || issuer === undefined || workspace.name.trim().length === 0 || issuer.displayName.trim().length === 0) {
      throw new Unauthorized("Invalid enrollment invitation", { recoveryCode: "invalid_enrollment_invitation" });
    }
    return { invitation, secretHash };
  }

  async function describeInvitation(invitation: EnrollmentInvitation): Promise<EnrollmentInvitationPreview> {
    const workspace = await store.getWorkspace(invitation.workspaceId);
    const issuer = await store.getHuman(invitation.issuedByHumanId);
    if (workspace === undefined || issuer === undefined) {
      throw new Unauthorized("Invalid enrollment invitation", { recoveryCode: "invalid_enrollment_invitation" });
    }
    return buildEnrollmentPreview({
      invitation,
      workspaceName: workspace.name,
      inviterName: issuer.displayName,
      now: clock(),
      ownerStillValid: await enrollmentOwnerStillValid(invitation),
    });
  }

  async function replayEnrollment(invitation: EnrollmentInvitation, input: ReturnType<typeof normalizeRedeemEnrollmentInput>, digest: string): Promise<EnrollmentReceipt> {
    if (invitation.requestId !== input.requestId || invitation.requestDigest !== digest || invitation.receipt === undefined) {
      throw new Conflict("Invitation was claimed by a different enrollment request", { recoveryCode: "invitation_already_claimed" });
    }
    const receipt = invitation.receipt;
    const prepared = [
      { hash: input.humanTokenHash, id: receipt.human.id, type: "human" },
      ...input.agents.map((agent) => ({ hash: agent.tokenHash, id: receipt.agents.find((entry) => entry.harness === agent.harness)?.id, type: "agent" })),
    ];
    for (const expected of prepared) {
      const token = (await store.getActorTokenByHash(expected.hash));
      if (token === undefined || token.revokedAt !== undefined || token.actor.actorId !== expected.id || token.actor.actorType !== expected.type) {
        throw new Unauthorized("Enrollment credentials no longer authorize recovery", { recoveryCode: "enrollment_credentials_revoked" });
      }
    }
    return receipt;
  }

  async function replayOwnedAgent(record: OwnedAgentEnrollmentRecord, input: ReturnType<typeof normalizeEnrollOwnedAgentInput>, digest: string): Promise<OwnedAgentReceipt> {
    if (record.requestId !== input.requestId || record.requestDigest !== digest || record.tokenHash !== input.tokenHash) {
      throw new Conflict("This harness already has an enrolled agent; reconnect that identity", { recoveryCode: "agent_already_enrolled" });
    }
    const token = (await store.getActorTokenByHash(input.tokenHash));
    if (token === undefined || token.revokedAt !== undefined || token.actor.actorType !== "agent" || token.actor.actorId !== record.receipt.agent.id) {
      throw new Unauthorized("Agent credentials no longer authorize recovery", { recoveryCode: "enrollment_credentials_revoked" });
    }
    return record.receipt;
  }


  async function record(
    ctx: ActorContext,
    workspaceId: string,
    action: ContributionAction,
    objectType: ContributionObjectType,
    objectId: string,
    payload: Record<string, unknown> | undefined,
    createdAt: string,
  ): Promise<string> {
    const id = idSource("contribution");
    await store.createContribution({
      id,
      workspaceId,
      actor: ctx.actor,
      agentSessionId: ctx.agentSessionId,
      action,
      objectType,
      objectId,
      payload,
      createdAt,
    });
    return id;
  }

  async function behalfOf(ctx: ActorContext, workspaceId: string) {
    if (ctx.actor.actorType !== "agent" || ctx.agentSessionId === undefined) return undefined;
    return resolveOnBehalfOf(ctx.actor, workspaceId, await store.getAgentSession(ctx.agentSessionId));
  }

  async function writeOutbox(
    ctx: ActorContext,
    input: {
      mutation: QualifyingMutation;
      occurredAt: string;
      workspaceId: string;
      subjectType: DomainEventSubjectType;
      subjectId: string;
      summary: string;
      data: Record<string, unknown>;
      contributionId: string;
      onBehalfOf?: { actorId: string; actorType: "human" };
    },
  ): Promise<void> {
    const planned = planOutbox({
      mutation: input.mutation,
      eventId: idSource("domainEvent"),
      deliveryId: idSource("webhookDelivery"),
      occurredAt: input.occurredAt,
      workspaceId: input.workspaceId,
      actor: ctx.actor,
      subjectType: input.subjectType,
      subjectId: input.subjectId,
      summary: input.summary,
      data: definedData(input.data),
      contributionId: input.contributionId,
      ...(ctx.agentSessionId !== undefined ? { agentSessionId: ctx.agentSessionId } : {}),
      ...(input.onBehalfOf !== undefined ? { onBehalfOf: input.onBehalfOf } : {}),
      bridge: bridgeFromEnv(webhookEnv),
    });
    if (planned === undefined) return;
    await store.createDomainEvent(planned.event);
    if (planned.delivery !== undefined) await store.createWebhookDelivery(planned.delivery);
  }

  async function resolveParticipant(participant: WorkspaceParticipant): Promise<ParticipantView> {
    const { actor, role, joinedAt } = participant;
    if (actor.actorType === "human") {
      const human = await store.getHuman(actor.actorId);
      return { actor, name: human?.displayName ?? actor.actorId, role, joinedAt };
    }
    const agent = await store.getAgent(actor.actorId);
    return {
      actor,
      name: agent?.name ?? actor.actorId,
      role,
      harness: agent?.harness,
      humanOwnerId: agent?.humanId,
      joinedAt,
    };
  }

  async function actorName(actor: ActorRef): Promise<string> {
    if (actor.actorType === "human") {
      return (await store.getHuman(actor.actorId))?.displayName ?? actor.actorId;
    }
    return (await store.getAgent(actor.actorId))?.name ?? actor.actorId;
  }

  // --- workspace conversation ---
  // Conversation is not a work mutation: a message never becomes a
  // Contribution, domain event, or webhook, so the activity audit feed stays
  // about durable work state. Messages are append-only in v1 and live with the
  // workspace (workspace deletion cascades; member removal is not implemented
  // and does not delete messages).
  async function messageAuthor(actor: ActorRef): Promise<WorkspaceMessageAuthor> {
    if (actor.actorType === "human") {
      const human = await store.getHuman(actor.actorId);
      return {
        actorId: actor.actorId,
        actorType: actor.actorType,
        ...(human === undefined ? {} : { name: human.displayName }),
      };
    }
    const agent = await store.getAgent(actor.actorId);
    return {
      actorId: actor.actorId,
      actorType: actor.actorType,
      ...(agent === undefined ? {} : { name: agent.name }),
    };
  }

  function messageReferenceView(reference: MessageReference): WorkspaceMessageReferenceView {
    return {
      kind: reference.kind,
      id: reference.refId,
      ...(reference.title === undefined ? {} : { title: reference.title }),
    };
  }

  async function workspaceMessageView(message: WorkspaceMessage): Promise<WorkspaceMessageView> {
    const references = (await store.listWorkspaceMessageReferences(message.id)).map(messageReferenceView);
    return {
      id: message.id,
      workspaceId: message.workspaceId,
      createdAt: message.createdAt,
      author: await messageAuthor(message.createdBy),
      text: message.text,
      createdBy: message.createdBy,
      ...(message.agentSessionId !== undefined ? { agentSessionId: message.agentSessionId } : {}),
      ...(references.length > 0 ? { references } : {}),
    };
  }

  /** Sender title wins; otherwise the referenced record's own title is used. */
  function referenceTitle(senderTitle: string | undefined, canonical: string | undefined): string | undefined {
    return senderTitle ?? canonical;
  }

  function withTitle(
    reference: { kind: MessageReferenceKind; id: string },
    title: string | undefined,
  ): { kind: MessageReferenceKind; refId: string; title?: string } {
    return { kind: reference.kind, refId: reference.id, ...(title !== undefined ? { title } : {}) };
  }

  /** Each reference must exist in the same workspace; a missing canonical title is filled in. */
  async function requireMessageReferenceRecord(
    workspaceId: string,
    reference: { kind: MessageReferenceKind; id: string; title?: string },
  ): Promise<{ kind: MessageReferenceKind; refId: string; title?: string }> {
    switch (reference.kind) {
      case "task": {
        const task = await store.getTask(reference.id);
        if (task === undefined) throw new TaskNotFound(reference.id);
        if (task.workspaceId !== workspaceId) {
          throw new CrossWorkspaceReference(
            `Task ${reference.id} belongs to workspace ${task.workspaceId}, not ${workspaceId}`,
          );
        }
        return withTitle(reference, referenceTitle(reference.title, task.title));
      }
      case "decision": {
        const decision = await store.getDecision(reference.id);
        if (decision === undefined) throw new DecisionNotFound(reference.id);
        if (decision.workspaceId !== workspaceId) {
          throw new CrossWorkspaceReference(
            `Decision ${reference.id} belongs to workspace ${decision.workspaceId}, not ${workspaceId}`,
          );
        }
        return withTitle(reference, referenceTitle(reference.title, decision.summary));
      }
      case "finding": {
        const finding = await store.getFinding(reference.id);
        if (finding === undefined) throw new FindingNotFound(reference.id);
        if (finding.workspaceId !== workspaceId) {
          throw new CrossWorkspaceReference(
            `Finding ${reference.id} belongs to workspace ${finding.workspaceId}, not ${workspaceId}`,
          );
        }
        return withTitle(reference, referenceTitle(reference.title, finding.summary));
      }
      case "artifact": {
        const artifact = await store.getArtifact(reference.id);
        if (artifact === undefined) throw new ArtifactNotFound(reference.id);
        if (artifact.workspaceId !== workspaceId) {
          throw new CrossWorkspaceReference(
            `Artifact ${reference.id} belongs to workspace ${artifact.workspaceId}, not ${workspaceId}`,
          );
        }
        return withTitle(reference, referenceTitle(reference.title, artifact.title));
      }
      case "agent_session": {
        const session = await store.getAgentSession(reference.id);
        if (session === undefined) throw new SessionNotFound(reference.id);
        if (session.workspaceId !== workspaceId) {
          throw new CrossWorkspaceReference(
            `Agent session ${reference.id} belongs to workspace ${session.workspaceId}, not ${workspaceId}`,
          );
        }
        return withTitle(reference, referenceTitle(reference.title, undefined));
      }
    }
  }

  function unknownMessageBefore(beforeId: string): ValidationError {
    return new ValidationError(`Unknown message id for before: ${beforeId}`, {
      field: "before",
      before: beforeId,
    });
  }

  function describeContribution(contribution: Contribution, name: string): string {
    const payload = contribution.payload ?? {};
    const detail =
      typeof payload.summary === "string"
        ? payload.summary
        : typeof payload.title === "string"
          ? payload.title
          : typeof payload.status === "string"
            ? payload.status
            : undefined;

    if (typeof payload.changeType === "string" && typeof payload.reason === "string") {
      return `${name} ${payload.changeType} ${contribution.objectType} ${contribution.objectId}: ${payload.reason}`;
    }
    if (contribution.action === "join") {
      return `${name} joined ${contribution.objectType} ${contribution.objectId}`;
    }
    if (contribution.action === "register_session") {
      return `${name} registered ${contribution.objectType} ${contribution.objectId}`;
    }
    const verb = contribution.action === "update" ? "updated" : "contributed";
    const base = `${name} ${verb} ${contribution.objectType} ${contribution.objectId}`;
    return detail === undefined ? base : `${base}: ${detail}`;
  }

  function provenance(ctx: ActorContext, now: string): {
    createdBy: ActorRef;
    agentSessionId?: string;
    createdAt: string;
  } {
    return { createdBy: ctx.actor, agentSessionId: ctx.agentSessionId, createdAt: now };
  }

  async function mintToken(actor: ActorRef, createdAt: string): Promise<string> {
    const raw = generateRawToken();
    await store.createActorToken({
      id: idSource("token"),
      actor,
      tokenHash: await hashTokenAsync(raw),
      createdAt,
    });
    return raw;
  }

  async function requireActor(actor: ActorRef): Promise<Human | Agent> {
    const identity =
      actor.actorType === "human"
        ? await store.getHuman(actor.actorId)
        : await store.getAgent(actor.actorId);
    if (identity === undefined) {
      throw new ActorNotFound(actor.actorId);
    }
    return identity;
  }

  // Agents must act through a registered session for writes so provenance
  // can record which session produced the state (AGENTS.md invariant 5).
  async function requireAgentSession(ctx: ActorContext): Promise<void> {
    if (ctx.actor.actorType === "agent" && ctx.agentSessionId === undefined) {
      throw new Unauthorized(`Agent ${ctx.actor.actorId} must act through a registered agent session`);
    }
  }

  // session:share is for the owning human only. A session outside the named workspace is "not found".
  async function ownedSessionForShare(ctx: ActorContext, workspaceId: string, sessionId: string): Promise<AgentSession> {
    await authorizer.assertAllowed(ctx, "session:share", workspaceId);
    const session = await store.getAgentSession(sessionId);
    if (session === undefined || session.workspaceId !== workspaceId) {
      throw new SessionNotFound(sessionId);
    }
    if (ctx.actor.actorType !== "human" || session.humanId !== ctx.actor.actorId) {
      throw new Unauthorized(`Actor ${ctx.actor.actorId} may not share session ${sessionId}`);
    }
    return session;
  }

  // --- SES-001 A3 attributed instructions and control hand-off -----------------
  // Same visibility rule as the watch: "no such session", "other workspace" and "not shared with
  // you" are one SessionNotFound shape; only the owner may see an unshared session.
  async function requireVisibleSession(ctx: ActorContext, workspaceId: string, sessionId: string): Promise<SessionAccess> {
    const session = await store.getAgentSession(sessionId);
    const share = session === undefined ? undefined : await store.getAgentSessionShare(session.id);
    const shareActive = isShareActive(share);
    const isOwner = session !== undefined && ctx.actor.actorType === "human" && session.humanId === ctx.actor.actorId;
    if (session === undefined || session.workspaceId !== workspaceId || (!shareActive && !isOwner)) {
      throw new SessionNotFound(sessionId);
    }
    return { session, share, shareActive, isOwner };
  }

  async function requireOwnerAccess(ctx: ActorContext, workspaceId: string, sessionId: string): Promise<SessionAccess> {
    const access = await requireVisibleSession(ctx, workspaceId, sessionId);
    if (!access.isOwner) {
      throw new Unauthorized(`Actor ${ctx.actor.actorId} may not control session ${sessionId}`);
    }
    return access;
  }

  async function loadInstructionContext(access: SessionAccess, now: string): Promise<InstructionContext> {
    const control = await store.getAgentSessionControl(access.session.id);
    let delegateEligible = false;
    if (control !== undefined && control.controllerHumanId !== undefined) {
      const participant = await store.getParticipant(access.session.workspaceId, { actorId: control.controllerHumanId, actorType: "human" });
      delegateEligible = participant !== undefined && (participant.role === "owner" || participant.role === "member");
    }
    const effective = deriveEffectiveControl({
      ownerId: access.session.humanId,
      control,
      share: access.share,
      endedAt: access.session.endedAt,
      delegateEligible,
    });
    return {
      control,
      effective,
      facts: {
        now,
        control: effective,
        shareActive: access.shareActive,
        ...(access.session.endedAt === undefined ? {} : { sessionEndedAt: access.session.endedAt }),
      },
    };
  }

  async function namesFor(ids: string[]): Promise<HumanNames> {
    const names = new Map<string, string>();
    for (const id of ids) {
      if (names.has(id)) continue;
      const human = await store.getHuman(id);
      names.set(id, human === undefined ? id : human.displayName);
    }
    return names;
  }

  // Lazy, bounded persistence of derived expiry and redaction. The derived view is
  // authoritative, so a failed write here never fails the read or write that triggered it.
  async function settleInstructions(access: SessionAccess, now: string): Promise<SettledInstructions> {
    const context = await loadInstructionContext(access, now);
    const rows = await store.listOpenAgentSessionInstructions(access.session.id, INSTRUCTION_SETTLE_BATCH);
    const plan = planInstructionSettlement(rows, context.facts);
    if (plan.settles.length === 0 && plan.redactIds.length === 0) return { context, open: rows };
    try {
      await store.settleAgentSessionInstructions(plan.settles);
      await store.redactAgentSessionInstructions(plan.redactIds, now);
    } catch {
      return { context, open: rows };
    }
    const refreshed = await store.listOpenAgentSessionInstructions(access.session.id, INSTRUCTION_SETTLE_BATCH);
    return { context, open: refreshed };
  }

  async function changeControl(
    ctx: ActorContext,
    workspaceId: string,
    sessionId: string,
    target: string | undefined,
    expectedVersion: number | undefined,
  ): Promise<AgentSessionControlResult> {
    for (let attempt = 0; attempt < INSTRUCTION_WRITE_ATTEMPTS; attempt += 1) {
      const now = clock();
      const access = await requireOwnerAccess(ctx, workspaceId, sessionId);
      const session = access.session;
      const settled = await settleInstructions(access, now);
      const context = settled.context;
      if (target !== undefined) {
        if (!access.shareActive) throw new Conflict("The session is not shared", { reason: "session_not_shared" });
        if (session.endedAt !== undefined) throw new Conflict("The session has ended", { reason: "session_ended" });
        const targetHuman = target === session.humanId ? undefined : await store.getHuman(target);
        const targetParticipant = targetHuman === undefined ? undefined : await store.getParticipant(workspaceId, { actorId: target, actorType: "human" });
        if (targetParticipant === undefined || (targetParticipant.role !== "owner" && targetParticipant.role !== "member")) {
          throw new Conflict("The controller must be another owner or member of this workspace", {
            reason: "controller_ineligible",
            field: "controllerHumanId",
          });
        }
      }
      const currentVersion = context.control === undefined ? 0 : context.control.version;
      if (expectedVersion !== undefined && expectedVersion !== currentVersion) throw controlVersionMismatch(currentVersion);
      const stored = context.control === undefined ? undefined : context.control.controllerHumanId;
      const unchanged =
        target === undefined
          ? stored === undefined
          : context.effective.state === "delegated" && context.effective.controllerId === target;
      if (unchanged) {
        const names = await namesFor([context.effective.controllerId]);
        return { sessionId: session.id, control: projectControlView(context.effective, names), changed: false, expiredInstructions: 0 };
      }
      const expiring = countLive(settled.open, context.facts);
      const version = currentVersion + 1;
      try {
        await store.transaction(async () => {
          await store.setAgentSessionControl({
            sessionId: session.id,
            workspaceId,
            controllerHumanId: target === undefined ? null : target,
            expectedVersion: currentVersion,
            version,
            updatedBy: ctx.actor.actorId,
            updatedAt: now,
          });
          await store.expireOpenAgentSessionInstructions(session.id, "control_changed", now);
          await record(ctx, workspaceId, "update", "agent_session", session.id, controlContribution(target, version), now);
        });
      } catch (error) {
        if (isLostInstructionRace(error)) continue;
        throw error;
      }
      const effective: EffectiveControl =
        target === undefined
          ? { state: "owner", controllerId: session.humanId, version }
          : { state: "delegated", controllerId: target, version, since: now };
      const names = await namesFor([effective.controllerId]);
      return { sessionId: session.id, control: projectControlView(effective, names), changed: true, expiredInstructions: expiring };
    }
    throw sessionBusy();
  }


  async function requireAssigneeInWorkspace(workspaceId: string, assignee: ActorRef): Promise<void> {
    await requireActor(assignee);
    if ((await store.getParticipant(workspaceId, assignee)) === undefined) {
      throw new ParticipantRequired(
        `Assignee ${assignee.actorId} is not a participant of workspace ${workspaceId}`,
      );
    }
  }

  function readinessFailure(workspaceId: string): Unauthorized {
    return new Unauthorized(
      `Agent has no active session for workspace ${workspaceId}; call register_agent_session first`,
      { workspaceId, nextAction: "register_agent_session" },
    );
  }

  // --- Sprint 008 orientation derivation (async mirror) ---------------------
  // Identical attention model to `campfire-service.ts`; only authorization is
  // awaited. The Viewer consumes this projection and never recomputes it.

  function compareByUpdatedThenId(
    a: { updatedAt: string; id: string },
    b: { updatedAt: string; id: string },
  ): number {
    if (a.updatedAt < b.updatedAt) return -1;
    if (a.updatedAt > b.updatedAt) return 1;
    if (a.id < b.id) return -1;
    if (a.id > b.id) return 1;
    return 0;
  }

  function isAssignedTo(actor: ActorRef, assignee: ActorRef | undefined): boolean {
    return (
      assignee !== undefined &&
      assignee.actorId === actor.actorId &&
      assignee.actorType === actor.actorType
    );
  }

  function attentionItemFromTask(task: Task, reason: AttentionReason): AttentionItem {
    const item: AttentionItem = {
      kind: "task",
      id: task.id,
      summary: task.title,
      status: task.status,
      reason,
    };
    if (task.assignee !== undefined) {
      item.assignee = task.assignee;
    }
    return item;
  }

  function attentionItemFromDecision(decision: Decision, reason: AttentionReason): AttentionItem {
    return {
      kind: "decision",
      id: decision.id,
      summary: decision.summary,
      status: decision.status,
      reason,
    };
  }

  /**
   * ATT-001: a team-level review cue for a returned accepted decision whose
   * read-time `needsReview` decoration is set (a cited finding is no longer
   * current). Campfire records no reviewer, so this stays team attention. The
   * cue carries the cited non-current finding ids; it does not revoke the
   * acceptance, choose an operative decision, or elevate a next action.
   */
  function attentionItemFromReviewDecision(decision: Decision): AttentionItem {
    const item: AttentionItem = {
      kind: "decision",
      id: decision.id,
      summary: decision.summary,
      status: decision.status,
      reason: "accepted_decision_needs_review",
    };
    const findingIds = (decision.needsReviewFindingIds ?? []).filter((id) => id.length > 0);
    if (findingIds.length > 0) {
      item.needsReviewFindingIds = [...findingIds];
    }
    return item;
  }

  function deriveSuggestedNextAction(
    needsYou: AttentionItem[],
    needsAttention: AttentionItem[],
    tasks: Task[],
    caller: ActorRef,
    decisions: readonly Decision[] = [],
    findings: readonly Finding[] = [],
  ): SuggestedNextAction {
    // Basis fields come only from the already-fetched pages: a cited finding
    // that is off-page contributes no evidence ids, and nothing is fetched.
    const decisionBasis = (decisionId: string): Pick<SuggestedNextAction, "basisDecisionId" | "basisRationale" | "evidenceArtifactIds"> => {
      const decision = decisions.find((candidate) => candidate.id === decisionId);
      if (decision === undefined) return {};
      const findingsById = new Map(findings.map((finding) => [finding.id, finding]));
      const evidenceArtifactIds: string[] = [];
      for (const citation of decision.citations ?? []) {
        const finding = findingsById.get(citation.findingId);
        if (finding === undefined) continue;
        for (const evidence of finding.evidence ?? []) {
          if (!evidenceArtifactIds.includes(evidence.artifactId)) {
            evidenceArtifactIds.push(evidence.artifactId);
          }
        }
      }
      const rationale = boundedDecisionRationale(decision.rationale).rationale;
      return {
        basisDecisionId: decision.id,
        ...(rationale === undefined ? {} : { basisRationale: rationale }),
        ...(evidenceArtifactIds.length === 0 ? {} : { evidenceArtifactIds }),
      };
    };
    const taskHint = (taskId: string): Pick<SuggestedNextAction, "contributionHint"> => ({
      contributionHint: `Use upsert_task for task ${taskId}`,
    });
    const decisionHint = (decisionId: string): Pick<SuggestedNextAction, "contributionHint"> => ({
      contributionHint: `Use accept_decision for decision ${decisionId}`,
    });

    const actionableDecision = needsYou.find(
      (item) => item.reason === "proposed_decision_actionable",
    );
    if (actionableDecision !== undefined) {
      return {
        kind: "decision",
        id: actionableDecision.id,
        summary: actionableDecision.summary,
        reason: "proposed_decision_actionable",
        orientationHint: true,
        ...decisionBasis(actionableDecision.id),
        ...decisionHint(actionableDecision.id),
      };
    }
    const assignedBlocked = needsYou.find((item) => item.reason === "assigned_blocked_task");
    if (assignedBlocked !== undefined) {
      return {
        kind: "task",
        id: assignedBlocked.id,
        summary: assignedBlocked.summary,
        reason: "assigned_blocked_task",
        orientationHint: true,
        ...taskHint(assignedBlocked.id),
      };
    }
    const assignedOpen = needsYou.find((item) => item.reason === "assigned_open_task");
    if (assignedOpen !== undefined) {
      return {
        kind: "task",
        id: assignedOpen.id,
        summary: assignedOpen.summary,
        reason: "assigned_open_task",
        orientationHint: true,
        ...taskHint(assignedOpen.id),
      };
    }
    const unassignedBlocked = needsAttention.find(
      (item) => item.reason === "unassigned_blocked_task",
    );
    if (unassignedBlocked !== undefined) {
      return {
        kind: "task",
        id: unassignedBlocked.id,
        summary: unassignedBlocked.summary,
        reason: "unassigned_blocked_task",
        orientationHint: true,
        ...taskHint(unassignedBlocked.id),
      };
    }
    const teamProposed = needsAttention.find((item) => item.reason === "team_proposed_decision");
    if (teamProposed !== undefined) {
      return {
        kind: "decision",
        id: teamProposed.id,
        summary: teamProposed.summary,
        reason: "team_proposed_decision",
        orientationHint: true,
        ...decisionBasis(teamProposed.id),
        ...decisionHint(teamProposed.id),
      };
    }
    // Team rungs mirror the team_open_task fallback below: read from the
    // already-authorized task page, never promoted into needsYou. A blocked
    // task assigned to the caller (demoted for a viewer) is not a team rung.
    const oldestTeamBlocked = [...tasks]
      .filter(
        (task) =>
          task.status === "blocked" &&
          task.assignee !== undefined &&
          !isAssignedTo(caller, task.assignee),
      )
      .sort(compareByUpdatedThenId)[0];
    if (oldestTeamBlocked !== undefined) {
      return {
        kind: "task",
        id: oldestTeamBlocked.id,
        summary: oldestTeamBlocked.title,
        reason: "team_blocked_task",
        orientationHint: true,
        ...taskHint(oldestTeamBlocked.id),
      };
    }
    const oldestInProgress = [...tasks]
      .filter((task) => task.status === "in_progress")
      .sort(compareByUpdatedThenId)[0];
    if (oldestInProgress !== undefined) {
      return {
        kind: "task",
        id: oldestInProgress.id,
        summary: oldestInProgress.title,
        reason: "team_in_progress_task",
        orientationHint: true,
        ...taskHint(oldestInProgress.id),
      };
    }
    const oldestOpen = [...tasks]
      .filter((task) => task.status === "open")
      .sort(compareByUpdatedThenId)[0];
    if (oldestOpen !== undefined) {
      return {
        kind: "task",
        id: oldestOpen.id,
        summary: oldestOpen.title,
        reason: "team_open_task",
        orientationHint: true,
        ...taskHint(oldestOpen.id),
      };
    }
    return { kind: "none", summary: "", reason: "none", orientationHint: true };
  }

  async function deriveOrientation(
    ctx: ActorContext,
    workspaceId: string,
    tasks: Task[],
    decisions: Decision[],
    findings: readonly Finding[] = [],
  ): Promise<{
    needsYou: AttentionItem[];
    needsAttention: AttentionItem[];
    currentWork: CurrentWork;
    suggestedNextAction: SuggestedNextAction;
  }> {
    // Authorization is evaluated through the existing policy only; no new rule.
    const canActDecision = await authorizer.canAct(ctx, "decision:update", workspaceId);
    const canActTask = await authorizer.canAct(ctx, "task:update", workspaceId);

    const proposed = decisions
      .filter((decision) => decision.status === "proposed")
      .sort(compareByUpdatedThenId);
    const accepted = decisions.filter((decision) => decision.status === "accepted");

    const sortedTasks = [...tasks].sort(compareByUpdatedThenId);
    const inProgressTasks = sortedTasks.filter((task) => task.status === "in_progress");
    const blockedTasks = sortedTasks.filter((task) => task.status === "blocked");

    const actionableDecisions = canActDecision ? proposed : [];
    const teamProposed = canActDecision ? [] : proposed;

    const assignedBlocked: Task[] = [];
    const assignedOpen: Task[] = [];
    const unassignedBlocked: Task[] = [];
    const otherBlocked: Task[] = [];
    const demotedBlocked: Task[] = [];
    const demotedOpen: Task[] = [];

    for (const task of sortedTasks) {
      const mine = isAssignedTo(ctx.actor, task.assignee);
      if (task.status === "blocked") {
        if (mine) {
          (canActTask ? assignedBlocked : demotedBlocked).push(task);
        } else if (task.assignee === undefined) {
          unassignedBlocked.push(task);
        } else {
          otherBlocked.push(task);
        }
      } else if (task.status === "open" && mine) {
        (canActTask ? assignedOpen : demotedOpen).push(task);
      }
    }

    const needsYou: AttentionItem[] = [
      ...actionableDecisions.map((decision) =>
        attentionItemFromDecision(decision, "proposed_decision_actionable"),
      ),
      ...assignedBlocked.map((task) => attentionItemFromTask(task, "assigned_blocked_task")),
      ...assignedOpen.map((task) => attentionItemFromTask(task, "assigned_open_task")),
    ];

    const needsAttention: AttentionItem[] = [
      ...unassignedBlocked.map((task) =>
        attentionItemFromTask(task, "unassigned_blocked_task"),
      ),
      ...teamProposed.map((decision) =>
        attentionItemFromDecision(decision, "team_proposed_decision"),
      ),
      ...otherBlocked.map((task) => attentionItemFromTask(task, "team_blocked_task")),
      ...demotedBlocked.map((task) => attentionItemFromTask(task, "team_blocked_task")),
      ...demotedOpen.map((task) => attentionItemFromTask(task, "assigned_open_task")),
      // ATT-001: review cues come from the same returned decision page. A
      // qualifying decision outside the page stays a coverage limitation; the
      // cue is never manufactured from a count.
      ...decisions
        .filter((decision) => decision.status === "accepted" && decision.needsReview === true)
        .map(attentionItemFromReviewDecision),
    ];

    return {
      needsYou,
      needsAttention,
      currentWork: { inProgressTasks, blockedTasks, acceptedDecisions: accepted },
      suggestedNextAction: deriveSuggestedNextAction(needsYou, needsAttention, tasks, ctx.actor, decisions, findings),
    };
  }

  function resolveContextBudget(override?: Partial<ContextBudget>): ContextBudget {
    const budget: ContextBudget = { ...DEFAULT_CONTEXT_BUDGET };
    if (override === undefined) return budget;
    for (const key of Object.keys(DEFAULT_CONTEXT_BUDGET) as (keyof ContextBudget)[]) {
      const value = override[key];
      if (value !== undefined) {
        budget[key] = clampPageLimit(value, DEFAULT_CONTEXT_BUDGET[key]);
      }
    }
    return budget;
  }

  function statusCount(rows: ReadonlyArray<{ status: string; count: number }>, status: string): number {
    return rows.find((row) => row.status === status)?.count ?? 0;
  }

  async function requireReadableWorkspace(ctx: ActorContext, workspaceId: string): Promise<Workspace> {
    await authorizer.assertAllowed(ctx, "workspace:read", workspaceId);
    const workspace = await store.getWorkspace(workspaceId);
    if (workspace === undefined) throw new WorkspaceNotFound(workspaceId);
    return workspace;
  }

  /** Same needsYou rules and ATT-001 coverage as getWorkspaceContext. */
  async function orientationNeedsYou(ctx: ActorContext, workspaceId: string): Promise<{
    needsYou: AttentionItem[];
    completeUnderRules: boolean;
  }> {
    const budget = resolveContextBudget();
    const decisionCounts = await store.countObjectsByStatus("decisions", workspaceId);
    const acceptedCount = statusCount(decisionCounts, "accepted");
    const proposedCount = statusCount(decisionCounts, "proposed");
    const decisionLimits = decisionFetchLimits(budget.decisions, {
      accepted: acceptedCount,
      proposed: proposedCount,
    });
    const acceptedPage =
      decisionLimits.accepted > 0
        ? await store.pageDecisions(workspaceId, { limit: decisionLimits.accepted, statuses: ["accepted"] })
        : { items: [], hasMore: false, total: 0 };
    const proposedPage =
      decisionLimits.proposed > 0
        ? await store.pageDecisions(workspaceId, { limit: decisionLimits.proposed, statuses: ["proposed"] })
        : { items: [], hasMore: false, total: 0 };
    const decisionItems = await decorateDecisions([...acceptedPage.items, ...proposedPage.items].sort(compareDecisionKeyset));
    const decisionTotal = acceptedCount + proposedCount;
    const taskPage = await store.pageTasks(workspaceId, { limit: budget.tasks });
    const taskTotal = await store.countTasks(workspaceId);
    const orientation = await deriveOrientation(ctx, workspaceId, taskPage.items, decisionItems);
    return {
      needsYou: orientation.needsYou,
      completeUnderRules: decisionItems.length >= decisionTotal && taskPage.items.length >= taskTotal,
    };
  }

  function assertRecipient(recipient: ProjectHandoffPacketInput["recipient"]): void {
    if (recipient === undefined || typeof recipient !== "object") {
      throw new ValidationError("recipient is required", { field: "recipient" });
    }
    if (recipient.actorType !== "human" && recipient.actorType !== "agent") {
      throw new ValidationError("recipient type must be human or agent", { field: "recipient" });
    }
    if (typeof recipient.actorId !== "string" || recipient.actorId.length === 0) {
      throw new ValidationError("recipient is required", { field: "recipient" });
    }
  }

  function recallInput(input: RecallWorkspaceInput) {
    const prepared = prepareRecallQuery(input.query);
    const limit = recallLimit(input.limit);
    const cursor = input.cursor === undefined ? undefined : decodeRecallCursor(input.cursor, input.workspaceId, prepared.normalized);
    return { prepared, limit, cursor };
  }

  function pageContributionQuery(
    limit: number,
    materiality: "high" | "normal",
    afterPosition: number,
    tip: number,
  ): { limit: number; materiality: "high" | "normal"; afterPosition?: number; throughPosition?: number } {
    return {
      limit,
      materiality,
      ...(afterPosition > 0 ? { afterPosition } : {}),
      ...(tip > 0 ? { throughPosition: tip } : {}),
    };
  }

  /**
   * FAC-001 catch-up row I/O only: the async mirror of readAttentionCatchUp in campfire-service.ts
   * (same pageContributions calls, limit E). Every decision is made by phase A's pure assembleAttentionCatchUp.
   */
  async function readAttentionCatchUp(
    workspaceId: string,
    since: SinceCursor,
    sinceToken: string,
    currentTip: number,
  ): Promise<AttentionCatchUp> {
    const plan = planAttentionCatchUp(since, currentTip);
    let high: Contribution[] = [];
    let highHasMore = false;
    let normal: Contribution[] = [];
    let normalHasMore = false;
    if (since.phase === "high") {
      const highPage = await store.pageContributions(workspaceId, pageContributionQuery(plan.limit, "high", since.position, plan.tip));
      high = highPage.items;
      highHasMore = highPage.hasMore;
      if (!highHasMore) {
        const room = plan.limit - high.length;
        if (room > 0) {
          const normalPage = await store.pageContributions(workspaceId, pageContributionQuery(room, "normal", since.originPosition, plan.tip));
          normal = normalPage.items;
          normalHasMore = normalPage.hasMore;
        } else {
          const probe = await store.pageContributions(workspaceId, pageContributionQuery(1, "normal", since.originPosition, plan.tip));
          normalHasMore = probe.items.length > 0 || probe.hasMore;
        }
      }
    } else {
      const normalPage = await store.pageContributions(workspaceId, pageContributionQuery(plan.limit, "normal", since.position, plan.tip));
      normal = normalPage.items;
      normalHasMore = normalPage.hasMore;
    }
    const highCount = await store.pageContributions(workspaceId, pageContributionQuery(1, "high", since.originPosition, plan.tip));
    const normalCount = await store.pageContributions(workspaceId, pageContributionQuery(1, "normal", since.originPosition, plan.tip));
    return assembleAttentionCatchUp({
      workspaceId,
      fromCursor: sinceToken,
      since,
      currentTip,
      high,
      highHasMore,
      normal,
      normalHasMore,
      highTotal: highCount.total,
      normalTotal: normalCount.total,
    });
  }

  function objectAfter(
    token: string | undefined,
    workspaceId: string,
    kind: "decision" | "task" | "finding" | "artifact",
  ): { rank: number; at: string; id: string } | undefined {
    if (token === undefined) return undefined;
    const cursor = decodeContextCursor(token);
    assertCursorWorkspace(cursor, workspaceId);
    if (cursor.kind !== kind) {
      throw new ValidationError(`Cursor is not a ${kind} cursor`, { field: "cursor", kind });
    }
    return { rank: cursor.rank, at: cursor.at, id: cursor.id };
  }

  function decisionStatuses(status: string | undefined): DecisionStatus[] | undefined {
    if (status === undefined) return undefined;
    if (status !== "proposed" && status !== "accepted" && status !== "superseded") {
      throw new ValidationError("Invalid decision status", { field: "status", status });
    }
    return [status];
  }

  function taskStatuses(status: string | undefined): TaskStatus[] | undefined {
    if (status === undefined) return undefined;
    if (status !== "open" && status !== "in_progress" && status !== "blocked" && status !== "completed") {
      throw new ValidationError("Invalid task status", { field: "status", status });
    }
    return [status];
  }

  function rejectObjectStatus(status: string | undefined): void {
    if (status !== undefined) {
      throw new ValidationError("status is not a filter for this object", { field: "status" });
    }
  }

  function pageNextCursor(
    kind: "decision" | "task" | "finding" | "artifact",
    workspaceId: string,
    page: { hasMore: boolean; next?: { rank: number; at: string; id: string } },
  ): string | undefined {
    if (!page.hasMore || page.next === undefined) return undefined;
    return objectCursor({ kind, workspaceId, rank: page.next.rank, at: page.next.at, id: page.next.id });
  }

  function finishObjectPage<T>(
    workspaceId: string,
    items: readonly T[],
    total: number,
    nextCursor?: string,
  ): WorkspaceObjectPage<T> {
    return { schemaVersion: CONTEXT_SCHEMA_VERSION, workspaceId, ...toContextSlice(items, total, nextCursor) };
  }

  function resolveActivityBefore(workspaceId: string, before: string | undefined): string | undefined {
    if (before === undefined) return undefined;
    if (!before.startsWith("cf1.")) return before;
    const cursor = decodeContextCursor(before);
    assertCursorWorkspace(cursor, workspaceId);
    if (cursor.kind !== "contribution") {
      throw new ValidationError("Cursor is not a contribution cursor", { field: "before" });
    }
    return cursor.id === "" ? undefined : cursor.id;
  }

  function unknownBefore(beforeId: string): ValidationError {
    return new ValidationError(`Unknown contribution id for before: ${beforeId}`, {
      field: "before",
      before: beforeId,
    });
  }

  async function decorateFindings(findings: readonly Finding[]): Promise<Finding[]> {
    if (findings.length === 0) return [];
    return attachEvidence(findings, await store.listFindingEvidence(findings.map((finding) => finding.id)));
  }

  async function decorateFinding(finding: Finding): Promise<Finding> {
    return (await decorateFindings([finding]))[0] ?? finding;
  }

  async function decorateDecisions(decisions: readonly Decision[]): Promise<Decision[]> {
    if (decisions.length === 0) return [];
    const ids = decisions.map((decision) => decision.id);
    return attachCitations(
      decisions,
      await store.listDecisionCitations(ids),
      new Set(await store.listStaleCitedFindingIds(ids)),
    );
  }

  async function decorateDecision(decision: Decision): Promise<Decision> {
    return (await decorateDecisions([decision]))[0] ?? decision;
  }

  const corrections = createAsyncCorrectionActions({
    store,
    authorizer,
    idSource,
    clock,
    requireAgentSession,
    record,
    behalfOf,
    writeOutbox,
    decorateFinding,
    decorateDecision,
  });

  const actionProposals = createAsyncActionProposalActions({
    store,
    authorizer,
    idSource,
    clock,
    requireAgentSession,
    record,
  });

  function readInWorkspace<T extends { workspaceId: string }>(
    row: T | undefined,
    workspaceId: string,
    id: string,
    missing: (objectId: string) => Error,
  ): T {
    if (row === undefined || row.workspaceId !== workspaceId) throw missing(id);
    return row;
  }

  async function requireHistoryObject(workspaceId: string, objectType: HistoryObjectType, objectId: string): Promise<void> {
    if (objectType === "task") {
      readInWorkspace(await store.getTask(objectId), workspaceId, objectId, (id) => new TaskNotFound(id));
      return;
    }
    if (objectType === "decision") {
      readInWorkspace(await store.getDecision(objectId), workspaceId, objectId, (id) => new DecisionNotFound(id));
      return;
    }
    if (objectType === "finding") {
      readInWorkspace(await store.getFinding(objectId), workspaceId, objectId, (id) => new FindingNotFound(id));
      return;
    }
    readInWorkspace(await store.getArtifact(objectId), workspaceId, objectId, (id) => new ArtifactNotFound(id));
  }

  return {
    async issueEnrollmentInvitation(ctx, rawInput) {
      const input = normalizeIssueEnrollmentInput(rawInput);
      const workspace = (await assertEnrollmentOwner(ctx, input.workspaceId));
      if (workspace.status !== "active") throw new Conflict("Enroll teammates only into active workspaces", { recoveryCode: "workspace_not_active" });
      const now = clock();
      const secret = generateRawToken().replace(/^cft_/, "cfe_");
      const invitation: EnrollmentInvitation = { id: `ein_${idSource("invite")}`, workspaceId: workspace.id, teamId: workspace.teamId, issuedByHumanId: ctx.actor.actorId, secretHash: (await hashTokenAsync(secret)), createdAt: now, expiresAt: new Date(Date.parse(now) + ENROLLMENT_INVITATION_TTL_MS).toISOString(), permittedHarnesses: [...ENROLLMENT_HARNESSES], ...(input.requestId === undefined ? {} : { issueRequestId: input.requestId }) };
      const contribution: Omit<Contribution, "appendPosition"> = { id: idSource("contribution"), workspaceId: workspace.id, actor: ctx.actor, action: "create", objectType: "enrollment_invitation", objectId: invitation.id, payload: { expiresAt: invitation.expiresAt, role: "member" }, createdAt: now };
      if (!(await store.createEnrollmentInvitation(invitation, contribution))) {
        // The guarded insert refused: a retried request id, the active-invitation cap, or changed owner authority.
        // A repeated request id is checked first: it must report the existing row (never its secret) even when the cap is full.
        if (input.requestId !== undefined) {
          const prior = await store.getEnrollmentInvitationByIssueRequest(workspace.id, ctx.actor.actorId, input.requestId);
          if (prior !== undefined) throw new InvitationAlreadyIssued({ invitationId: prior.id, createdAt: prior.createdAt, expiresAt: prior.expiresAt, status: invitationLifecycleStatus(prior, now) });
        }
        const active = await store.listActiveEnrollmentInvitations(workspace.id, now);
        if (active.length >= MAX_ACTIVE_ENROLLMENT_INVITATIONS) throw new InvitationLimitReached(MAX_ACTIVE_ENROLLMENT_INVITATIONS, active.map((item) => ({ invitationId: item.id, expiresAt: item.expiresAt, createdAt: item.createdAt })));
        throw new Unauthorized("Workspace owner authority changed before invitation issuance", { recoveryCode: "owner_required" });
      }
      return { version: 1, kind: "enrollment_invitation", invitationId: invitation.id, secret, workspace: { id: workspace.id, name: workspace.name, teamId: workspace.teamId }, expiresAt: invitation.expiresAt, permittedHarnesses: [...invitation.permittedHarnesses] };
    },

    async listEnrollmentInvitations(ctx, rawInput): Promise<EnrollmentInvitationList> {
      const input = normalizeListEnrollmentInvitationsInput(rawInput);
      await assertEnrollmentOwner(ctx, input.workspaceId);
      const rows = await store.listActiveEnrollmentInvitations(input.workspaceId, clock());
      const invitations = [];
      for (const row of rows) {
        const issuer = await store.getHuman(row.issuedByHumanId);
        invitations.push({ invitationId: row.id, createdAt: row.createdAt, expiresAt: row.expiresAt, issuer: { id: row.issuedByHumanId, name: issuer?.displayName ?? "" } });
      }
      return { version: 1, kind: "enrollment_invitation_list", workspaceId: input.workspaceId, limit: MAX_ACTIVE_ENROLLMENT_INVITATIONS, invitations };
    },

    async getEnrollmentInvitation(ctx, rawInput) {
      const input = normalizeInvitationLookup(rawInput);
      (await assertEnrollmentOwner(ctx, input.workspaceId));
      const invitation = (await store.getEnrollmentInvitation(input.invitationId));
      if (invitation === undefined || invitation.workspaceId !== input.workspaceId) throw new Unauthorized("Invitation is unavailable in this workspace", { recoveryCode: "invalid_enrollment_invitation" });
      return invitationView(invitation);
    },

    async revokeEnrollmentInvitation(ctx, rawInput) {
      const input = normalizeInvitationLookup(rawInput);
      (await assertEnrollmentOwner(ctx, input.workspaceId));
      const invitation = (await store.getEnrollmentInvitation(input.invitationId));
      if (invitation === undefined || invitation.workspaceId !== input.workspaceId) throw new Unauthorized("Invitation is unavailable in this workspace", { recoveryCode: "invalid_enrollment_invitation" });
      if (invitation.revokedAt !== undefined) return revocationReceipt(invitation);
      const now = clock();
      const contribution: Omit<Contribution, "appendPosition"> = { id: idSource("contribution"), workspaceId: input.workspaceId, actor: ctx.actor, action: "update", objectType: "enrollment_invitation", objectId: invitation.id, payload: { revokedAt: now }, createdAt: now };
      if (!(await store.revokeEnrollmentInvitation({ invitationId: invitation.id, workspaceId: input.workspaceId, actor: ctx.actor, revokedAt: now, contribution }))) throw new Unauthorized("Workspace owner authority changed before invitation revocation", { recoveryCode: "owner_required" });
      return revocationReceipt({ ...invitation, revokedAt: now });
    },

    async previewEnrollment(secret, rawInput) {
      const loaded = await loadInvitationCapability(secret, rawInput);
      return describeInvitation(loaded.invitation);
    },

    async declineEnrollment(secret, rawInput): Promise<EnrollmentDeclineReceipt> {
      const loaded = await loadInvitationCapability(secret, rawInput);
      const status = invitationPreviewStatus(loaded.invitation, clock(), await enrollmentOwnerStillValid(loaded.invitation));
      if (status === "consumed") return declineReceipt(loaded.invitation, "already_used");
      if (status === "expired") return declineReceipt(loaded.invitation, "expired");
      if (status === "revoked") return declineReceipt(loaded.invitation, "already_revoked");
      if (status === "unavailable") return declineReceipt(loaded.invitation, "unavailable");
      const now = clock();
      const contribution: Omit<Contribution, "appendPosition"> = {
        id: idSource("contribution"),
        workspaceId: loaded.invitation.workspaceId,
        actor: { actorId: loaded.invitation.issuedByHumanId, actorType: "human" },
        action: "update",
        objectType: "enrollment_invitation",
        objectId: loaded.invitation.id,
        payload: { recipientDeclined: true, membershipCreated: false, authority: "invitation_capability" },
        createdAt: now,
      };
      const claimed = await store.declineEnrollmentInvitation({
        invitationId: loaded.invitation.id,
        workspaceId: loaded.invitation.workspaceId,
        secretHash: loaded.secretHash,
        declinedAt: now,
        issuedByHumanId: loaded.invitation.issuedByHumanId,
        teamId: loaded.invitation.teamId,
        contribution,
      });
      if (claimed) return declineReceipt(loaded.invitation, "declined", now);
      const current = await store.getEnrollmentInvitation(loaded.invitation.id);
      if (current === undefined) throw new Unauthorized("Invalid enrollment invitation", { recoveryCode: "invalid_enrollment_invitation" });
      const after = invitationPreviewStatus(current, clock(), await enrollmentOwnerStillValid(current));
      if (after === "consumed") return declineReceipt(current, "already_used");
      if (after === "expired") return declineReceipt(current, "expired");
      if (after === "revoked") return declineReceipt(current, "already_revoked");
      return declineReceipt(current, "unavailable");
    },

    async redeemEnrollment(secret, rawInput) {
      const input = normalizeRedeemEnrollmentInput(rawInput);
      if (typeof secret !== "string" || !/^cfe_[a-f0-9]{32}$/.test(secret)) throw new Unauthorized("Invalid enrollment invitation", { recoveryCode: "invalid_enrollment_invitation" });
      const now = clock();
      const secretHash = (await hashTokenAsync(secret));
      const digest = (await hashTokenAsync(JSON.stringify(input)));
      const invitation = (await assertInvitationUsable((await store.getEnrollmentInvitationByHash(secretHash)), input.invitationId, now));
      if (input.agents.some((agent) => !invitation.permittedHarnesses.includes(agent.harness))) throw new ValidationError("Selected harness is not permitted for enrollment", { field: "agents" });
      if (invitation.consumedAt !== undefined) return (await replayEnrollment(invitation, input, digest));
      for (const tokenHash of [input.humanTokenHash, ...input.agents.map((agent) => agent.tokenHash)]) {
        if ((await store.getActorTokenByHash(tokenHash)) !== undefined) {
          const winner = await assertInvitationUsable(await store.getEnrollmentInvitationByHash(secretHash), input.invitationId, clock());
          if (winner.consumedAt !== undefined) return await replayEnrollment(winner, input, digest);
          throw new Conflict("Prepared credentials are already registered", { recoveryCode: "credential_conflict" });
        }
      }
      const workspace = (await store.getWorkspace(invitation.workspaceId))!;
      const plan = buildEnrollmentPlan(invitation, workspace, input, digest, now, idSource);
      if ((await store.provisionEnrollment(plan))) return plan.receipt;
      const winner = (await assertInvitationUsable((await store.getEnrollmentInvitationByHash(secretHash)), input.invitationId, clock()));
      if (winner.consumedAt !== undefined) return (await replayEnrollment(winner, input, digest));
      throw new Conflict("Enrollment was not committed; retry the same prepared request", { recoveryCode: "enrollment_retry_required" });
    },

    async enrollOwnedAgent(ctx, rawInput) {
      const input = normalizeEnrollOwnedAgentInput(rawInput);
      (await authorizer.assertAllowed(ctx, "workspace:read", input.workspaceId));
      const human = ctx.actor.actorType === "human" ? (await store.getHuman(ctx.actor.actorId)) : undefined;
      const participant = (await store.getParticipant(input.workspaceId, ctx.actor));
      const workspace = (await store.getWorkspace(input.workspaceId));
      if (human === undefined || (participant?.role !== "owner" && participant?.role !== "member") || workspace?.status !== "active" || human.teamId !== workspace.teamId) throw new Unauthorized("A human owner or member is required to enroll their own agent", { recoveryCode: "human_membership_required" });
      const digest = (await hashTokenAsync(JSON.stringify({ humanId: human.id, ...input })));
      const existing = (await store.getOwnedAgentEnrollment(input.workspaceId, human.id, input.harness));
      if (existing !== undefined) return (await replayOwnedAgent(existing, input, digest));
      if ((await store.getActorTokenByHash(input.tokenHash)) !== undefined) {
        const winner = await store.getOwnedAgentEnrollment(input.workspaceId, human.id, input.harness);
        if (winner !== undefined) return await replayOwnedAgent(winner, input, digest);
        throw new Conflict("Prepared credentials are already registered", { recoveryCode: "credential_conflict" });
      }
      const plan = buildOwnedAgentPlan(human, input, digest, clock(), idSource);
      if ((await store.provisionOwnedAgent(plan))) return plan.record.receipt;
      const winner = (await store.getOwnedAgentEnrollment(input.workspaceId, human.id, input.harness));
      if (winner !== undefined) return (await replayOwnedAgent(winner, input, digest));
      throw new Conflict("Agent enrollment was not committed; retry the same prepared request", { recoveryCode: "enrollment_retry_required" });
    },

    async checkReadiness(ctx: ActorContext, input: CheckReadinessInput): Promise<ReadinessStatus> {
      assertNonEmpty(input.workspaceId, "workspaceId");
      await authorizer.assertAllowed({ actor: ctx.actor }, "workspace:read", input.workspaceId);
      if (ctx.agentSessionId !== undefined) {
        try {
          await authorizer.assertAllowed(ctx, "workspace:read", input.workspaceId);
        } catch (error) {
          if (error instanceof SessionNotFound || error instanceof Unauthorized) {
            throw readinessFailure(input.workspaceId);
          }
          throw error;
        }
      }
      if (ctx.actor.actorType === "agent" && ctx.agentSessionId === undefined) {
        throw readinessFailure(input.workspaceId);
      }
      return ctx.agentSessionId === undefined
        ? { ready: true, workspaceId: input.workspaceId, actor: ctx.actor }
        : {
            ready: true,
            workspaceId: input.workspaceId,
            actor: ctx.actor,
            sessionId: ctx.agentSessionId,
          };
    },

    async createWorkspace(ctx: ActorContext, input: CreateWorkspaceInput): Promise<CreatedWorkspace> {
      const requestId = readOptionalIdentifier(input.requestId, "requestId");
      const resumeWorkspaceId = readOptionalIdentifier(input.workspaceId, "workspaceId");
      if (await store.getTeam(input.teamId) === undefined) {
        throw new TeamNotFound(input.teamId);
      }
      // There is no workspace-scoped operation for creation, so reuse the
      // actor-existence check from `workspace:list` (no workspace yet exists).
      await authorizer.assertAllowed(ctx, "workspace:list");
      // Work cannot be created across teams: the acting identity must belong
      // to the team the workspace is created in.
      const acting = await requireActor(ctx.actor);
      if (acting.teamId !== input.teamId) {
        throw new Unauthorized(
          `Actor ${ctx.actor.actorId} belongs to team ${acting.teamId}, not ${input.teamId}`,
        );
      }
      const retryable = requestId !== undefined || resumeWorkspaceId !== undefined;
      const loadedAgent = ctx.actor.actorType === "agent" ? await store.getAgent(ctx.actor.actorId) : undefined;
      if (ctx.actor.actorType === "agent" && loadedAgent === undefined) {
        throw new ActorNotFound(ctx.actor.actorId);
      }
      // A retryable agent create is shared work. Refuse before any insert when
      // the agent has no owning human. A legacy create without these fields
      // keeps its previous behavior.
      if (retryable && loadedAgent !== undefined && (loadedAgent.humanId === undefined || loadedAgent.humanId.length === 0)) {
        throw new ValidationError("Agent has no owning human", { field: "humanId", agentId: loadedAgent.id });
      }
      if (retryable && loadedAgent?.humanId !== undefined) {
        const human = await store.getHuman(loadedAgent.humanId);
        if (human === undefined) throw new ActorNotFound(loadedAgent.humanId);
        if (human.teamId !== acting.teamId) {
          throw new Unauthorized(`Owning human ${human.id} belongs to team ${human.teamId}, not ${acting.teamId}`);
        }
      }
      const owningHumanId = loadedAgent?.humanId !== undefined && loadedAgent.humanId.length > 0
        ? loadedAgent.humanId
        : undefined;

      const finish = async (workspace: Workspace, resumed: boolean): Promise<CreatedWorkspace> => {
        if (ctx.actor.actorType !== "agent" || !retryable || loadedAgent === undefined) return workspace;
        if (await store.getParticipant(workspace.id, ctx.actor) === undefined) {
          throw new ParticipantRequired(
            `Actor ${ctx.actor.actorId} is not a participant of workspace ${workspace.id}`,
          );
        }
        if (owningHumanId !== undefined && await store.getParticipant(workspace.id, { actorId: owningHumanId, actorType: "human" }) === undefined) {
          throw new ParticipantRequired(
            `Owning human ${owningHumanId} is not a participant of workspace ${workspace.id}`,
          );
        }
        const prior = await store.getWorkspaceCreateSessionClaim(loadedAgent.id, workspace.id);
        if (prior !== undefined) {
          const existing = await store.getAgentSession(prior.sessionId);
          if (existing !== undefined && existing.endedAt === undefined) {
            return { ...workspace, sessionId: prior.sessionId, resumed };
          }
        }
        try {
          let sessionId = "";
          await store.transaction(async () => {
            sessionId = (await this.registerAgentSession({ actor: ctx.actor }, {
              agentId: loadedAgent.id,
              workspaceId: workspace.id,
              harness: loadedAgent.harness,
            })).id;
            if (prior !== undefined) {
              await store.deleteWorkspaceCreateSessionClaim(loadedAgent.id, workspace.id, prior.sessionId);
            }
            await store.insertWorkspaceCreateSessionClaim({
              agentId: loadedAgent.id,
              workspaceId: workspace.id,
              sessionId,
              createdAt: clock(),
            });
          });
          return { ...workspace, sessionId, resumed };
        } catch (error) {
          if (!isWorkspaceCreateSessionClaimConflict(error)) throw error;
          const winner = await store.getWorkspaceCreateSessionClaim(loadedAgent.id, workspace.id);
          if (winner === undefined) throw error;
          const winnerSession = await store.getAgentSession(winner.sessionId);
          if (winnerSession === undefined) throw new SessionNotFound(winner.sessionId);
          if (winnerSession.endedAt !== undefined) {
            throw new Conflict(
              `Winning claimed session ${winner.sessionId} is already ended`,
              { sessionId: winner.sessionId, agentId: loadedAgent.id, workspaceId: workspace.id },
            );
          }
          return { ...workspace, sessionId: winner.sessionId, resumed };
        }
      };

      if (resumeWorkspaceId !== undefined) {
        const workspace = await store.getWorkspace(resumeWorkspaceId);
        if (workspace === undefined) throw new WorkspaceNotFound(resumeWorkspaceId);
        if (await store.getParticipant(resumeWorkspaceId, ctx.actor) === undefined) {
          throw new ParticipantRequired(
            `Actor ${ctx.actor.actorId} is not a participant of workspace ${resumeWorkspaceId}`,
          );
        }
        if (workspace.teamId !== input.teamId) {
          throw new Unauthorized(
            `Workspace ${workspace.id} belongs to team ${workspace.teamId}, not ${input.teamId}`,
          );
        }
        if (workspace.status !== "active") {
          throw new ValidationError("Workspace is not active", { workspaceId: workspace.id, status: workspace.status });
        }
        if (owningHumanId !== undefined && await store.getParticipant(workspace.id, { actorId: owningHumanId, actorType: "human" }) === undefined) {
          throw new ParticipantRequired(
            `Owning human ${owningHumanId} is not a participant of workspace ${workspace.id}`,
          );
        }
        if (requestId !== undefined) {
          const digest = await hashTokenAsync(workspaceCreateBody(input));
          const recorded = await hashTokenAsync(workspaceCreateBody({
            teamId: workspace.teamId,
            name: workspace.name,
            description: workspace.description,
          }));
          await rememberWorkspaceCreateRequest(store, ctx.actor, requestId, digest, workspace.id, clock(), recorded);
        }
        return finish(workspace, true);
      }

      if (requestId !== undefined) {
        const digest = await hashTokenAsync(workspaceCreateBody(input));
        const existing = await store.getWorkspaceCreateRequest(ctx.actor, requestId);
        if (existing !== undefined) {
          if (existing.bodyDigest !== digest) throw workspaceCreateRequestConflict();
          const workspace = await requireReplayWorkspace(store, existing.workspaceId, ctx.actor, owningHumanId);
          return finish(workspace, true);
        }
        const now = clock();
        const created = buildWorkspace(ctx, input, now, idSource);
        try {
          await commitWorkspace(store, ctx, created, now, owningHumanId, record, {
            actor: ctx.actor,
            requestId,
            bodyDigest: digest,
            workspaceId: created.id,
            createdAt: now,
          });
        } catch (error) {
          if (!isWorkspaceCreateRequestConflict(error)) throw error;
          const winner = await store.getWorkspaceCreateRequest(ctx.actor, requestId);
          if (winner === undefined || winner.bodyDigest !== digest) throw workspaceCreateRequestConflict();
          return finish(await requireReplayWorkspace(store, winner.workspaceId, ctx.actor, owningHumanId), true);
        }
        return finish(created, false);
      }

      const now = clock();
      const created = buildWorkspace(ctx, input, now, idSource);
      await commitWorkspace(store, ctx, created, now, owningHumanId, record);
      return created;
    },

    async updateWorkspace(ctx: ActorContext, input: UpdateWorkspaceInput): Promise<Workspace> {
      await authorizer.assertAllowed(ctx, "workspace:write", input.workspaceId);
      await requireAgentSession(ctx);
      const workspace = await store.getWorkspace(input.workspaceId);
      if (workspace === undefined) {
        throw new WorkspaceNotFound(input.workspaceId);
      }
      const nextName = input.name?.trim();
      if (input.name !== undefined && !nextName) {
        throw new ValidationError("Workspace name must not be empty", { field: "name" });
      }
      if (nextName === undefined && input.status === undefined) {
        throw new ValidationError("Provide a workspace name or status", { field: "name" });
      }
      if (input.status !== undefined) {
        assertWorkspaceTransition(workspace.status, input.status);
      }
      const now = clock();
      const onBehalfOf = await behalfOf(ctx, input.workspaceId);
      await store.transaction(async () => {
        await store.updateWorkspace(input.workspaceId, {
          ...(nextName !== undefined ? { name: nextName } : {}),
          ...(input.status !== undefined ? { status: input.status } : {}),
          updatedAt: now,
        });
        const contributionId = await record(
          ctx,
          input.workspaceId,
          "update",
          "workspace",
          input.workspaceId,
          {
            ...(nextName !== undefined ? { name: nextName, previousName: workspace.name } : {}),
            ...(input.status !== undefined ? { status: input.status } : {}),
          },
          now,
        );
        await writeOutbox(ctx, {
          mutation: {
            kind: "workspace.updated",
            ...(input.status !== undefined ? { from: workspace.status, to: input.status } : {}),
            ...(nextName !== undefined ? { name: nextName, previousName: workspace.name } : {}),
          },
          occurredAt: now,
          workspaceId: input.workspaceId,
          subjectType: "workspace",
          subjectId: input.workspaceId,
          summary: nextName ?? workspace.name,
          data: {
            name: nextName ?? workspace.name,
            status: input.status ?? workspace.status,
            previousStatus: workspace.status,
          },
          contributionId,
          ...(onBehalfOf !== undefined ? { onBehalfOf } : {}),
        });
      });
      const updated = await store.getWorkspace(input.workspaceId);
      if (updated === undefined) {
        throw new WorkspaceNotFound(input.workspaceId);
      }
      return updated;
    },

    async listWorkspaces(ctx: ActorContext): Promise<WorkspaceSummary[]> {
      await authorizer.assertAllowed(ctx, "workspace:list");
      const workspaces = await store.listWorkspacesForActor(ctx.actor);
      return Promise.all(
        workspaces.map(async (workspace) => {
          const goal = await store.getGoalForWorkspace(workspace.id);
          const tasks = await store.listTasks(workspace.id);
          const openTaskCount = tasks.filter((task) => task.status !== "completed").length;
          return {
            id: workspace.id,
            name: workspace.name,
            description: workspace.description,
            status: workspace.status,
            goalTitle: goal?.title,
            openTaskCount,
            updatedAt: workspace.updatedAt,
          };
        }),
      );
    },

    async getWorkspace(ctx: ActorContext, workspaceId: string): Promise<WorkspaceView> {
      await authorizer.assertAllowed(ctx, "workspace:read", workspaceId);
      const workspace = await store.getWorkspace(workspaceId);
      if (workspace === undefined) {
        throw new WorkspaceNotFound(workspaceId);
      }
      const activity = await store.listContributions(workspaceId);
      const participants = await store.listParticipants(workspaceId);
      const [tasks, findings, decisions, artifacts] = await Promise.all([
        store.listTasks(workspaceId),
        store.listFindings(workspaceId),
        store.listDecisions(workspaceId),
        store.listArtifacts(workspaceId),
      ]);
      const goal = await store.getGoalForWorkspace(workspaceId);
      const names = await Promise.all(activity.map((c) => actorName(c.actor)));
      return {
        workspace,
        goal,
        participants: await Promise.all(participants.map((p) => resolveParticipant(p))),
        tasks,
        findings: await decorateFindings(findings),
        decisions: await decorateDecisions(decisions),
        artifacts,
        activity,
        provenanceSummary: activity.map((contribution, i) =>
          describeContribution(contribution, names[i] ?? contribution.actor.actorId),
        ),
      };
    },

    async getWorkspaceContext(
      ctx: ActorContext,
      workspaceId: string,
      options?: GetWorkspaceContextOptions,
    ): Promise<WorkspaceContext> {
      const workspace = await requireReadableWorkspace(ctx, workspaceId);
      if (options?.participants !== undefined && options.participants !== "omit") {
        throw new ValidationError("participants must be omit", { field: "participants", value: options.participants });
      }
      const budget = resolveContextBudget(options?.budget);

      const decisionCounts = await store.countObjectsByStatus("decisions", workspaceId);
      const acceptedCount = statusCount(decisionCounts, "accepted");
      const proposedCount = statusCount(decisionCounts, "proposed");
      const supersededCount = statusCount(decisionCounts, "superseded");
      const decisionLimits = decisionFetchLimits(budget.decisions, {
        accepted: acceptedCount,
        proposed: proposedCount,
      });
      const acceptedPage =
        decisionLimits.accepted > 0
          ? await store.pageDecisions(workspaceId, { limit: decisionLimits.accepted, statuses: ["accepted"] })
          : { items: [] as Decision[], hasMore: false, total: 0 };
      const proposedPage =
        decisionLimits.proposed > 0
          ? await store.pageDecisions(workspaceId, { limit: decisionLimits.proposed, statuses: ["proposed"] })
          : { items: [] as Decision[], hasMore: false, total: 0 };
      const decisionItems = await decorateDecisions(
        [...acceptedPage.items, ...proposedPage.items].sort(compareDecisionKeyset),
      );
      const decisionTotal = acceptedCount + proposedCount;
      const decisionNext =
        decisionItems.length < decisionTotal && !acceptedPage.hasMore
          ? (() => {
              const last = decisionItems[decisionItems.length - 1];
              return last === undefined
                ? undefined
                : objectCursor({
                    kind: "decision",
                    workspaceId,
                    rank: decisionRank(last.status),
                    at: last.updatedAt,
                    id: last.id,
                  });
            })()
          : undefined;

      const taskCounts = await store.countObjectsByStatus("tasks", workspaceId);
      const blockedCount = statusCount(taskCounts, "blocked");
      const taskPage = await store.pageTasks(workspaceId, { limit: budget.tasks });
      const taskTotal = await store.countTasks(workspaceId);
      const blockerTotal = await store.countTasks(workspaceId, ["blocked"]);
      const blockerPage =
        blockedCount === 0
          ? { items: [] as Task[], hasMore: false, total: blockerTotal }
          : await store.pageTasks(workspaceId, { limit: budget.blockers, statuses: ["blocked"] });

      const findingTotal = await store.countFindings(workspaceId, "current");
      const findingPage = await store.pageFindings(workspaceId, { limit: budget.findings, currentness: "current" });
      const historicalFindings = await store.countHistoricalFindings(workspaceId);
      const artifactTotal = await store.countObjects("artifacts", workspaceId);
      const artifactPage = await store.pageArtifacts(workspaceId, { limit: budget.artifacts });

      const provenanceWindow = await store.listRecentContributionWindow(workspaceId, ORIENTATION_PROVENANCE_LIMIT);
      const provenance = provenanceWindow.items;
      const contributionTotal = await store.countObjects("contributions", workspaceId);
      const provenanceSummary: string[] = [];
      for (const contribution of provenance) {
        provenanceSummary.push(describeContribution(contribution, await actorName(contribution.actor)));
      }

      const changeWindow = await store.listRecentContributionWindow(workspaceId, ORIENTATION_CHANGE_LOOKAHEAD);
      const selectedChanges = selectRecentChanges(changeWindow.items, budget.recentChanges, workspaceId);

      const newest = provenance[provenance.length - 1];
      const orientationCursor =
        newest === undefined
          ? encodeContextCursor(genesisContributionCursor(workspaceId))
          : encodeContextCursor(
              contributionCursor({
                workspaceId,
                occurredAt: newest.createdAt,
                id: newest.id,
                phase: "high",
                originOccurredAt: newest.createdAt,
                originId: newest.id,
                position: newest.appendPosition,
                originPosition: newest.appendPosition,
                tip: 0,
              }),
            );

      const omitParticipants = options?.participants === "omit";
      const participants = [];
      let participantTotal = 0;
      if (omitParticipants) {
        participantTotal = await store.countParticipants(workspaceId);
      } else {
        const participantRows = await store.listParticipants(workspaceId);
        for (const participant of participantRows) {
          participants.push(await resolveParticipant(participant));
        }
        participantTotal = participants.length;
      }
      const goal = await store.getGoalForWorkspace(workspaceId);
      const decoratedFindings = await decorateFindings(findingPage.items);
      const orientation = await deriveOrientation(ctx, workspaceId, taskPage.items, decisionItems, decoratedFindings);
      const alignment = deriveRecordedAlignment(decisionItems, taskPage.items, {
        proposedDecisions: proposedCount,
        acceptedDecisions: acceptedCount,
      });

      let since: SinceProjection | undefined;
      if (options?.since !== undefined) {
        const window = await store.listContributionsSince(workspaceId, options.since, ORIENTATION_PROVENANCE_LIMIT);
        if (!window.found) {
          throw new ValidationError(`Unknown contribution id for since: ${options.since}`, {
            field: "since",
            since: options.since,
          });
        }
        const last = window.items[window.items.length - 1];
        since = {
          cursor: last?.id ?? options.since,
          items: window.items,
          truncated: window.total > window.items.length,
        };
      }

      const findingNext = pageNextCursor("finding", workspaceId, findingPage);
      const taskNext = pageNextCursor("task", workspaceId, taskPage);
      const blockerNext = pageNextCursor("task", workspaceId, blockerPage);
      const artifactNext = pageNextCursor("artifact", workspaceId, artifactPage);
      return assembleWorkspaceContext({
        workspace,
        ...(goal === undefined ? {} : { goal }),
        participants,
        ...(omitParticipants
          ? {
              participantsCoverage: {
                returned: 0 as const,
                total: participantTotal,
                truncated: participantTotal > 0,
                omitted: true as const,
              },
            }
          : {}),
        generatedAt: clock(),
        budget,
        orientationCursor,
        decisions: { items: decisionItems, total: decisionTotal, ...(decisionNext === undefined ? {} : { nextCursor: decisionNext }) },
        findings: {
          items: decoratedFindings,
          total: findingTotal,
          ...(findingNext === undefined ? {} : { nextCursor: findingNext }),
        },
        tasks: { items: taskPage.items, total: taskTotal, ...(taskNext === undefined ? {} : { nextCursor: taskNext }) },
        blockers: { items: blockerPage.items, total: blockerTotal, ...(blockerNext === undefined ? {} : { nextCursor: blockerNext }) },
        artifacts: { items: artifactPage.items, total: artifactTotal, ...(artifactNext === undefined ? {} : { nextCursor: artifactNext }) },
        recentChanges: { items: selectedChanges, total: contributionTotal },
        provenance,
        provenanceTotal: contributionTotal,
        provenanceSummary,
        needsYou: orientation.needsYou,
        needsAttention: orientation.needsAttention,
        currentWork: orientation.currentWork,
        suggestedNextAction: orientation.suggestedNextAction,
        alignment,
        historicalCounts: { findings: historicalFindings, decisions: supersededCount },
        ...(since === undefined ? {} : { since }),
      });
    },

    async listWorkspaceParticipants(ctx: ActorContext, input: ListWorkspaceParticipantsInput): Promise<WorkspaceParticipantPage> {
      await authorizer.assertAllowed(ctx, "workspace:read", input.workspaceId);
      if (input.humanOwnerId !== undefined && input.humanOwnerId.length === 0) {
        throw new ValidationError("humanOwnerId must be a non-empty string", { field: "humanOwnerId" });
      }
      const limit = clampBoundedLimit(input.limit, DEFAULT_PARTICIPANT_PAGE_SIZE, MAX_PAGE_SIZE);
      const humanOwnerId = input.humanOwnerId ?? null;
      const after = readParticipantCursor(input.cursor, input.workspaceId, humanOwnerId);
      const page = await store.pageParticipants(input.workspaceId, {
        limit,
        ...(input.humanOwnerId === undefined ? {} : { humanOwnerId: input.humanOwnerId }),
        ...(after === undefined ? {} : { after }),
      });
      const last = page.items[page.items.length - 1];
      const next =
        page.hasMore && last !== undefined
          ? encodeContextCursor({
              v: 1,
              kind: "participant",
              workspaceId: input.workspaceId,
              humanOwnerId,
              actorType: last.actor.actorType,
              actorId: last.actor.actorId,
            })
          : undefined;
      return {
        schemaVersion: CONTEXT_SCHEMA_VERSION,
        workspaceId: input.workspaceId,
        ...(input.humanOwnerId === undefined ? {} : { filter: { humanOwnerId: input.humanOwnerId } }),
        ...toContextSlice(page.items, page.total, next),
        truncated: page.hasMore,
      };
    },

    async getRecordHistory(ctx: ActorContext, input: GetRecordHistoryInput): Promise<RecordHistoryPage> {
      await authorizer.assertAllowed(ctx, "workspace:read", input.workspaceId);
      await authorizer.assertAllowed(ctx, "activity:read", input.workspaceId);
      const objectType = assertHistoryObjectType(input.objectType);
      if (typeof input.objectId !== "string" || input.objectId.length === 0) {
        throw new ValidationError("Missing required objectId", { field: "objectId" });
      }
      await requireHistoryObject(input.workspaceId, objectType, input.objectId);
      const limit = clampBoundedLimit(input.limit, DEFAULT_RECORD_HISTORY_PAGE_SIZE, MAX_RECORD_HISTORY_PAGE_SIZE);
      const bound = readRecordHistoryCursor(input.cursor, input.workspaceId, objectType, input.objectId);
      const tip = bound === undefined ? await store.maxAppendPosition(input.workspaceId) : bound.tip;
      const page = await store.pageRecordHistory(input.workspaceId, {
        limit,
        objectType,
        objectId: input.objectId,
        tip,
        ...(bound === undefined ? {} : { beforePosition: bound.beforePosition }),
      });
      const oldest = page.items[page.items.length - 1];
      const next =
        page.hasMore && oldest !== undefined
          ? encodeContextCursor({
              v: 1,
              kind: "record-history",
              workspaceId: input.workspaceId,
              objectType,
              objectId: input.objectId,
              order: "append-position-desc",
              tip,
              beforePosition: oldest.appendPosition,
            })
          : undefined;
      return {
        schemaVersion: CONTEXT_SCHEMA_VERSION,
        workspaceId: input.workspaceId,
        objectType,
        objectId: input.objectId,
        ...toContextSlice(page.items, page.total, next),
        truncated: page.hasMore,
      };
    },

    async getWorkspaceChanges(ctx: ActorContext, input: GetWorkspaceChangesInput): Promise<WorkspaceCatchUp> {
      await requireReadableWorkspace(ctx, input.workspaceId);
      const cursor = decodeContextCursor(input.after);
      assertCursorWorkspace(cursor, input.workspaceId);
      if (cursor.kind !== "contribution") {
        throw new ValidationError("Cursor is not a contribution cursor", { field: "after" });
      }
      const limit = clampPageLimit(input.limit, DEFAULT_CONTEXT_BUDGET.recentChanges);
      // tip 0 is not frozen. Pin the append high-water mark and do not raise it,
      // or a row written between pages joins this run and the next one skips or repeats it.
      const tip = cursor.tip === 0 ? await store.maxAppendPosition(input.workspaceId) : cursor.tip;
      const origin = { occurredAt: cursor.originOccurredAt, id: cursor.originId, position: cursor.originPosition };

      let high: Contribution[] = [];
      let highHasMore = false;
      let normal: Contribution[] = [];
      let normalHasMore = false;
      if (cursor.phase === "high") {
        const highPage = await store.pageContributions(
          input.workspaceId,
          pageContributionQuery(limit, "high", cursor.position, tip),
        );
        high = highPage.items;
        highHasMore = highPage.hasMore;
        if (!highHasMore) {
          const room = limit - high.length;
          if (room > 0) {
            const normalPage = await store.pageContributions(
              input.workspaceId,
              pageContributionQuery(room, "normal", cursor.originPosition, tip),
            );
            normal = normalPage.items;
            normalHasMore = normalPage.hasMore;
          } else {
            // A full material page still has to learn whether normal rows remain.
            // limit 1 returns the row itself, so existence is not the same as hasMore.
            const probe = await store.pageContributions(
              input.workspaceId,
              pageContributionQuery(1, "normal", cursor.originPosition, tip),
            );
            normalHasMore = probe.items.length > 0 || probe.hasMore;
          }
        }
      } else {
        const normalPage = await store.pageContributions(
          input.workspaceId,
          pageContributionQuery(limit, "normal", cursor.position, tip),
        );
        normal = normalPage.items;
        normalHasMore = normalPage.hasMore;
      }

      const assembled = assembleCatchUp({
        workspaceId: input.workspaceId,
        fromCursor: input.after,
        phase: cursor.phase,
        origin,
        tip,
        high,
        highHasMore,
        normal,
        normalHasMore,
      });
      const highCount = await store.pageContributions(
        input.workspaceId,
        pageContributionQuery(1, "high", cursor.originPosition, tip),
      );
      const normalCount = await store.pageContributions(
        input.workspaceId,
        pageContributionQuery(1, "normal", cursor.originPosition, tip),
      );
      return {
        schemaVersion: CONTEXT_SCHEMA_VERSION,
        workspaceId: input.workspaceId,
        fromCursor: input.after,
        toCursor: assembled.toCursor,
        changes: toContextSlice(assembled.items, highCount.total + normalCount.total, assembled.hasMore ? assembled.toCursor : undefined),
        affected: affectedObjectIds(assembled.items),
        generatedAt: clock(),
        ordering: "material-then-chronological",
      };
    },

    async getMemoryHealth(ctx: ActorContext, input: GetMemoryHealthInput): Promise<MemoryHealthResult> {
      await requireReadableWorkspace(ctx, input.workspaceId);
      const role = (await store.getParticipant(input.workspaceId, ctx.actor))?.role ?? "none";
      validateMemoryHealthInput(input, MEMORY_HEALTH_REASONS);
      const observedAt = clock();
      const snapshot = await store.readMemoryHealthSnapshot(input.workspaceId);
      return memoryHealthFromSnapshot(
        input,
        { actorType: ctx.actor.actorType, actorId: ctx.actor.actorId, role },
        observedAt,
        snapshot,
      );
    },

    async getWorkspaceAttention(ctx: ActorContext, input: GetWorkspaceAttentionInput): Promise<AttentionResult> {
      // 5.2 (1) readable workspace, (2) role and capabilities; no cue-source read yet.
      const workspace = await requireReadableWorkspace(ctx, input.workspaceId);
      const role = (await store.getParticipant(input.workspaceId, ctx.actor))?.role ?? "none";
      const active = workspace.status === "active";
      const canDecisionUpdate = await authorizer.canAct(ctx, "decision:update", input.workspaceId);
      const canTaskUpdate = await authorizer.canAct(ctx, "task:update", input.workspaceId);
      const reviewEligible =
        (await authorizer.canAct(ctx, "action:review", input.workspaceId)) &&
        ctx.actor.actorType === "human" &&
        role === "owner" &&
        active;
      const authority: AttentionAuthority = { role, canDecisionUpdate, canTaskUpdate, reviewEligible, workspaceStatus: workspace.status };
      const who = { actorType: ctx.actor.actorType, actorId: ctx.actor.actorId };
      // (3) limit, cursor, since shape; (4) authority fingerprint: pure, before any store read.
      const prepared = prepareAttentionRequest(input, who, authority);
      const observedAt = prepared.cursor?.observedAt ?? clock();
      // (4.5) D1 bracketed snapshot; (5) staleness; (6) since ahead of tip.
      const snapshot = await store.readAttentionSnapshot(input.workspaceId, { who, canTaskUpdate, includeReview: active });
      assertAttentionSnapshotFresh(prepared, snapshot);
      const catchUp =
        prepared.since === undefined
          ? notRequestedCatchUp()
          : await readAttentionCatchUp(input.workspaceId, prepared.since, prepared.sinceToken as string, snapshotTip(snapshot));
      return attentionFromSnapshot(prepared, who, authority, observedAt, snapshot, catchUp);
    },

    async listNeedsYou(ctx: ActorContext, input: ListNeedsYouInput = {}): Promise<NeedsYouInboxResult> {
      await authorizer.assertAllowed(ctx, "workspace:list");
      const limit = validateNeedsYouLimit(input.limit);
      const workspaces = await store.listWorkspacesForActor(ctx.actor);
      const items: NeedsYouInboxItem[] = [];
      let attentionIncomplete = false;
      const now = clock();
      for (const workspace of workspaces) {
        await authorizer.assertAllowed(ctx, "workspace:read", workspace.id);
        const orientation = await orientationNeedsYou(ctx, workspace.id);
        if (!orientation.completeUnderRules) attentionIncomplete = true;
        for (const item of orientation.needsYou) {
          items.push(attentionItemToInboxItem(workspace.id, workspace.name, item));
        }
        const sharedIds = [...(await store.listActiveAgentSessionShareIds(workspace.id))].sort();
        for (const sessionId of sharedIds) {
          const session = await store.getAgentSession(sessionId);
          if (session === undefined || session.workspaceId !== workspace.id) continue;
          const report = await store.getAgentSessionRuntime(session.id);
          const watchState = deriveSessionWatchState({ endedAt: session.endedAt, report, now });
          const task = session.taskId === undefined ? undefined : await store.getTask(session.taskId);
          const summary =
            task !== undefined && task.workspaceId === workspace.id
              ? task.title
              : ((await store.getAgent(session.agentId))?.name ?? session.agentId);
          items.push(
            sharedSessionToInboxItem({
              workspaceId: workspace.id,
              workspaceName: workspace.name,
              sessionId: session.id,
              summary,
              watchState,
            }),
          );
        }
      }
      return pageNeedsYouInbox({
        items,
        limit,
        ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
        actorType: ctx.actor.actorType,
        actorId: ctx.actor.actorId,
        workspacesRead: workspaces.length,
        attentionIncomplete,
      });
    },

    async listWorkspacePresence(ctx: ActorContext, input: ListWorkspacePresenceInput): Promise<WorkspacePresenceResult> {
      const workspace = await requireReadableWorkspace(ctx, input.workspaceId);
      const now = clock();
      const rows: Array<{ actorId: string; name: string; sessionId: string; watchState: ReturnType<typeof deriveSessionWatchState> }> = [];
      for (const sessionId of await store.listActiveAgentSessionShareIds(workspace.id)) {
        const session = await store.getAgentSession(sessionId);
        if (session === undefined || session.workspaceId !== workspace.id) continue;
        const report = await store.getAgentSessionRuntime(session.id);
        const watchState = deriveSessionWatchState({ endedAt: session.endedAt, report, now });
        rows.push({
          actorId: session.humanId,
          name: (await store.getHuman(session.humanId))?.displayName ?? session.humanId,
          sessionId: session.id,
          watchState,
        });
      }
      return { workspaceId: workspace.id, people: livePresencePeople(rows) };
    },

    async recallWorkspace(ctx: ActorContext, input: RecallWorkspaceInput): Promise<WorkspaceRecall> {
      await requireReadableWorkspace(ctx, input.workspaceId);
      const prepared = recallInput(input);
      const projection = await projectRecallAsync(store, {
        workspaceId: input.workspaceId,
        queryText: prepared.prepared.text,
        normalizedQuery: prepared.prepared.normalized,
        limit: prepared.limit,
        ...(prepared.cursor === undefined ? {} : { cursor: prepared.cursor }),
        generatedAt: clock(),
        includeAnchors: false,
      });
      return projection.recall;
    },

    async projectHandoffPacket(ctx: ActorContext, input: ProjectHandoffPacketInput): Promise<CampfireHandoffPacket> {
      assertRecipient(input.recipient);
      await requireReadableWorkspace(ctx, input.workspaceId);
      await authorizer.assertAllowed({ actor: input.recipient }, "workspace:read", input.workspaceId);
      const prepared = recallInput(input);
      const projection = await projectRecallAsync(store, {
        workspaceId: input.workspaceId,
        queryText: prepared.prepared.text,
        normalizedQuery: prepared.prepared.normalized,
        limit: prepared.limit,
        ...(prepared.cursor === undefined ? {} : { cursor: prepared.cursor }),
        generatedAt: clock(),
        includeAnchors: true,
      });
      if (projection.anchors === undefined) {
        throw new ValidationError("Handoff anchors were not loaded", { field: "packet" });
      }
      return fitHandoffPacket({
        recall: projection.recall,
        issuer: { actorId: ctx.actor.actorId, actorType: ctx.actor.actorType },
        recipient: { actorId: input.recipient.actorId, actorType: input.recipient.actorType },
        anchors: projection.anchors,
        decisionRationales: projection.decisionRationales,
      });
    },

    async listDecisionsPage(ctx: ActorContext, input: ListWorkspaceObjectsInput): Promise<WorkspaceObjectPage<Decision>> {
      await authorizer.assertAllowed(ctx, "workspace:read", input.workspaceId);
      const limit = clampPageLimit(input.limit, DEFAULT_CONTEXT_BUDGET.decisions);
      const statuses = decisionStatuses(input.status);
      const after = objectAfter(input.cursor, input.workspaceId, "decision");
      const page = await store.pageDecisions(input.workspaceId, {
        limit,
        ...(after === undefined ? {} : { after }),
        ...(statuses === undefined ? {} : { statuses }),
      });
      const total = await store.countDecisions(input.workspaceId, statuses);
      return finishObjectPage(
        input.workspaceId,
        await decorateDecisions(page.items),
        total,
        pageNextCursor("decision", input.workspaceId, page),
      );
    },

    async getDecisionInWorkspace(ctx: ActorContext, workspaceId: string, decisionId: string): Promise<Decision> {
      await authorizer.assertAllowed(ctx, "workspace:read", workspaceId);
      const decision = readInWorkspace(
        await store.getDecision(decisionId),
        workspaceId,
        decisionId,
        (id) => new DecisionNotFound(id),
      );
      return decorateDecision(decision);
    },

    async listFindingsPage(ctx: ActorContext, input: ListWorkspaceObjectsInput): Promise<WorkspaceObjectPage<Finding>> {
      await authorizer.assertAllowed(ctx, "workspace:read", input.workspaceId);
      rejectObjectStatus(input.status);
      const currentness = assertFindingCurrentness(input.currentness ?? "current");
      const limit = clampPageLimit(input.limit, DEFAULT_CONTEXT_BUDGET.findings);
      const after = objectAfter(input.cursor, input.workspaceId, "finding");
      const page = await store.pageFindings(input.workspaceId, {
        limit,
        currentness,
        ...(after === undefined ? {} : { after }),
      });
      const total = await store.countFindings(input.workspaceId, currentness);
      return finishObjectPage(
        input.workspaceId,
        await decorateFindings(page.items),
        total,
        pageNextCursor("finding", input.workspaceId, page),
      );
    },

    async getFindingInWorkspace(ctx: ActorContext, workspaceId: string, findingId: string): Promise<Finding> {
      await authorizer.assertAllowed(ctx, "workspace:read", workspaceId);
      const finding = readInWorkspace(
        await store.getFinding(findingId),
        workspaceId,
        findingId,
        (id) => new FindingNotFound(id),
      );
      return decorateFinding(finding);
    },

    async listTasksPage(ctx: ActorContext, input: ListWorkspaceObjectsInput): Promise<WorkspaceObjectPage<Task>> {
      await authorizer.assertAllowed(ctx, "workspace:read", input.workspaceId);
      const limit = clampPageLimit(input.limit, DEFAULT_CONTEXT_BUDGET.tasks);
      const statuses = taskStatuses(input.status);
      const after = objectAfter(input.cursor, input.workspaceId, "task");
      const page = await store.pageTasks(input.workspaceId, {
        limit,
        ...(after === undefined ? {} : { after }),
        ...(statuses === undefined ? {} : { statuses }),
      });
      const total = await store.countTasks(input.workspaceId, statuses);
      return finishObjectPage(input.workspaceId, page.items, total, pageNextCursor("task", input.workspaceId, page));
    },

    async getTaskInWorkspace(ctx: ActorContext, workspaceId: string, taskId: string): Promise<Task> {
      await authorizer.assertAllowed(ctx, "workspace:read", workspaceId);
      return readInWorkspace(await store.getTask(taskId), workspaceId, taskId, (id) => new TaskNotFound(id));
    },

    async listArtifactsPage(ctx: ActorContext, input: ListWorkspaceObjectsInput): Promise<WorkspaceObjectPage<Artifact>> {
      await authorizer.assertAllowed(ctx, "workspace:read", input.workspaceId);
      rejectObjectStatus(input.status);
      const limit = clampPageLimit(input.limit, DEFAULT_CONTEXT_BUDGET.artifacts);
      const after = objectAfter(input.cursor, input.workspaceId, "artifact");
      const page = await store.pageArtifacts(input.workspaceId, { limit, ...(after === undefined ? {} : { after }) });
      const total = await store.countObjects("artifacts", input.workspaceId);
      return finishObjectPage(input.workspaceId, page.items, total, pageNextCursor("artifact", input.workspaceId, page));
    },

    async getArtifactInWorkspace(ctx: ActorContext, workspaceId: string, artifactId: string): Promise<Artifact> {
      await authorizer.assertAllowed(ctx, "workspace:read", workspaceId);
      return readInWorkspace(await store.getArtifact(artifactId), workspaceId, artifactId, (id) => new ArtifactNotFound(id));
    },

    async getActivity(ctx: ActorContext, input: GetActivityInput): Promise<ActivityPage> {
      await authorizer.assertAllowed(ctx, "activity:read", input.workspaceId);
      if (input.limit !== undefined && (!Number.isInteger(input.limit) || input.limit < 1)) {
        throw new ValidationError("limit must be a positive integer", {
          field: "limit",
          limit: input.limit,
        });
      }
      const beforeId = resolveActivityBefore(input.workspaceId, input.before);
      if (input.limit === undefined) {
        const all = await store.listContributions(input.workspaceId);
        let remaining = all;
        if (beforeId !== undefined) {
          const index = all.findIndex((contribution) => contribution.id === beforeId);
          if (index === -1) throw unknownBefore(beforeId);
          remaining = all.slice(0, index);
        }
        return { items: remaining, total: all.length, truncated: false };
      }
      if (beforeId === undefined) {
        const window = await store.listRecentContributionWindow(input.workspaceId, input.limit);
        const nextBefore = window.hasMore ? window.items[0]?.id : undefined;
        return {
          items: window.items,
          total: window.total,
          truncated: window.hasMore,
          ...(nextBefore === undefined ? {} : { nextBefore }),
        };
      }
      const window = await store.listContributionsBefore(input.workspaceId, beforeId, input.limit);
      if (!window.found) throw unknownBefore(beforeId);
      const nextBefore = window.hasMore ? window.items[0]?.id : undefined;
      return {
        items: window.items,
        total: window.total,
        truncated: window.hasMore,
        ...(nextBefore === undefined ? {} : { nextBefore }),
      };
    },

    async createHuman(ctx: ActorContext | undefined, input: CreateHumanInput): Promise<{ human: Human; token: string }> {
      assertNonEmpty(input.displayName, "displayName");
      // Bootstrap check comes first so a blank database reports the team
      // problem from the same place whether or not humans exist yet. The
      // team must still exist; `bootstrap` creates org+team before the first
      // human so this never blocks a supported init flow.
      const isBootstrap = await store.countHumans() === 0;
      if (await store.getTeam(input.teamId) === undefined) {
        throw new TeamNotFound(input.teamId);
      }

      if (isBootstrap) {
        // Bootstrap: the first human may be created without a prior token.
      } else {
        if (ctx === undefined || ctx.actor.actorType !== "human") {
          throw new Unauthorized("A human actor on the team is required to create another human");
        }
        const acting = await store.getHuman(ctx.actor.actorId);
        if (acting === undefined) {
          throw new ActorNotFound(ctx.actor.actorId);
        }
        if (acting.teamId !== input.teamId) {
          throw new Unauthorized(
            `Human ${acting.id} belongs to team ${acting.teamId}, not ${input.teamId}`,
          );
        }
      }

      const now = clock();
      const human: Human = {
        id: idSource("human"),
        teamId: input.teamId,
        displayName: input.displayName,
        externalIdentity: input.externalIdentity,
        createdAt: now,
      };
      const actor: ActorRef = { actorId: human.id, actorType: "human" };
      let token = "";
      await store.transaction(async () => {
        await store.createHuman(human);
        token = await mintToken(actor, now);
      });
      return { human, token };
    },

    async createAgent(ctx: ActorContext, input: CreateAgentInput): Promise<{ agent: Agent; token: string }> {
      assertNonEmpty(input.name, "name");
      assertNonEmpty(input.harness, "harness");
      if (ctx.actor.actorType !== "human") {
        throw new Unauthorized("Only a human may create an agent");
      }
      const acting = await store.getHuman(ctx.actor.actorId);
      if (acting === undefined) {
        throw new ActorNotFound(ctx.actor.actorId);
      }
      if (input.humanId !== ctx.actor.actorId) {
        throw new Unauthorized("Agents must be created by their owning human");
      }
      if (await store.getTeam(input.teamId) === undefined) {
        throw new TeamNotFound(input.teamId);
      }
      if (input.teamId !== acting.teamId) {
        throw new ValidationError("Agent teamId must match the owning human's team", {
          teamId: input.teamId,
          humanTeamId: acting.teamId,
        });
      }

      const now = clock();
      const agent: Agent = {
        id: idSource("agent"),
        teamId: input.teamId,
        humanId: input.humanId,
        name: input.name,
        harness: input.harness,
        model: input.model,
        createdAt: now,
      };
      const actor: ActorRef = { actorId: agent.id, actorType: "agent" };
      let token = "";
      await store.transaction(async () => {
        await store.createAgent(agent);
        token = await mintToken(actor, now);
      });
      return { agent, token };
    },

    async issueToken(ctx: ActorContext, actor: ActorRef): Promise<{ token: string; actor: ActorRef }> {
      if (ctx.actor.actorType !== "human") {
        throw new Unauthorized("Only a human may issue an actor token");
      }
      const acting = await store.getHuman(ctx.actor.actorId);
      if (acting === undefined) {
        throw new ActorNotFound(ctx.actor.actorId);
      }
      await requireActor(actor);
      if (actor.actorType === "human") {
        if (actor.actorId !== ctx.actor.actorId) {
          throw new Unauthorized("A human may only issue a token for themselves");
        }
      } else {
        const agent = await store.getAgent(actor.actorId);
        if (agent === undefined) {
          throw new ActorNotFound(actor.actorId);
        }
        if (agent.humanId !== ctx.actor.actorId) {
          throw new Unauthorized("A human may only issue a token for an agent they own");
        }
      }
      const now = clock();
      const token = await mintToken(actor, now);
      return { token, actor };
    },

    async resolveToken(rawToken: string): Promise<ActorRef> {
      const record = await store.getActorTokenByHash(await hashTokenAsync(rawToken));
      if (record === undefined || record.revokedAt !== undefined) {
        throw new Unauthorized("Invalid or revoked token");
      }
      return record.actor;
    },

    async revokeToken(ctx: ActorContext, rawToken: string): Promise<{ revokedTokenId: string; actor: ActorRef }> {
      if (ctx.actor.actorType !== "human") {
        throw new Unauthorized("Only a human may revoke an actor token");
      }
      const acting = await store.getHuman(ctx.actor.actorId);
      if (acting === undefined) {
        throw new ActorNotFound(ctx.actor.actorId);
      }
      const record = await store.getActorTokenByHash(await hashTokenAsync(rawToken));
      if (record === undefined) {
        throw new Unauthorized("Invalid token");
      }
      // Mirror issueToken ownership: a human may revoke their own tokens or
      // tokens of agents they own, nothing else.
      if (record.actor.actorType === "human") {
        if (record.actor.actorId !== ctx.actor.actorId) {
          throw new Unauthorized("A human may only revoke a token for themselves");
        }
      } else {
        const agent = await store.getAgent(record.actor.actorId);
        if (agent === undefined) {
          throw new ActorNotFound(record.actor.actorId);
        }
        if (agent.humanId !== ctx.actor.actorId) {
          throw new Unauthorized("A human may only revoke a token for an agent they own");
        }
      }
      if (record.revokedAt !== undefined) {
        return { revokedTokenId: record.id, actor: record.actor };
      }
      const now = clock();
      await store.revokeActorToken(record.id, now);
      return { revokedTokenId: record.id, actor: record.actor };
    },

    async joinWorkspace(ctx: ActorContext, input: JoinWorkspaceInput): Promise<WorkspaceParticipant> {
      await authorizer.assertAllowed(ctx, "workspace:join", input.workspaceId);
      if (await store.getWorkspace(input.workspaceId) === undefined) {
        throw new WorkspaceNotFound(input.workspaceId);
      }
      const existing = await store.getParticipant(input.workspaceId, ctx.actor);
      if (existing !== undefined) {
        return existing;
      }
      const invite = await store.getOpenInvite(input.workspaceId, ctx.actor);
      if (invite === undefined) {
        throw new ParticipantRequired(
          `Actor ${ctx.actor.actorId} has no open invite to workspace ${input.workspaceId}`,
          { workspaceId: input.workspaceId, actorId: ctx.actor.actorId },
        );
      }
      // Joiner-supplied role is ignored; membership role comes from the invite.
      const now = clock();
      const role = invite.role;
      const participant: WorkspaceParticipant = {
        workspaceId: input.workspaceId,
        actor: ctx.actor,
        role,
        joinedAt: now,
      };
      await store.transaction(async () => {
        await store.consumeInvite(invite.id, now);
        await store.addParticipant(participant);
        await record(
          ctx,
          input.workspaceId,
          "join",
          "participant",
          ctx.actor.actorId,
          { role, inviteId: invite.id },
          now,
        );
      });
      return participant;
    },

    async inviteToWorkspace(ctx: ActorContext, input: InviteToWorkspaceInput): Promise<WorkspaceInvite> {
      await authorizer.assertAllowed(ctx, "invite:create", input.workspaceId);
      const workspace = await store.getWorkspace(input.workspaceId);
      if (workspace === undefined) {
        throw new WorkspaceNotFound(input.workspaceId);
      }
      const invitee = await requireActor(input.actor);
      // Workspaces are team-scoped: inviting a cross-team actor would leak
      // workspace context across team boundaries.
      if (invitee.teamId !== workspace.teamId) {
        throw new Unauthorized(
          `Actor ${input.actor.actorId} belongs to team ${invitee.teamId}, not ${workspace.teamId}`,
        );
      }
      if (await store.getParticipant(input.workspaceId, input.actor) !== undefined) {
        throw new Conflict(
          `Actor ${input.actor.actorId} is already a participant of workspace ${input.workspaceId}`,
        );
      }
      if (await store.getOpenInvite(input.workspaceId, input.actor) !== undefined) {
        throw new Conflict(
          `Actor ${input.actor.actorId} already has an open invite to workspace ${input.workspaceId}`,
        );
      }

      const now = clock();
      const invite: WorkspaceInvite = {
        id: idSource("invite"),
        workspaceId: input.workspaceId,
        actor: input.actor,
        role: input.role,
        invitedBy: ctx.actor,
        createdAt: now,
      };
      await store.transaction(async () => {
        await store.createInvite(invite);
        await record(
          ctx,
          input.workspaceId,
          "create",
          "invite",
          invite.id,
          {
            actorId: input.actor.actorId,
            actorType: input.actor.actorType,
            role: input.role,
          },
          now,
        );
      });
      return invite;
    },

    async registerAgentSession(ctx: ActorContext, input: RegisterAgentSessionInput): Promise<AgentSession> {
      await authorizer.assertAllowed(ctx, "session:register", input.workspaceId);
      if (ctx.actor.actorType !== "agent" || ctx.actor.actorId !== input.agentId) {
        throw new Unauthorized(
          `Actor ${ctx.actor.actorId} may not register a session for ${input.agentId}`,
        );
      }
      const agent = await store.getAgent(input.agentId);
      if (agent === undefined) {
        throw new ActorNotFound(input.agentId);
      }
      if (agent.humanId === undefined || agent.humanId.length === 0) {
        throw new ValidationError("Agent has no owning human", {
          field: "humanId",
          agentId: input.agentId,
        });
      }
      if (input.humanId !== undefined && input.humanId !== agent.humanId) {
        throw new Unauthorized(
          `Agent session humanId must be ${agent.humanId}, not ${input.humanId}`,
          { expected: agent.humanId, provided: input.humanId },
        );
      }
      // The authorizer already enforces this; repeated here so the service
      // contract does not depend on a particular policy implementation.
      if (await store.getParticipant(input.workspaceId, ctx.actor) === undefined) {
        throw new ParticipantRequired(
          `Actor ${ctx.actor.actorId} is not a participant of workspace ${input.workspaceId}`,
        );
      }

      if (!harnessesMatch(agent.harness, input.harness)) {
        throw new ValidationError("Session harness does not match the registered agent", {
          field: "harness",
        });
      }
      let taskId: string | undefined;
      if (input.taskId !== undefined) {
        const task = await store.getTask(input.taskId);
        if (task === undefined || task.workspaceId !== input.workspaceId) {
          throw new ValidationError("Task is not in this workspace", { field: "taskId" });
        }
        taskId = task.id;
      }

      const humanId = agent.humanId;
      const now = clock();
      const session: AgentSession = {
        id: idSource("agentSession"),
        agentId: input.agentId,
        humanId,
        workspaceId: input.workspaceId,
        ...(taskId === undefined ? {} : { taskId }),
        harness: input.harness,
        startedAt: now,
      };
      await store.transaction(async () => {
        await store.createAgentSession(session);
        await record(
          ctx,
          input.workspaceId,
          "register_session",
          "agent_session",
          session.id,
          {
            agentId: input.agentId,
            humanId,
            harness: input.harness,
            ...(taskId === undefined ? {} : { taskId }),
          },
          now,
        );
      });
      return session;
    },

    async reportAgentSessionRuntime(ctx, input: ReportAgentSessionRuntimeInput): Promise<AgentSessionRuntimeReport> {
      const session = await store.getAgentSession(input.sessionId);
      if (session === undefined) {
        throw new SessionNotFound(input.sessionId);
      }
      await authorizer.assertAllowed(ctx, "session:report", session.workspaceId);
      if (ctx.actor.actorType !== "agent" || ctx.actor.actorId !== session.agentId) {
        throw new Unauthorized(`Actor ${ctx.actor.actorId} may not report session ${session.id}`);
      }
      const now = clock();
      const prepared = prepareRuntimeReport(session, await store.getAgentSessionRuntime(session.id), input, now);
      if (prepared.write) {
        await store.upsertAgentSessionRuntime(prepared.report);
      }
      return prepared.report;
    },

    async listAgentSessions(ctx, input: ListAgentSessionsInput): Promise<AgentSessionListPage> {
      await authorizer.assertAllowed(ctx, "workspace:read", input.workspaceId);
      const now = clock();
      const sessions = await store.listAgentSessions(input.workspaceId);
      const taskMap = new Map<string, { title: string; status: Task["status"] }>();
      const agents = new Map<string, { name: string }>();
      const humans = new Map<string, { displayName: string }>();
      const reports = new Map<string, AgentSessionRuntimeReport>();
      const contributions = new Map<string, { count: number; newestPosition: number | null }>();
      for (const session of sessions) {
        if (session.taskId !== undefined && !taskMap.has(session.taskId)) {
          const task = await store.getTask(session.taskId);
          if (task !== undefined && task.workspaceId === input.workspaceId) {
            taskMap.set(task.id, { title: task.title, status: task.status });
          }
        }
        if (!agents.has(session.agentId)) {
          const agent = await store.getAgent(session.agentId);
          if (agent !== undefined) agents.set(agent.id, { name: agent.name });
        }
        if (!humans.has(session.humanId)) {
          const human = await store.getHuman(session.humanId);
          if (human !== undefined) humans.set(human.id, { displayName: human.displayName });
        }
        const report = await store.getAgentSessionRuntime(session.id);
        if (report !== undefined) reports.set(session.id, report);
        contributions.set(session.id, await store.countSessionContributions(input.workspaceId, session.id));
      }
      return projectAgentSessionPage({
        workspaceId: input.workspaceId,
        now,
        sessions,
        tasks: taskMap,
        agents,
        humans,
        reports,
        contributions,
        shared: new Set(await store.listActiveAgentSessionShareIds(input.workspaceId)),
        cursor: input.cursor,
        limit: input.limit,
      });
    },

    async endAgentSession(ctx: ActorContext, sessionId: string): Promise<void> {
      const session = await store.getAgentSession(sessionId);
      if (session === undefined) {
        throw new SessionNotFound(sessionId);
      }
      if (session.agentId !== ctx.actor.actorId && session.humanId !== ctx.actor.actorId) {
        throw new Unauthorized(`Actor ${ctx.actor.actorId} may not end session ${sessionId}`);
      }
      await authorizer.assertAllowed(ctx, "session:end", session.workspaceId);
      const now = clock();
      await store.transaction(async () => {
        await store.endAgentSession(sessionId, now);
        await record(ctx, session.workspaceId, "update", "agent_session", sessionId, { endedAt: now }, now);
      });
    },

    async shareAgentSession(ctx, input) {
      const session = await ownedSessionForShare(ctx, input.workspaceId, input.sessionId);
      const now = clock();
      await store.shareAgentSession({
        sessionId: session.id,
        workspaceId: session.workspaceId,
        sharedBy: ctx.actor.actorId,
        sharedAt: now,
      });
      const share = await store.getAgentSessionShare(session.id);
      return { sessionId: session.id, shared: true, sharedAt: share?.sharedAt ?? now };
    },

    async unshareAgentSession(ctx, input) {
      const session = await ownedSessionForShare(ctx, input.workspaceId, input.sessionId);
      const now = clock();
      const share = await store.getAgentSessionShare(session.id);
      const control = await store.getAgentSessionControl(session.id);
      const wasActive = isShareActive(share);
      await store.transaction(async () => {
        await store.revokeAgentSessionShare(session.id, now);
        if (!wasActive) return;
        // Section 21.3 and 21.5: unshare ends delegation, expires undelivered instructions and redacts text.
        await store.expireOpenAgentSessionInstructions(session.id, "unshared", now);
        await store.redactAllAgentSessionInstructions(session.id, now);
        if (control !== undefined && control.controllerHumanId !== undefined) {
          const version = control.version + 1;
          await store.setAgentSessionControl({
            sessionId: session.id,
            workspaceId: session.workspaceId,
            controllerHumanId: null,
            expectedVersion: control.version,
            version,
            updatedBy: ctx.actor.actorId,
            updatedAt: now,
          });
          await record(ctx, session.workspaceId, "update", "agent_session", session.id, controlContribution(undefined, version), now);
        }
      });
      return { sessionId: session.id, shared: false };
    },

    async getAgentSessionWatch(ctx, input) {
      await authorizer.assertAllowed(ctx, "workspace:read", input.workspaceId);
      const after = parseWatchAfter(input.after);
      const limit = clampWatchLimit(input.limit);
      const access = await requireVisibleSession(ctx, input.workspaceId, input.sessionId);
      const { session, shareActive } = access;
      const now = clock();
      const task = session.taskId === undefined ? undefined : await store.getTask(session.taskId);
      const settled = await settleInstructions(access, now);
      const recent = await store.listRecentAgentSessionInstructions(session.id, INSTRUCTION_RECENT_LIMIT);
      const rows = [...recent].reverse();
      const names = await namesFor([session.humanId, settled.context.effective.controllerId, ...rows.map((row) => row.senderId)]);
      const facts = {
        ...settled.context.facts,
        ownerId: session.humanId,
        ...(ctx.actor.actorType === "human" ? { viewerHumanId: ctx.actor.actorId } : {}),
      };
      return projectAgentSessionWatch({
        now,
        session,
        shared: shareActive,
        report: await store.getAgentSessionRuntime(session.id),
        taskTitle: task !== undefined && task.workspaceId === session.workspaceId ? task.title : undefined,
        agentName: (await store.getAgent(session.agentId))?.name ?? session.agentId,
        humanName: (await store.getHuman(session.humanId))?.displayName ?? session.humanId,
        contributions: await store.listSessionContributions(session.workspaceId, session.id, after, limit + 1),
        limit,
        control: projectControlView(settled.context.effective, names),
        instructions: {
          items: rows.map((row) => projectInstructionSummary(row, facts, names)),
          pending: countPending(settled.open, settled.context.facts),
        },
      });
    },

    async instructAgentSession(ctx, input) {
      await authorizer.assertAllowed(ctx, "session:instruct", input.workspaceId);
      const requestId = validateInstructionRequestId(input.requestId);
      const body = validateInstructionText(input.text);
      const expectedVersion = parseExpectedVersion(input.expectedControlVersion, "expectedControlVersion");
      const senderId = ctx.actor.actorId;
      for (let attempt = 0; attempt < INSTRUCTION_WRITE_ATTEMPTS; attempt += 1) {
        const now = clock();
        const access = await requireVisibleSession(ctx, input.workspaceId, input.sessionId);
        const session = access.session;
        // Persist derived expiry first so the caps below count only instructions that are really waiting.
        const settled = await settleInstructions(access, now);
        const context = settled.context;
        const digest = await hashTokenAsync(instructionDigestInput({ sessionId: session.id, senderId, requestId, text: body.text }));
        const existing = await store.getAgentSessionInstructionByRequest(session.id, senderId, requestId);
        if (existing !== undefined) {
          if (existing.bodyDigest !== digest) throw instructionRequestConflict();
          const names = await namesFor([session.humanId, context.effective.controllerId, existing.senderId]);
          return {
            instruction: projectInstructionReceipt(existing, context.facts, names),
            replayed: true,
            control: projectControlView(context.effective, names),
          };
        }
        if (expectedVersion !== undefined && expectedVersion !== context.effective.version) {
          throw controlVersionMismatch(context.effective.version);
        }
        if (context.effective.controllerId !== senderId) {
          const names = await namesFor([context.effective.controllerId]);
          throw notController(context.effective, names);
        }
        const report = await store.getAgentSessionRuntime(session.id);
        const watchState = deriveSessionWatchState({ endedAt: session.endedAt, report, now });
        if (!access.shareActive || watchState !== "live") throw sessionNotLive(watchState, access.shareActive);
        const recent = await store.listRecentAgentSessionInstructions(session.id, INSTRUCTION_RECENT_LIMIT);
        const sendWindowStart = addMs(now, -INSTRUCTION_SEND_INTERVAL_MS);
        for (const row of recent) {
          if (row.senderId === senderId && row.createdAt > sendWindowStart) throw sendTooSoon();
        }
        const newest = recent[0];
        if (newest !== undefined && newest.seq >= INSTRUCTION_STORED_MAX) throw instructionLimit("stored_limit");
        if (countPending(settled.open, context.facts) >= INSTRUCTION_PENDING_MAX) throw instructionLimit("pending_limit");
        // v1: the effective controller is the owner (accepted at once) or the delegate (auto-accepted).
        const fromOwner = senderId === session.humanId;
        let row: AgentSessionInstruction;
        try {
          row = await store.insertAgentSessionInstruction({
            id: idSource("agentSessionInstruction"),
            sessionId: session.id,
            workspaceId: session.workspaceId,
            senderId,
            controlVersion: context.effective.version,
            requestId,
            bodyDigest: digest,
            text: body.text,
            textBytes: body.bytes,
            status: "accepted",
            statusReason: fromOwner ? "owner_instruction" : "auto_accepted",
            createdAt: now,
            expiresAt: addMs(now, INSTRUCTION_ACCEPTED_TTL_MS),
            decidedAt: now,
            decidedBy: fromOwner ? senderId : undefined,
            guards: { now, sendWindowStart, maxStored: INSTRUCTION_STORED_MAX, maxPending: INSTRUCTION_PENDING_MAX },
          });
        } catch (error) {
          // Lost a race (hand-off, unshare, cap, interval) or a concurrent duplicate: re-evaluate from the top.
          if (isLostInstructionRace(error)) continue;
          throw error;
        }
        const names = await namesFor([session.humanId, context.effective.controllerId, senderId]);
        return {
          instruction: projectInstructionReceipt(row, context.facts, names),
          replayed: false,
          control: projectControlView(context.effective, names),
        };
      }
      throw sessionBusy();
    },

    async decideAgentSessionInstruction(ctx, input) {
      await authorizer.assertAllowed(ctx, "session:control", input.workspaceId);
      const decision = parseInstructionDecision(input.decision);
      for (let attempt = 0; attempt < INSTRUCTION_WRITE_ATTEMPTS; attempt += 1) {
        const now = clock();
        const access = await requireOwnerAccess(ctx, input.workspaceId, input.sessionId);
        const settled = await settleInstructions(access, now);
        const stored = await store.getAgentSessionInstruction(input.instructionId);
        if (stored === undefined || stored.sessionId !== access.session.id) {
          throw new Conflict("No such instruction for this session", { reason: "instruction_not_found" });
        }
        const derived = deriveInstruction(stored, settled.context.facts);
        const outcome = decisionOutcome(derived.status, decision);
        if (outcome === "conflict") {
          throw new Conflict(`The instruction is already ${derived.status}`, {
            reason: derived.status === "expired" ? "instruction_expired" : "instruction_final",
            status: derived.status,
          });
        }
        if (outcome === "apply") {
          const applied = await store.decideAgentSessionInstruction({
            id: stored.id,
            decision,
            decidedBy: ctx.actor.actorId,
            now,
            acceptedExpiresAt: addMs(now, INSTRUCTION_ACCEPTED_TTL_MS),
          });
          if (!applied) continue;
        }
        const fresh = await store.getAgentSessionInstruction(stored.id);
        if (fresh === undefined) continue;
        const names = await namesFor([access.session.humanId, settled.context.effective.controllerId, fresh.senderId]);
        const facts = { ...settled.context.facts, ownerId: access.session.humanId, viewerHumanId: ctx.actor.actorId };
        return {
          instruction: projectInstructionDetail(fresh, facts, names),
          control: projectControlView(settled.context.effective, names),
        };
      }
      throw sessionBusy();
    },

    async grantAgentSessionControl(ctx, input) {
      await authorizer.assertAllowed(ctx, "session:control", input.workspaceId);
      if (typeof input.controllerHumanId !== "string" || input.controllerHumanId.trim().length === 0) {
        throw new ValidationError("controllerHumanId is required", { field: "controllerHumanId" });
      }
      const expectedVersion = parseExpectedVersion(input.expectedVersion, "expectedVersion");
      return await changeControl(ctx, input.workspaceId, input.sessionId, input.controllerHumanId, expectedVersion);
    },

    async revokeAgentSessionControl(ctx, input) {
      await authorizer.assertAllowed(ctx, "session:control", input.workspaceId);
      return await changeControl(ctx, input.workspaceId, input.sessionId, undefined, undefined);
    },

    async listAgentSessionInstructions(ctx, input) {
      await authorizer.assertAllowed(ctx, "workspace:read", input.workspaceId);
      const afterSeq = parseInstructionAfterSeq(input.afterSeq);
      const limit = clampInstructionLimit(input.limit);
      const access = await requireVisibleSession(ctx, input.workspaceId, input.sessionId);
      const settled = await settleInstructions(access, clock());
      const rows = await store.listAgentSessionInstructions(access.session.id, afterSeq, limit + 1);
      const page = rows.slice(0, limit);
      const last = page[page.length - 1];
      const names = await namesFor([access.session.humanId, settled.context.effective.controllerId, ...page.map((row) => row.senderId)]);
      const facts = {
        ...settled.context.facts,
        ownerId: access.session.humanId,
        ...(ctx.actor.actorType === "human" ? { viewerHumanId: ctx.actor.actorId } : {}),
      };
      return {
        items: page.map((row) => projectInstructionDetail(row, facts, names)),
        nextAfterSeq: rows.length > limit && last !== undefined ? last.seq : null,
      };
    },

    async takeAgentSessionInstructions(ctx, workspaceId) {
      if (ctx.actor.actorType !== "agent" || ctx.agentSessionId === undefined) return [];
      const allowed = await authorizer.canAct(ctx, "workspace:read", workspaceId);
      if (!allowed) return [];
      const session = await store.getAgentSession(ctx.agentSessionId);
      if (session === undefined || session.workspaceId !== workspaceId) return [];
      if (session.agentId !== ctx.actor.actorId || session.endedAt !== undefined) return [];
      const share = await store.getAgentSessionShare(session.id);
      const now = clock();
      const settled = await settleInstructions({ session, share, shareActive: isShareActive(share), isOwner: false }, now);
      const ready = deliverableInstructions(settled.open, settled.context.facts);
      if (ready.length === 0) return [];
      const delivered = await store.deliverAgentSessionInstructions(ready.map((row) => row.id), now);
      const names = await namesFor(delivered.map((row) => row.senderId));
      return delivered.map((row) => projectInstructionMessage(row, names));
    },


    async createGoal(ctx: ActorContext, input: CreateGoalInput): Promise<Goal> {
      await authorizer.assertAllowed(ctx, "goal:create", input.workspaceId);
      await requireAgentSession(ctx);
      assertNonEmpty(input.title, "Goal title");
      const existing = await store.getGoalForWorkspace(input.workspaceId);
      if (existing?.status === "active") {
        throw new Conflict("Workspace already has an active goal", {
          workspaceId: input.workspaceId,
          goalId: existing.id,
        });
      }
      const now = clock();
      const goal: Goal = {
        ...provenance(ctx, now),
        id: idSource("goal"),
        workspaceId: input.workspaceId,
        title: input.title,
        description: input.description,
        status: "active",
        updatedAt: now,
      };
      await store.transaction(async () => {
        await store.createGoal(goal);
        await record(ctx, input.workspaceId, "create", "goal", goal.id, { title: goal.title }, now);
      });
      return goal;
    },

    async updateGoal(ctx: ActorContext, input: UpdateGoalInput): Promise<Goal> {
      const goal = await store.getGoal(input.goalId);
      if (goal === undefined) {
        throw new GoalNotFound(input.goalId);
      }
      await authorizer.assertAllowed(ctx, "goal:update", goal.workspaceId);
      await requireAgentSession(ctx);

      const hasFields =
        input.title !== undefined || input.description !== undefined || input.status !== undefined;
      if (!hasFields) {
        return goal;
      }
      if (input.title !== undefined) {
        assertNonEmpty(input.title, "Goal title");
      }
      // Reactivating an old goal while another goal is active would leave
      // two active goals; creation already rejects that with Conflict.
      if (input.status === "active" && goal.status !== "active") {
        const current = await store.getGoalForWorkspace(goal.workspaceId);
        if (current !== undefined && current.id !== goal.id && current.status === "active") {
          throw new Conflict("Workspace already has an active goal", {
            workspaceId: goal.workspaceId,
            goalId: current.id,
          });
        }
      }

      const now = clock();
      const patch: GoalPatch = { updatedAt: now };
      const payload: Record<string, unknown> = {};
      if (input.title !== undefined) {
        patch.title = input.title;
        payload.title = input.title;
      }
      if (input.description !== undefined) {
        patch.description = input.description;
        payload.description = input.description;
      }
      if (input.status !== undefined) {
        patch.status = input.status;
        payload.status = input.status;
      }

      const onBehalfOf = await behalfOf(ctx, goal.workspaceId);
      await store.transaction(async () => {
        await store.updateGoal(input.goalId, patch);
        const contributionId = await record(ctx, goal.workspaceId, "update", "goal", input.goalId, payload, now);
        if (input.status !== undefined) {
          await writeOutbox(ctx, {
            mutation: { kind: "goal.updated", from: goal.status, to: input.status },
            occurredAt: now,
            workspaceId: goal.workspaceId,
            subjectType: "goal",
            subjectId: input.goalId,
            summary: patch.title ?? goal.title,
            data: {
              title: patch.title ?? goal.title,
              status: input.status,
              previousStatus: goal.status,
            },
            contributionId,
            ...(onBehalfOf !== undefined ? { onBehalfOf } : {}),
          });
        }
      });
      const updated = await store.getGoal(input.goalId);
      if (updated === undefined) {
        throw new GoalNotFound(input.goalId);
      }
      return updated;
    },

    async addFinding(ctx: ActorContext, input: AddFindingInput): Promise<Finding> {
      await authorizer.assertAllowed(ctx, "finding:create", input.workspaceId);
      await requireAgentSession(ctx);
      assertNonEmpty(input.summary, "Finding summary");
      if (input.sourceArtifactId !== undefined) {
        const artifact = await store.getArtifact(input.sourceArtifactId);
        if (artifact === undefined) {
          throw new ArtifactNotFound(input.sourceArtifactId);
        }
        if (artifact.workspaceId !== input.workspaceId) {
          throw new CrossWorkspaceReference(
            `Artifact ${input.sourceArtifactId} belongs to workspace ${artifact.workspaceId}, not ${input.workspaceId}`,
          );
        }
      }
      const now = clock();
      const finding: Finding = {
        ...provenance(ctx, now),
        id: idSource("finding"),
        workspaceId: input.workspaceId,
        summary: input.summary,
        detail: input.detail,
        confidence: input.confidence,
        sourceArtifactId: input.sourceArtifactId,
        currentness: "current",
      };
      const onBehalfOf = await behalfOf(ctx, input.workspaceId);
      await store.transaction(async () => {
        await store.createFinding(finding);
        const contributionId = await record(
          ctx,
          input.workspaceId,
          "create",
          "finding",
          finding.id,
          { summary: finding.summary },
          now,
        );
        await writeOutbox(ctx, {
          mutation: { kind: "finding.created" },
          occurredAt: now,
          workspaceId: input.workspaceId,
          subjectType: "finding",
          subjectId: finding.id,
          summary: finding.summary,
          data: {
            summary: finding.summary,
            detail: finding.detail,
            confidence: finding.confidence,
            sourceArtifactId: finding.sourceArtifactId,
          },
          contributionId,
          ...(onBehalfOf !== undefined ? { onBehalfOf } : {}),
        });
      });
      return finding;
    },

    correctFinding(ctx, input) {
      return corrections.correctFinding(ctx, input);
    },

    withdrawFinding(ctx, input) {
      return corrections.withdrawFinding(ctx, input);
    },

    citeFindingEvidence(ctx, input) {
      return corrections.citeFindingEvidence(ctx, input);
    },

    removeFindingEvidence(ctx, input) {
      return corrections.removeFindingEvidence(ctx, input);
    },

    addDecision(ctx, input) {
      return corrections.addDecision(ctx, input);
    },

    acceptDecision(ctx, decisionId, options) {
      return corrections.acceptDecision(ctx, decisionId, options);
    },

    retireDecision(ctx, input) {
      return corrections.retireDecision(ctx, input);
    },

    citeDecisionBasis(ctx, input) {
      return corrections.citeDecisionBasis(ctx, input);
    },

    removeDecisionBasis(ctx, input) {
      return corrections.removeDecisionBasis(ctx, input);
    },

    async createTask(ctx: ActorContext, input: CreateTaskInput): Promise<Task> {
      await authorizer.assertAllowed(ctx, "task:create", input.workspaceId);
      await requireAgentSession(ctx);
      assertNonEmpty(input.title, "Task title");
      if (input.assignee !== undefined) {
        await requireAssigneeInWorkspace(input.workspaceId, input.assignee);
      }
      const now = clock();
      const task: Task = {
        ...provenance(ctx, now),
        id: idSource("task"),
        workspaceId: input.workspaceId,
        title: input.title,
        description: input.description,
        status: "open",
        assignee: input.assignee,
        updatedAt: now,
      };
      await store.transaction(async () => {
        await store.createTask(task);
        await record(ctx, input.workspaceId, "create", "task", task.id, { title: task.title }, now);
      });
      return task;
    },

    async updateTask(ctx: ActorContext, input: UpdateTaskInput): Promise<Task> {
      const task = await store.getTask(input.taskId);
      if (task === undefined) {
        throw new TaskNotFound(input.taskId);
      }
      await authorizer.assertAllowed(ctx, "task:update", task.workspaceId);
      await requireAgentSession(ctx);

      const hasFields =
        input.status !== undefined ||
        input.title !== undefined ||
        input.description !== undefined ||
        input.assignee !== undefined;
      if (!hasFields) {
        return task;
      }

      if (input.status !== undefined && input.status !== task.status) {
        assertTaskTransition(task.status, input.status);
      }
      if (input.assignee !== undefined && input.assignee !== null) {
        await requireAssigneeInWorkspace(task.workspaceId, input.assignee);
      }

      const now = clock();
      const patch: TaskPatch = { updatedAt: now };
      const payload: Record<string, unknown> = {};
      if (input.title !== undefined) {
        patch.title = input.title;
        payload.title = input.title;
      }
      if (input.description !== undefined) {
        patch.description = input.description;
        payload.description = input.description;
      }
      if (input.status !== undefined) {
        patch.status = input.status;
        payload.status = input.status;
      }
      if (input.assignee !== undefined) {
        patch.assignee = input.assignee;
        payload.assignee = input.assignee;
      }

      const onBehalfOf = await behalfOf(ctx, task.workspaceId);
      await store.transaction(async () => {
        await store.updateTask(input.taskId, patch);
        const contributionId = await record(ctx, task.workspaceId, "update", "task", input.taskId, payload, now);
        if (input.status !== undefined) {
          await writeOutbox(ctx, {
            mutation: { kind: "task.updated", from: task.status, to: input.status },
            occurredAt: now,
            workspaceId: task.workspaceId,
            subjectType: "task",
            subjectId: input.taskId,
            summary: patch.title ?? task.title,
            data: {
              title: patch.title ?? task.title,
              status: input.status,
              previousStatus: task.status,
            },
            contributionId,
            ...(onBehalfOf !== undefined ? { onBehalfOf } : {}),
          });
        }
      });
      const updated = await store.getTask(input.taskId);
      if (updated === undefined) {
        throw new TaskNotFound(input.taskId);
      }
      return updated;
    },

    async addArtifact(ctx: ActorContext, input: AddArtifactInput): Promise<Artifact> {
      await authorizer.assertAllowed(ctx, "artifact:attach", input.workspaceId);
      await requireAgentSession(ctx);
      assertNonEmpty(input.title, "Artifact title");
      const uriOrPath = normalizeArtifactUri(input.uriOrPath);
      const now = clock();
      const artifact: Artifact = {
        ...provenance(ctx, now),
        id: idSource("artifact"),
        workspaceId: input.workspaceId,
        type: input.type,
        title: input.title,
        uriOrPath,
        metadata: input.metadata,
      };
      const onBehalfOf = await behalfOf(ctx, input.workspaceId);
      await store.transaction(async () => {
        await store.createArtifact(artifact);
        const contributionId = await record(
          ctx,
          input.workspaceId,
          "create",
          "artifact",
          artifact.id,
          { title: artifact.title, type: artifact.type },
          now,
        );
        await writeOutbox(ctx, {
          mutation: { kind: "artifact.created" },
          occurredAt: now,
          workspaceId: input.workspaceId,
          subjectType: "artifact",
          subjectId: artifact.id,
          summary: artifact.title,
          data: { title: artifact.title, type: artifact.type, uriOrPath: artifact.uriOrPath },
          contributionId,
          ...(onBehalfOf !== undefined ? { onBehalfOf } : {}),
        });
      });
      return artifact;
    },

    async sendMessage(ctx: ActorContext, input: SendWorkspaceMessageInput): Promise<WorkspaceMessageView> {
      await authorizer.assertAllowed(ctx, "message:create", input.workspaceId);
      await requireAgentSession(ctx);
      assertMessageRequestId(input.requestId);
      assertMessageText(input.text);
      const references = validateMessageReferences(input.references);
      const now = clock();
      const resolved: Array<{ kind: MessageReferenceKind; refId: string; title?: string }> = [];
      for (const reference of references) {
        resolved.push(await requireMessageReferenceRecord(input.workspaceId, reference));
      }

      const replayOrConflict = async (existing: WorkspaceMessage): Promise<WorkspaceMessageView> => {
        if (existing.text !== input.text) {
          throw new Conflict("A message with this requestId was already sent with different text", {
            field: "requestId",
            requestId: input.requestId,
          });
        }
        return workspaceMessageView(existing);
      };

      // Fast replay path: the same (workspace, author, requestId) with the same
      // text returns the stored message unchanged. The transaction's catch
      // covers the race where a concurrent send won the request index (in D1
      // the buffered batch fails at commit, so the catch wraps the whole
      // transaction).
      const existing = await store.getWorkspaceMessageByRequest(input.workspaceId, ctx.actor.actorId, input.requestId);
      if (existing !== undefined) {
        return replayOrConflict(existing);
      }

      const message: WorkspaceMessage = {
        ...provenance(ctx, now),
        id: idSource("workspaceMessage"),
        workspaceId: input.workspaceId,
        text: input.text,
        requestId: input.requestId,
      };
      try {
        await store.transaction(async () => {
          await store.createWorkspaceMessage(message);
          for (let index = 0; index < resolved.length; index += 1) {
            const reference = resolved[index];
            if (reference === undefined) continue;
            await store.insertWorkspaceMessageReference({
              id: `${message.id}_ref${index + 1}`,
              messageId: message.id,
              kind: reference.kind,
              refId: reference.refId,
              ...(reference.title !== undefined ? { title: reference.title } : {}),
              createdAt: now,
            });
          }
        });
      } catch (error) {
        if (!isMessageRequestConflict(error)) throw error;
        const winner = await store.getWorkspaceMessageByRequest(input.workspaceId, ctx.actor.actorId, input.requestId);
        if (winner === undefined) throw error;
        return replayOrConflict(winner);
      }
      return workspaceMessageView(message);
    },

    async listMessagesPage(ctx: ActorContext, input: ListWorkspaceMessagesInput): Promise<WorkspaceMessagePage> {
      await authorizer.assertAllowed(ctx, "workspace:read", input.workspaceId);
      const limit = clampPageLimit(input.limit, DEFAULT_MESSAGE_PAGE_SIZE);
      let before: { createdAt: string; id: string } | undefined;
      if (input.before !== undefined) {
        const anchor = await store.getWorkspaceMessage(input.before);
        if (anchor === undefined || anchor.workspaceId !== input.workspaceId) {
          throw unknownMessageBefore(input.before);
        }
        before = { createdAt: anchor.createdAt, id: input.before };
      }
      const page = await store.pageWorkspaceMessages(input.workspaceId, {
        limit,
        ...(before === undefined ? {} : { before }),
      });
      const total = await store.countWorkspaceMessages(input.workspaceId);
      const items = [];
      for (const message of page.items) {
        items.push(await workspaceMessageView(message));
      }
      const oldest = page.items[0]?.id;
      return {
        schemaVersion: 1,
        workspaceId: input.workspaceId,
        items,
        total,
        returned: items.length,
        truncated: page.olderExist,
        olderExist: page.olderExist,
        ...(page.olderExist && oldest !== undefined ? { nextBefore: oldest } : {}),
      };
    },

    async propose_action(ctx, input) {
      return actionProposals.propose_action(ctx, input);
    },

    async review_action(ctx, input) {
      return actionProposals.review_action(ctx, input);
    },

    async cancel_action(ctx, input) {
      return actionProposals.cancel_action(ctx, input);
    },

    async reserve_action_execution(ctx, input) {
      return actionProposals.reserve_action_execution(ctx, input);
    },

    async record_action_outcome(ctx, input) {
      return actionProposals.record_action_outcome(ctx, input);
    },

    async get_action_proposal(ctx, input) {
      return actionProposals.get_action_proposal(ctx, input);
    },

    async list_action_proposals(ctx, input) {
      return actionProposals.list_action_proposals(ctx, input);
    },

    async list_action_receipts(ctx, input) {
      return actionProposals.list_action_receipts(ctx, input);
    },

    close(): void {
      void store.close();
    },
  };
}
