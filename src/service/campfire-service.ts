/**
 * Campfire application service.
 *
 * Orchestrates authorization, domain rules, and persistence. Every meaningful
 * mutation writes exactly one append-only contribution in the same transaction
 * as the object write so provenance cannot be lost or separated from the state
 * it explains (AGENTS.md invariant 5). Storage details stay behind
 * `CampfireStore` (AGENTS.md invariant 7).
 */
import type { AttentionAuthority, AttentionCatchUp, AttentionResult, GetWorkspaceAttentionInput } from "../domain/attention.js";
import {
  assembleAttentionCatchUp,
  notRequestedCatchUp,
  planAttentionCatchUp,
  type SinceCursor,
} from "../domain/attention-catchup.js";
import { assertAttentionSnapshotFresh, attentionFromSnapshot, prepareAttentionRequest, snapshotTip } from "./attention-read.js";
import { MEMORY_HEALTH_REASONS, validateMemoryHealthInput } from "../domain/memory-health.js";
import type { ActorContext, Authorizer } from "./authorization.js";
import { loadAnyProfile, rememberDeviceAgent } from "../bootstrap/profile.js";
import {
  assertLocalDeviceProfile,
  canonicalHarness,
  harnessesMatch,
  prepareObservedRuntimeReport,
  prepareRuntimeReport,
  SESSION_TITLE_MAX,
  type AgentSessionRuntimeReport,
  type DeviceObservedState,
} from "../domain/session-runtime.js";
import { projectAgentSessionPage } from "./session-list.js";
import { projectAgentSessionWatch } from "./session-watch.js";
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
} from "./needs-you-read.js";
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
} from "./session-instruction.js";
import type { AgentSessionControlResult } from "./service.js";

import { ENROLLMENT_HARNESSES, ENROLLMENT_INVITATION_TTL_MS, MAX_ACTIVE_ENROLLMENT_INVITATIONS, normalizeListEnrollmentInvitationsInput, type EnrollmentInvitationList, buildEnrollmentPlan, buildEnrollmentPreview, buildOwnedAgentPlan, declineReceipt, invitationPreviewStatus, invitationLifecycleStatus, invitationView, normalizeEnrollOwnedAgentInput, normalizeEnrollmentCapabilityLookup, normalizeInvitationLookup, normalizeIssueEnrollmentInput, normalizeRedeemEnrollmentInput, revocationReceipt, type EnrollmentDeclineReceipt, type EnrollmentInvitation, type EnrollmentInvitationPreview, type EnrollmentReceipt, type OwnedAgentEnrollmentRecord, type OwnedAgentReceipt } from "../domain/enrollment.js";
import { createSimpleAuthorizer } from "./simple-authorizer.js";
import { assembleWorkspaceContext } from "./context-assembly.js";
import { createCorrectionActions } from "./correction-actions.js";
import { createActionProposalActions } from "./action-proposal-actions.js";
import { attachCitations, attachEvidence } from "./correction-read.js";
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
  type ActionProposalPage,
  type ActionProposalView,
  type ActionReceiptPage,
  type AddArtifactInput,
  type AddDecisionInput,
  type AddFindingInput,
  type AttentionItem,
  type AttentionReason,
  type CampfireService,
  type CancelActionInput,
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
  type ProjectHandoffPacketInput,
  type RecallWorkspaceInput,
  type InviteToWorkspaceInput,
  type JoinWorkspaceInput,
  type ListActionProposalsInput,
  type ListActionReceiptsInput,
  type ListWorkspaceMessagesInput,
  type ListWorkspaceObjectsInput,
  type ParticipantView,
  type ProposeActionInput,
  type ReadinessStatus,
  type RecordActionOutcomeInput,
  type RecordHistoryPage,
  type EnsureDeviceWorkspaceResult,
  type AttachDeviceSessionInput,
  type AttachDeviceSessionResult,
  type ObserveDeviceSessionInput,
  type ObserveDeviceSessionResult,
  type RegisterAgentSessionInput,
  type ReserveActionInput,
  type ReviewActionInput,
  type SendWorkspaceMessageInput,
  type SinceProjection,
  type SuggestedNextAction,
  type UpdateGoalInput,
  type UpdateTaskInput,
  type UpdateWorkspaceInput,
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
} from "./service.js";
import type {
  ActorRef,
  Agent,
  AgentSession,
  Artifact,
  Contribution,
  ContributionAction,
  ContributionObjectType,
  Decision,
  DecisionStatus,
  Finding,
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
import { generateRawToken, hashToken } from "./tokens.js";
import {
  readOptionalIdentifier,
  workspaceCreateBody,
  workspaceCreateDisagreement,
  workspaceCreateRequestConflict,
} from "./workspace-create.js";
import { isWorkspaceCreateRequestConflict } from "../store/workspace-create-request-schema.js";
import { isWorkspaceCreateSessionClaimConflict } from "../store/workspace-create-session-claim-schema.js";
import type { WorkspaceCreateRequest } from "../store/store.js";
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
} from "../domain/recall.js";
import { projectRecall } from "./recall-read.js";
import { memoryHealthFromSnapshot, type GetMemoryHealthInput } from "./memory-health-read.js";
import { normalizeArtifactUri } from "../domain/artifacts.js";
import { assertTaskTransition, assertWorkspaceTransition } from "../domain/lifecycle.js";
import { assertFindingCurrentness } from "../store/context-queries.js";
import { isMessageRequestConflict } from "../store/conversation-records.js";
import type { CampfireStore, GoalPatch, TaskPatch } from "../store/store.js";
import type { QualifyingMutation } from "../domain/event-qualify.js";
import type { DomainEventSubjectType } from "../domain/events.js";
import { bridgeFromEnv, definedData, planOutbox, resolveOnBehalfOf } from "./outbox.js";

export interface CampfireServiceOptions {
  store: CampfireStore;
  idSource?: IdSource;
  clock?: () => string;
  /** Operator webhook env. Defaults to process.env. A bad bridge does not fail the mutation. */
  webhookEnv?: Record<string, string | undefined>;
  /**
   * Active profile for the local device mirror. Defaults to the on-disk profile.
   * mode "remote" is rejected before any device workspace or session write.
   */
  deviceProfile?: () => { mode?: string } | undefined;
  /**
   * Receives the credential of an agent the device mirror just enrolled, after
   * the enrollment committed. Defaults to the local operator credential file.
   * The token is never returned to the caller of observeDeviceSession.
   */
  rememberDeviceAgent?: (agent: { id: string; name: string; harness: string; humanId: string }, token: string) => void;
}

function assertNonEmpty(value: string, field: string): void {
  if (value.trim().length === 0) {
    throw new ValidationError(`${field} must not be empty`, { field });
  }
}

const DEVICE_WORKSPACE_NAME = "This Mac" as const;
const DEVICE_EXTERNAL_KEY_MAX = 512;
const DEVICE_TEXT_CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const DEVICE_HARNESS_NAMES: Record<string, string> = {
  codex: "Codex",
  "claude-code": "Claude Code",
  opencode: "OpenCode",
  grok: "Grok",
};

function requireObservedTitle(value: string): string {
  if (value.trim().length === 0 || value.length > SESSION_TITLE_MAX || DEVICE_TEXT_CONTROL_RE.test(value)) {
    throw new ValidationError("Device session title must be 1 to 240 characters without control characters", {
      field: "title",
    });
  }
  return value;
}

function requireObservedState(value: string): DeviceObservedState {
  if (value !== "running" && value !== "idle" && value !== "exited") {
    throw new ValidationError("Device session state must be running, idle, or exited", { field: "state" });
  }
  return value;
}

function requireExternalKey(value: string): string {
  if (value.trim().length === 0 || value.length > DEVICE_EXTERNAL_KEY_MAX || DEVICE_TEXT_CONTROL_RE.test(value)) {
    throw new ValidationError("Device session externalKey is required", { field: "externalKey" });
  }
  return value;
}

function requireFolderName(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  if (
    value.includes("/") ||
    value.includes("\\") ||
    value.trim().length === 0 ||
    value.length > SESSION_TITLE_MAX ||
    DEVICE_TEXT_CONTROL_RE.test(value)
  ) {
    throw new ValidationError("folderName must be a single path component", { field: "folderName" });
  }
  return value;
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

function commitWorkspace(
  store: CampfireStore,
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
  ) => void,
  request?: WorkspaceCreateRequest,
): void {
  store.transaction(() => {
    store.createWorkspace(workspace);
    store.addParticipant({ workspaceId: workspace.id, actor: ctx.actor, role: "owner", joinedAt: now });
    write(ctx, workspace.id, "create", "workspace", workspace.id, { name: workspace.name }, now);
    write(ctx, workspace.id, "join", "participant", ctx.actor.actorId, { role: "owner" }, now);
    // The Viewer is opened as the owning human. An agent-created workspace
    // is visible to that human without a second invite. This does not give
    // the agent the human's other workspaces.
    if (humanId !== undefined) {
      store.addParticipant({
        workspaceId: workspace.id,
        actor: { actorId: humanId, actorType: "human" },
        role: "owner",
        joinedAt: now,
      });
      write(ctx, workspace.id, "join", "participant", humanId, { role: "owner" }, now);
    }
    if (request !== undefined) store.insertWorkspaceCreateRequest(request);
  });
}

function requireReplayWorkspace(
  store: CampfireStore,
  workspaceId: string,
  actor: ActorRef,
  humanId: string | undefined,
): Workspace {
  const workspace = store.getWorkspace(workspaceId);
  if (workspace === undefined) throw new WorkspaceNotFound(workspaceId);
  if (store.getParticipant(workspaceId, actor) === undefined) {
    throw new ParticipantRequired(`Actor ${actor.actorId} is not a participant of workspace ${workspaceId}`);
  }
  if (workspace.status !== "active") {
    throw new ValidationError("Workspace is not active", { workspaceId, status: workspace.status });
  }
  if (humanId !== undefined && store.getParticipant(workspaceId, { actorId: humanId, actorType: "human" }) === undefined) {
    throw new ParticipantRequired(`Owning human ${humanId} is not a participant of workspace ${workspaceId}`);
  }
  return workspace;
}

function rememberWorkspaceCreateRequest(
  store: CampfireStore,
  actor: ActorRef,
  requestId: string,
  digest: string,
  workspaceId: string,
  now: string,
  workspaceDigest: string,
): void {
  if (digest !== workspaceDigest) throw workspaceCreateDisagreement();
  const existing = store.getWorkspaceCreateRequest(actor, requestId);
  if (existing !== undefined) {
    if (existing.workspaceId !== workspaceId || existing.bodyDigest !== digest) throw workspaceCreateDisagreement();
    return;
  }
  try {
    store.insertWorkspaceCreateRequest({ actor, requestId, bodyDigest: digest, workspaceId, createdAt: now });
  } catch (error) {
    if (!isWorkspaceCreateRequestConflict(error)) throw error;
    const winner = store.getWorkspaceCreateRequest(actor, requestId);
    if (winner === undefined || winner.workspaceId !== workspaceId || winner.bodyDigest !== digest) {
      throw workspaceCreateDisagreement();
    }
  }
}

export function createCampfireService(options: CampfireServiceOptions): CampfireService {
  const store = options.store;
  const idSource: IdSource = options.idSource ?? ((kind) => createId(kind));
  const clock: () => string = options.clock ?? nowIso;
  const authorizer: Authorizer = createSimpleAuthorizer(store);
  const webhookEnv = options.webhookEnv ?? process.env;
  const readDeviceProfile = options.deviceProfile ?? loadAnyProfile;
  const saveDeviceAgent = options.rememberDeviceAgent ?? rememberDeviceAgent;

  function assertEnrollmentOwner(ctx: ActorContext, workspaceId: string): Workspace {
    authorizer.assertAllowed(ctx, "workspace:read", workspaceId);
    const workspace = store.getWorkspace(workspaceId);
    if (ctx.actor.actorType !== "human" || store.getParticipant(workspaceId, ctx.actor)?.role !== "owner" || workspace === undefined) {
      throw new Unauthorized("Only a human workspace owner may administer enrollment invitations", { recoveryCode: "owner_required" });
    }
    return workspace;
  }

  function assertInvitationUsable(invitation: EnrollmentInvitation | undefined, invitationId: string, now: string): EnrollmentInvitation {
    if (invitation === undefined || invitation.id !== invitationId || invitation.revokedAt !== undefined || invitation.expiresAt <= now) {
      throw new Unauthorized("Invalid enrollment invitation", { recoveryCode: "invalid_enrollment_invitation" });
    }
    const workspace = store.getWorkspace(invitation.workspaceId);
    const issuer = store.getHuman(invitation.issuedByHumanId);
    const participant = store.getParticipant(invitation.workspaceId, { actorId: invitation.issuedByHumanId, actorType: "human" });
    if (workspace?.status !== "active" || workspace.teamId !== invitation.teamId || issuer?.teamId !== invitation.teamId || participant?.role !== "owner") {
      throw new Unauthorized("Invalid enrollment invitation", { recoveryCode: "invalid_enrollment_invitation" });
    }
    return invitation;
  }

  function enrollmentOwnerStillValid(invitation: EnrollmentInvitation): boolean {
    const workspace = store.getWorkspace(invitation.workspaceId);
    const issuer = store.getHuman(invitation.issuedByHumanId);
    const participant = store.getParticipant(invitation.workspaceId, { actorId: invitation.issuedByHumanId, actorType: "human" });
    return workspace?.status === "active" && workspace.teamId === invitation.teamId && issuer?.teamId === invitation.teamId && participant?.role === "owner";
  }

  function loadInvitationCapability(secret: string, rawInput: unknown): { invitation: EnrollmentInvitation; secretHash: string } {
    const input = normalizeEnrollmentCapabilityLookup(rawInput);
    if (typeof secret !== "string" || !/^cfe_[a-f0-9]{32}$/.test(secret)) {
      throw new Unauthorized("Invalid enrollment invitation", { recoveryCode: "invalid_enrollment_invitation" });
    }
    const secretHash = hashToken(secret);
    const invitation = store.getEnrollmentInvitationByHash(secretHash);
    const workspace = invitation === undefined ? undefined : store.getWorkspace(invitation.workspaceId);
    const issuer = invitation === undefined ? undefined : store.getHuman(invitation.issuedByHumanId);
    if (invitation === undefined || invitation.id !== input.invitationId || workspace === undefined || issuer === undefined || workspace.name.trim().length === 0 || issuer.displayName.trim().length === 0) {
      throw new Unauthorized("Invalid enrollment invitation", { recoveryCode: "invalid_enrollment_invitation" });
    }
    return { invitation, secretHash };
  }

  function describeInvitation(invitation: EnrollmentInvitation): EnrollmentInvitationPreview {
    const workspace = store.getWorkspace(invitation.workspaceId);
    const issuer = store.getHuman(invitation.issuedByHumanId);
    if (workspace === undefined || issuer === undefined) {
      throw new Unauthorized("Invalid enrollment invitation", { recoveryCode: "invalid_enrollment_invitation" });
    }
    return buildEnrollmentPreview({
      invitation,
      workspaceName: workspace.name,
      inviterName: issuer.displayName,
      now: clock(),
      ownerStillValid: enrollmentOwnerStillValid(invitation),
    });
  }

  function replayEnrollment(invitation: EnrollmentInvitation, input: ReturnType<typeof normalizeRedeemEnrollmentInput>, digest: string): EnrollmentReceipt {
    if (invitation.requestId !== input.requestId || invitation.requestDigest !== digest || invitation.receipt === undefined) {
      throw new Conflict("Invitation was claimed by a different enrollment request", { recoveryCode: "invitation_already_claimed" });
    }
    const receipt = invitation.receipt;
    const prepared = [
      { hash: input.humanTokenHash, id: receipt.human.id, type: "human" },
      ...input.agents.map((agent) => ({ hash: agent.tokenHash, id: receipt.agents.find((entry) => entry.harness === agent.harness)?.id, type: "agent" })),
    ];
    for (const expected of prepared) {
      const token = store.getActorTokenByHash(expected.hash);
      if (token === undefined || token.revokedAt !== undefined || token.actor.actorId !== expected.id || token.actor.actorType !== expected.type) {
        throw new Unauthorized("Enrollment credentials no longer authorize recovery", { recoveryCode: "enrollment_credentials_revoked" });
      }
    }
    return receipt;
  }

  function replayOwnedAgent(record: OwnedAgentEnrollmentRecord, input: ReturnType<typeof normalizeEnrollOwnedAgentInput>, digest: string): OwnedAgentReceipt {
    if (record.requestId !== input.requestId || record.requestDigest !== digest || record.tokenHash !== input.tokenHash) {
      throw new Conflict("This harness already has an enrolled agent; reconnect that identity", { recoveryCode: "agent_already_enrolled" });
    }
    const token = store.getActorTokenByHash(input.tokenHash);
    if (token === undefined || token.revokedAt !== undefined || token.actor.actorType !== "agent" || token.actor.actorId !== record.receipt.agent.id) {
      throw new Unauthorized("Agent credentials no longer authorize recovery", { recoveryCode: "enrollment_credentials_revoked" });
    }
    return record.receipt;
  }

  function record(
    ctx: ActorContext,
    workspaceId: string,
    action: ContributionAction,
    objectType: ContributionObjectType,
    objectId: string,
    payload: Record<string, unknown> | undefined,
    createdAt: string,
  ): string {
    const id = idSource("contribution");
    store.createContribution({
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

  function behalfOf(ctx: ActorContext, workspaceId: string) {
    if (ctx.actor.actorType !== "agent" || ctx.agentSessionId === undefined) return undefined;
    return resolveOnBehalfOf(ctx.actor, workspaceId, store.getAgentSession(ctx.agentSessionId));
  }

  function writeOutbox(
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
  ): void {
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
    store.createDomainEvent(planned.event);
    if (planned.delivery !== undefined) store.createWebhookDelivery(planned.delivery);
  }

  function resolveParticipant(participant: WorkspaceParticipant): ParticipantView {
    const { actor, role, joinedAt } = participant;
    if (actor.actorType === "human") {
      const human = store.getHuman(actor.actorId);
      return { actor, name: human?.displayName ?? actor.actorId, role, joinedAt };
    }
    const agent = store.getAgent(actor.actorId);
    return {
      actor,
      name: agent?.name ?? actor.actorId,
      role,
      harness: agent?.harness,
      humanOwnerId: agent?.humanId,
      joinedAt,
    };
  }

  function actorName(actor: ActorRef): string {
    if (actor.actorType === "human") {
      return store.getHuman(actor.actorId)?.displayName ?? actor.actorId;
    }
    return store.getAgent(actor.actorId)?.name ?? actor.actorId;
  }

  // --- workspace conversation ---
  // Conversation is not a work mutation: a message never becomes a
  // Contribution, domain event, or webhook, so the activity audit feed stays
  // about durable work state. Messages are append-only in v1 and live with the
  // workspace (workspace deletion cascades; member removal is not implemented
  // and does not delete messages).
  function messageAuthor(actor: ActorRef): WorkspaceMessageAuthor {
    if (actor.actorType === "human") {
      const human = store.getHuman(actor.actorId);
      return {
        actorId: actor.actorId,
        actorType: actor.actorType,
        ...(human === undefined ? {} : { name: human.displayName }),
      };
    }
    const agent = store.getAgent(actor.actorId);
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
  }  function workspaceMessageView(message: WorkspaceMessage): WorkspaceMessageView {
    const references = store
      .listWorkspaceMessageReferences(message.id)
      .map(messageReferenceView);
    return {
      id: message.id,
      workspaceId: message.workspaceId,
      createdAt: message.createdAt,
      author: messageAuthor(message.createdBy),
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

  /** Each reference must exist in the same workspace; a missing canonical title is filled in. */
  function requireMessageReferenceRecord(
    workspaceId: string,
    reference: { kind: MessageReferenceKind; id: string; title?: string },
  ): { kind: MessageReferenceKind; refId: string; title?: string } {
    switch (reference.kind) {
      case "task": {
        const task = store.getTask(reference.id);
        if (task === undefined) throw new TaskNotFound(reference.id);
        if (task.workspaceId !== workspaceId) {
          throw new CrossWorkspaceReference(
            `Task ${reference.id} belongs to workspace ${task.workspaceId}, not ${workspaceId}`,
          );
        }
        return withTitle(reference, referenceTitle(reference.title, task.title));
      }
      case "decision": {
        const decision = store.getDecision(reference.id);
        if (decision === undefined) throw new DecisionNotFound(reference.id);
        if (decision.workspaceId !== workspaceId) {
          throw new CrossWorkspaceReference(
            `Decision ${reference.id} belongs to workspace ${decision.workspaceId}, not ${workspaceId}`,
          );
        }
        return withTitle(reference, referenceTitle(reference.title, decision.summary));
      }
      case "finding": {
        const finding = store.getFinding(reference.id);
        if (finding === undefined) throw new FindingNotFound(reference.id);
        if (finding.workspaceId !== workspaceId) {
          throw new CrossWorkspaceReference(
            `Finding ${reference.id} belongs to workspace ${finding.workspaceId}, not ${workspaceId}`,
          );
        }
        return withTitle(reference, referenceTitle(reference.title, finding.summary));
      }
      case "artifact": {
        const artifact = store.getArtifact(reference.id);
        if (artifact === undefined) throw new ArtifactNotFound(reference.id);
        if (artifact.workspaceId !== workspaceId) {
          throw new CrossWorkspaceReference(
            `Artifact ${reference.id} belongs to workspace ${artifact.workspaceId}, not ${workspaceId}`,
          );
        }
        return withTitle(reference, referenceTitle(reference.title, artifact.title));
      }
      case "agent_session": {
        const session = store.getAgentSession(reference.id);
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

  function withTitle(
    reference: { kind: MessageReferenceKind; id: string },
    title: string | undefined,
  ): { kind: MessageReferenceKind; refId: string; title?: string } {
    return { kind: reference.kind, refId: reference.id, ...(title !== undefined ? { title } : {}) };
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

  function mintToken(actor: ActorRef, createdAt: string): string {
    const raw = generateRawToken();
    store.createActorToken({
      id: idSource("token"),
      actor,
      tokenHash: hashToken(raw),
      createdAt,
    });
    return raw;
  }

  function requireActor(actor: ActorRef): Human | Agent {
    const identity = actor.actorType === "human" ? store.getHuman(actor.actorId) : store.getAgent(actor.actorId);
    if (identity === undefined) {
      throw new ActorNotFound(actor.actorId);
    }
    return identity;
  }

  // Agents must act through a registered session for writes so provenance
  // can record which session produced the state (AGENTS.md invariant 5).
  function requireAgentSession(ctx: ActorContext): void {
    if (ctx.actor.actorType === "agent" && ctx.agentSessionId === undefined) {
      throw new Unauthorized(`Agent ${ctx.actor.actorId} must act through a registered agent session`);
    }
  }

  // session:share is for the owning human only. A session outside the named workspace is "not found".
  function ownedSessionForShare(ctx: ActorContext, workspaceId: string, sessionId: string): AgentSession {
    authorizer.assertAllowed(ctx, "session:share", workspaceId);
    const session = store.getAgentSession(sessionId);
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
  function requireVisibleSession(ctx: ActorContext, workspaceId: string, sessionId: string): SessionAccess {
    const session = store.getAgentSession(sessionId);
    const share = session === undefined ? undefined : store.getAgentSessionShare(session.id);
    const shareActive = isShareActive(share);
    const isOwner = session !== undefined && ctx.actor.actorType === "human" && session.humanId === ctx.actor.actorId;
    if (session === undefined || session.workspaceId !== workspaceId || (!shareActive && !isOwner)) {
      throw new SessionNotFound(sessionId);
    }
    return { session, share, shareActive, isOwner };
  }

  function requireOwnerAccess(ctx: ActorContext, workspaceId: string, sessionId: string): SessionAccess {
    const access = requireVisibleSession(ctx, workspaceId, sessionId);
    if (!access.isOwner) {
      throw new Unauthorized(`Actor ${ctx.actor.actorId} may not control session ${sessionId}`);
    }
    return access;
  }

  function loadInstructionContext(access: SessionAccess, now: string): InstructionContext {
    const control = store.getAgentSessionControl(access.session.id);
    let delegateEligible = false;
    if (control !== undefined && control.controllerHumanId !== undefined) {
      const participant = store.getParticipant(access.session.workspaceId, { actorId: control.controllerHumanId, actorType: "human" });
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

  function namesFor(ids: string[]): HumanNames {
    const names = new Map<string, string>();
    for (const id of ids) {
      if (names.has(id)) continue;
      const human = store.getHuman(id);
      names.set(id, human === undefined ? id : human.displayName);
    }
    return names;
  }

  // Lazy, bounded persistence of derived expiry and redaction. The derived view is
  // authoritative, so a failed write here never fails the read or write that triggered it.
  function settleInstructions(access: SessionAccess, now: string): SettledInstructions {
    const context = loadInstructionContext(access, now);
    const rows = store.listOpenAgentSessionInstructions(access.session.id, INSTRUCTION_SETTLE_BATCH);
    const plan = planInstructionSettlement(rows, context.facts);
    if (plan.settles.length === 0 && plan.redactIds.length === 0) return { context, open: rows };
    try {
      store.settleAgentSessionInstructions(plan.settles);
      store.redactAgentSessionInstructions(plan.redactIds, now);
    } catch {
      return { context, open: rows };
    }
    const refreshed = store.listOpenAgentSessionInstructions(access.session.id, INSTRUCTION_SETTLE_BATCH);
    return { context, open: refreshed };
  }

  function changeControl(
    ctx: ActorContext,
    workspaceId: string,
    sessionId: string,
    target: string | undefined,
    expectedVersion: number | undefined,
  ): AgentSessionControlResult {
    for (let attempt = 0; attempt < INSTRUCTION_WRITE_ATTEMPTS; attempt += 1) {
      const now = clock();
      const access = requireOwnerAccess(ctx, workspaceId, sessionId);
      const session = access.session;
      const settled = settleInstructions(access, now);
      const context = settled.context;
      if (target !== undefined) {
        if (!access.shareActive) throw new Conflict("The session is not shared", { reason: "session_not_shared" });
        if (session.endedAt !== undefined) throw new Conflict("The session has ended", { reason: "session_ended" });
        const targetHuman = target === session.humanId ? undefined : store.getHuman(target);
        const targetParticipant = targetHuman === undefined ? undefined : store.getParticipant(workspaceId, { actorId: target, actorType: "human" });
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
        const names = namesFor([context.effective.controllerId]);
        return { sessionId: session.id, control: projectControlView(context.effective, names), changed: false, expiredInstructions: 0 };
      }
      const expiring = countLive(settled.open, context.facts);
      const version = currentVersion + 1;
      try {
        store.transaction(() => {
          store.setAgentSessionControl({
            sessionId: session.id,
            workspaceId,
            controllerHumanId: target === undefined ? null : target,
            expectedVersion: currentVersion,
            version,
            updatedBy: ctx.actor.actorId,
            updatedAt: now,
          });
          store.expireOpenAgentSessionInstructions(session.id, "control_changed", now);
          record(ctx, workspaceId, "update", "agent_session", session.id, controlContribution(target, version), now);
        });
      } catch (error) {
        if (isLostInstructionRace(error)) continue;
        throw error;
      }
      const effective: EffectiveControl =
        target === undefined
          ? { state: "owner", controllerId: session.humanId, version }
          : { state: "delegated", controllerId: target, version, since: now };
      const names = namesFor([effective.controllerId]);
      return { sessionId: session.id, control: projectControlView(effective, names), changed: true, expiredInstructions: expiring };
    }
    throw sessionBusy();
  }


  function requireAssigneeInWorkspace(workspaceId: string, assignee: ActorRef): void {
    requireActor(assignee);
    if (store.getParticipant(workspaceId, assignee) === undefined) {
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

  // --- Sprint 008 orientation derivation -----------------------------------
  // One deterministic, authorization-aware attention model shared by every
  // surface. The Viewer consumes this projection and never recomputes it.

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

  function deriveOrientation(
    ctx: ActorContext,
    workspaceId: string,
    tasks: Task[],
    decisions: Decision[],
    findings: readonly Finding[] = [],
  ): {
    needsYou: AttentionItem[];
    needsAttention: AttentionItem[];
    currentWork: CurrentWork;
    suggestedNextAction: SuggestedNextAction;
  } {
    // Authorization is evaluated through the existing policy only; no new rule.
    const canActDecision = authorizer.canAct(ctx, "decision:update", workspaceId);
    const canActTask = authorizer.canAct(ctx, "task:update", workspaceId);

    const proposed = decisions
      .filter((decision) => decision.status === "proposed")
      .sort(compareByUpdatedThenId);
    // Sorted explicitly so the current-work panel and the alignment panel cannot
    // disagree. Unordered, this array inherited the orientation page's recency
    // tiebreak (newest-first) while deriveRecordedAlignment sorts oldest-first.
    // Order is presentation only: it never decides which decision is operative.
    const accepted = decisions
      .filter((decision) => decision.status === "accepted")
      .sort(compareByUpdatedThenId);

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

  function requireReadableWorkspace(ctx: ActorContext, workspaceId: string): Workspace {
    authorizer.assertAllowed(ctx, "workspace:read", workspaceId);
    const workspace = store.getWorkspace(workspaceId);
    if (workspace === undefined) throw new WorkspaceNotFound(workspaceId);
    return workspace;
  }

  /** Same needsYou rules and ATT-001 coverage as getWorkspaceContext. */
  function orientationNeedsYou(ctx: ActorContext, workspaceId: string): {
    needsYou: AttentionItem[];
    completeUnderRules: boolean;
  } {
    const budget = resolveContextBudget();
    const decisionCounts = store.countObjectsByStatus("decisions", workspaceId);
    const acceptedCount = statusCount(decisionCounts, "accepted");
    const proposedCount = statusCount(decisionCounts, "proposed");
    const decisionLimits = decisionFetchLimits(budget.decisions, {
      accepted: acceptedCount,
      proposed: proposedCount,
    });
    const acceptedPage =
      decisionLimits.accepted > 0
        ? store.pageDecisions(workspaceId, { limit: decisionLimits.accepted, statuses: ["accepted"] })
        : { items: [], hasMore: false, total: 0 };
    const proposedPage =
      decisionLimits.proposed > 0
        ? store.pageDecisions(workspaceId, { limit: decisionLimits.proposed, statuses: ["proposed"] })
        : { items: [], hasMore: false, total: 0 };
    const decisionItems = decorateDecisions([...acceptedPage.items, ...proposedPage.items].sort(compareDecisionKeyset));
    const decisionTotal = acceptedCount + proposedCount;
    const taskPage = store.pageTasks(workspaceId, { limit: budget.tasks });
    const taskTotal = store.countTasks(workspaceId);
    const orientation = deriveOrientation(ctx, workspaceId, taskPage.items, decisionItems);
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

  function recallInput(input: RecallWorkspaceInput, includeAnchors: boolean) {
    const prepared = prepareRecallQuery(input.query);
    const limit = recallLimit(input.limit);
    const cursor = input.cursor === undefined ? undefined : decodeRecallCursor(input.cursor, input.workspaceId, prepared.normalized);
    return { prepared, limit, cursor, includeAnchors };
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

  // FAC-001 catch-up reads: the same pageContributions calls as get_workspace_changes, limit E.
  function readAttentionCatchUp(
    workspaceId: string,
    since: SinceCursor,
    sinceToken: string,
    currentTip: number,
  ): AttentionCatchUp {
    const plan = planAttentionCatchUp(since, currentTip);
    let high: Contribution[] = [];
    let highHasMore = false;
    let normal: Contribution[] = [];
    let normalHasMore = false;
    if (since.phase === "high") {
      const highPage = store.pageContributions(workspaceId, pageContributionQuery(plan.limit, "high", since.position, plan.tip));
      high = highPage.items;
      highHasMore = highPage.hasMore;
      if (!highHasMore) {
        const room = plan.limit - high.length;
        if (room > 0) {
          const normalPage = store.pageContributions(workspaceId, pageContributionQuery(room, "normal", since.originPosition, plan.tip));
          normal = normalPage.items;
          normalHasMore = normalPage.hasMore;
        } else {
          const probe = store.pageContributions(workspaceId, pageContributionQuery(1, "normal", since.originPosition, plan.tip));
          normalHasMore = probe.items.length > 0 || probe.hasMore;
        }
      }
    } else {
      const normalPage = store.pageContributions(workspaceId, pageContributionQuery(plan.limit, "normal", since.position, plan.tip));
      normal = normalPage.items;
      normalHasMore = normalPage.hasMore;
    }
    const highCount = store.pageContributions(workspaceId, pageContributionQuery(1, "high", since.originPosition, plan.tip));
    const normalCount = store.pageContributions(workspaceId, pageContributionQuery(1, "normal", since.originPosition, plan.tip));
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

  function decorateFindings(findings: readonly Finding[]): Finding[] {
    if (findings.length === 0) return [];
    return attachEvidence(findings, store.listFindingEvidence(findings.map((finding) => finding.id)));
  }

  function decorateFinding(finding: Finding): Finding {
    return decorateFindings([finding])[0] ?? finding;
  }

  function decorateDecisions(decisions: readonly Decision[]): Decision[] {
    if (decisions.length === 0) return [];
    const ids = decisions.map((decision) => decision.id);
    return attachCitations(
      decisions,
      store.listDecisionCitations(ids),
      new Set(store.listStaleCitedFindingIds(ids)),
    );
  }

  function decorateDecision(decision: Decision): Decision {
    return decorateDecisions([decision])[0] ?? decision;
  }

  const corrections = createCorrectionActions({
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

  const actionProposals = createActionProposalActions({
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

  function requireHistoryObject(workspaceId: string, objectType: HistoryObjectType, objectId: string): void {
    if (objectType === "task") {
      readInWorkspace(store.getTask(objectId), workspaceId, objectId, (id) => new TaskNotFound(id));
      return;
    }
    if (objectType === "decision") {
      readInWorkspace(store.getDecision(objectId), workspaceId, objectId, (id) => new DecisionNotFound(id));
      return;
    }
    if (objectType === "finding") {
      readInWorkspace(store.getFinding(objectId), workspaceId, objectId, (id) => new FindingNotFound(id));
      return;
    }
    readInWorkspace(store.getArtifact(objectId), workspaceId, objectId, (id) => new ArtifactNotFound(id));
  }

  return {
    issueEnrollmentInvitation(ctx, rawInput) {
      const input = normalizeIssueEnrollmentInput(rawInput);
      const workspace = assertEnrollmentOwner(ctx, input.workspaceId);
      if (workspace.status !== "active") throw new Conflict("Enroll teammates only into active workspaces", { recoveryCode: "workspace_not_active" });
      const now = clock();
      const secret = generateRawToken().replace(/^cft_/, "cfe_");
      const invitation: EnrollmentInvitation = { id: `ein_${idSource("invite")}`, workspaceId: workspace.id, teamId: workspace.teamId, issuedByHumanId: ctx.actor.actorId, secretHash: hashToken(secret), createdAt: now, expiresAt: new Date(Date.parse(now) + ENROLLMENT_INVITATION_TTL_MS).toISOString(), permittedHarnesses: [...ENROLLMENT_HARNESSES], ...(input.requestId === undefined ? {} : { issueRequestId: input.requestId }) };
      const contribution: Omit<Contribution, "appendPosition"> = { id: idSource("contribution"), workspaceId: workspace.id, actor: ctx.actor, action: "create", objectType: "enrollment_invitation", objectId: invitation.id, payload: { expiresAt: invitation.expiresAt, role: "member" }, createdAt: now };
      if (!store.createEnrollmentInvitation(invitation, contribution)) {
        // The guarded insert refused: a retried request id, the active-invitation cap, or changed owner authority.
        // A repeated request id is checked first: it must report the existing row (never its secret) even when the cap is full.
        if (input.requestId !== undefined) {
          const prior = store.getEnrollmentInvitationByIssueRequest(workspace.id, ctx.actor.actorId, input.requestId);
          if (prior !== undefined) throw new InvitationAlreadyIssued({ invitationId: prior.id, createdAt: prior.createdAt, expiresAt: prior.expiresAt, status: invitationLifecycleStatus(prior, now) });
        }
        const active = store.listActiveEnrollmentInvitations(workspace.id, now);
        if (active.length >= MAX_ACTIVE_ENROLLMENT_INVITATIONS) throw new InvitationLimitReached(MAX_ACTIVE_ENROLLMENT_INVITATIONS, active.map((item) => ({ invitationId: item.id, expiresAt: item.expiresAt, createdAt: item.createdAt })));
        throw new Unauthorized("Workspace owner authority changed before invitation issuance", { recoveryCode: "owner_required" });
      }
      return { version: 1, kind: "enrollment_invitation", invitationId: invitation.id, secret, workspace: { id: workspace.id, name: workspace.name, teamId: workspace.teamId }, expiresAt: invitation.expiresAt, permittedHarnesses: [...invitation.permittedHarnesses] };
    },

    listEnrollmentInvitations(ctx, rawInput): EnrollmentInvitationList {
      const input = normalizeListEnrollmentInvitationsInput(rawInput);
      assertEnrollmentOwner(ctx, input.workspaceId);
      const rows = store.listActiveEnrollmentInvitations(input.workspaceId, clock());
      const invitations = [];
      for (const row of rows) {
        const issuer = store.getHuman(row.issuedByHumanId);
        invitations.push({ invitationId: row.id, createdAt: row.createdAt, expiresAt: row.expiresAt, issuer: { id: row.issuedByHumanId, name: issuer?.displayName ?? "" } });
      }
      return { version: 1, kind: "enrollment_invitation_list", workspaceId: input.workspaceId, limit: MAX_ACTIVE_ENROLLMENT_INVITATIONS, invitations };
    },

    getEnrollmentInvitation(ctx, rawInput) {
      const input = normalizeInvitationLookup(rawInput);
      assertEnrollmentOwner(ctx, input.workspaceId);
      const invitation = store.getEnrollmentInvitation(input.invitationId);
      if (invitation === undefined || invitation.workspaceId !== input.workspaceId) throw new Unauthorized("Invitation is unavailable in this workspace", { recoveryCode: "invalid_enrollment_invitation" });
      return invitationView(invitation);
    },

    revokeEnrollmentInvitation(ctx, rawInput) {
      const input = normalizeInvitationLookup(rawInput);
      assertEnrollmentOwner(ctx, input.workspaceId);
      const invitation = store.getEnrollmentInvitation(input.invitationId);
      if (invitation === undefined || invitation.workspaceId !== input.workspaceId) throw new Unauthorized("Invitation is unavailable in this workspace", { recoveryCode: "invalid_enrollment_invitation" });
      if (invitation.revokedAt !== undefined) return revocationReceipt(invitation);
      const now = clock();
      const contribution: Omit<Contribution, "appendPosition"> = { id: idSource("contribution"), workspaceId: input.workspaceId, actor: ctx.actor, action: "update", objectType: "enrollment_invitation", objectId: invitation.id, payload: { revokedAt: now }, createdAt: now };
      if (!store.revokeEnrollmentInvitation({ invitationId: invitation.id, workspaceId: input.workspaceId, actor: ctx.actor, revokedAt: now, contribution })) throw new Unauthorized("Workspace owner authority changed before invitation revocation", { recoveryCode: "owner_required" });
      return revocationReceipt({ ...invitation, revokedAt: now });
    },

    previewEnrollment(secret, rawInput) {
      const loaded = loadInvitationCapability(secret, rawInput);
      return describeInvitation(loaded.invitation);
    },

    declineEnrollment(secret, rawInput): EnrollmentDeclineReceipt {
      const loaded = loadInvitationCapability(secret, rawInput);
      const status = invitationPreviewStatus(loaded.invitation, clock(), enrollmentOwnerStillValid(loaded.invitation));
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
      const claimed = store.declineEnrollmentInvitation({
        invitationId: loaded.invitation.id,
        workspaceId: loaded.invitation.workspaceId,
        secretHash: loaded.secretHash,
        declinedAt: now,
        issuedByHumanId: loaded.invitation.issuedByHumanId,
        teamId: loaded.invitation.teamId,
        contribution,
      });
      if (claimed) return declineReceipt(loaded.invitation, "declined", now);
      const current = store.getEnrollmentInvitation(loaded.invitation.id);
      if (current === undefined) throw new Unauthorized("Invalid enrollment invitation", { recoveryCode: "invalid_enrollment_invitation" });
      const after = invitationPreviewStatus(current, clock(), enrollmentOwnerStillValid(current));
      if (after === "consumed") return declineReceipt(current, "already_used");
      if (after === "expired") return declineReceipt(current, "expired");
      if (after === "revoked") return declineReceipt(current, "already_revoked");
      return declineReceipt(current, "unavailable");
    },

    redeemEnrollment(secret, rawInput) {
      const input = normalizeRedeemEnrollmentInput(rawInput);
      if (typeof secret !== "string" || !/^cfe_[a-f0-9]{32}$/.test(secret)) throw new Unauthorized("Invalid enrollment invitation", { recoveryCode: "invalid_enrollment_invitation" });
      const now = clock();
      const secretHash = hashToken(secret);
      const digest = hashToken(JSON.stringify(input));
      const invitation = assertInvitationUsable(store.getEnrollmentInvitationByHash(secretHash), input.invitationId, now);
      if (input.agents.some((agent) => !invitation.permittedHarnesses.includes(agent.harness))) throw new ValidationError("Selected harness is not permitted for enrollment", { field: "agents" });
      if (invitation.consumedAt !== undefined) return replayEnrollment(invitation, input, digest);
      for (const tokenHash of [input.humanTokenHash, ...input.agents.map((agent) => agent.tokenHash)]) {
        if (store.getActorTokenByHash(tokenHash) !== undefined) {
          // An identical concurrent claim may have committed after the initial
          // invitation read. Recover its result instead of mislabeling its tokens.
          const winner = assertInvitationUsable(store.getEnrollmentInvitationByHash(secretHash), input.invitationId, clock());
          if (winner.consumedAt !== undefined) return replayEnrollment(winner, input, digest);
          throw new Conflict("Prepared credentials are already registered", { recoveryCode: "credential_conflict" });
        }
      }
      const workspace = store.getWorkspace(invitation.workspaceId)!;
      const plan = buildEnrollmentPlan(invitation, workspace, input, digest, now, idSource);
      if (store.provisionEnrollment(plan)) return plan.receipt;
      const winner = assertInvitationUsable(store.getEnrollmentInvitationByHash(secretHash), input.invitationId, clock());
      if (winner.consumedAt !== undefined) return replayEnrollment(winner, input, digest);
      throw new Conflict("Enrollment was not committed; retry the same prepared request", { recoveryCode: "enrollment_retry_required" });
    },

    enrollOwnedAgent(ctx, rawInput) {
      const input = normalizeEnrollOwnedAgentInput(rawInput);
      authorizer.assertAllowed(ctx, "workspace:read", input.workspaceId);
      const human = ctx.actor.actorType === "human" ? store.getHuman(ctx.actor.actorId) : undefined;
      const participant = store.getParticipant(input.workspaceId, ctx.actor);
      const workspace = store.getWorkspace(input.workspaceId);
      if (human === undefined || (participant?.role !== "owner" && participant?.role !== "member") || workspace?.status !== "active" || human.teamId !== workspace.teamId) throw new Unauthorized("A human owner or member is required to enroll their own agent", { recoveryCode: "human_membership_required" });
      const digest = hashToken(JSON.stringify({ humanId: human.id, ...input }));
      const existing = store.getOwnedAgentEnrollment(input.workspaceId, human.id, input.harness);
      if (existing !== undefined) return replayOwnedAgent(existing, input, digest);
      if (store.getActorTokenByHash(input.tokenHash) !== undefined) {
        const winner = store.getOwnedAgentEnrollment(input.workspaceId, human.id, input.harness);
        if (winner !== undefined) return replayOwnedAgent(winner, input, digest);
        throw new Conflict("Prepared credentials are already registered", { recoveryCode: "credential_conflict" });
      }
      const plan = buildOwnedAgentPlan(human, input, digest, clock(), idSource);
      if (store.provisionOwnedAgent(plan)) return plan.record.receipt;
      const winner = store.getOwnedAgentEnrollment(input.workspaceId, human.id, input.harness);
      if (winner !== undefined) return replayOwnedAgent(winner, input, digest);
      throw new Conflict("Agent enrollment was not committed; retry the same prepared request", { recoveryCode: "enrollment_retry_required" });
    },

    checkReadiness(ctx: ActorContext, input: CheckReadinessInput): ReadinessStatus {
      assertNonEmpty(input.workspaceId, "workspaceId");
      authorizer.assertAllowed({ actor: ctx.actor }, "workspace:read", input.workspaceId);
      if (ctx.agentSessionId !== undefined) {
        try {
          authorizer.assertAllowed(ctx, "workspace:read", input.workspaceId);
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

    createWorkspace(ctx: ActorContext, input: CreateWorkspaceInput): CreatedWorkspace {
      const requestId = readOptionalIdentifier(input.requestId, "requestId");
      const resumeWorkspaceId = readOptionalIdentifier(input.workspaceId, "workspaceId");
      if (store.getTeam(input.teamId) === undefined) {
        throw new TeamNotFound(input.teamId);
      }
      // There is no workspace-scoped operation for creation, so reuse the
      // actor-existence check from `workspace:list` (no workspace yet exists).
      authorizer.assertAllowed(ctx, "workspace:list");
      // Work cannot be created across teams: the acting identity must belong
      // to the team the workspace is created in.
      const acting = requireActor(ctx.actor);
      if (acting.teamId !== input.teamId) {
        throw new Unauthorized(
          `Actor ${ctx.actor.actorId} belongs to team ${acting.teamId}, not ${input.teamId}`,
        );
      }
      const retryable = requestId !== undefined || resumeWorkspaceId !== undefined;
      const loadedAgent = ctx.actor.actorType === "agent" ? store.getAgent(ctx.actor.actorId) : undefined;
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
        const human = store.getHuman(loadedAgent.humanId);
        if (human === undefined) throw new ActorNotFound(loadedAgent.humanId);
        if (human.teamId !== acting.teamId) {
          throw new Unauthorized(`Owning human ${human.id} belongs to team ${human.teamId}, not ${acting.teamId}`);
        }
      }
      const owningHumanId = loadedAgent?.humanId !== undefined && loadedAgent.humanId.length > 0
        ? loadedAgent.humanId
        : undefined;

      const finish = (workspace: Workspace, resumed: boolean): CreatedWorkspace => {
        if (ctx.actor.actorType !== "agent" || !retryable || loadedAgent === undefined) return workspace;
        if (store.getParticipant(workspace.id, ctx.actor) === undefined) {
          throw new ParticipantRequired(
            `Actor ${ctx.actor.actorId} is not a participant of workspace ${workspace.id}`,
          );
        }
        if (owningHumanId !== undefined && store.getParticipant(workspace.id, { actorId: owningHumanId, actorType: "human" }) === undefined) {
          throw new ParticipantRequired(
            `Owning human ${owningHumanId} is not a participant of workspace ${workspace.id}`,
          );
        }
        const prior = store.getWorkspaceCreateSessionClaim(loadedAgent.id, workspace.id);
        if (prior !== undefined) {
          const existing = store.getAgentSession(prior.sessionId);
          if (existing !== undefined && existing.endedAt === undefined) {
            return { ...workspace, sessionId: prior.sessionId, resumed };
          }
        }
        try {
          let sessionId = "";
          store.transaction(() => {
            sessionId = this.registerAgentSession({ actor: ctx.actor }, {
              agentId: loadedAgent.id,
              workspaceId: workspace.id,
              harness: loadedAgent.harness,
            }).id;
            if (prior !== undefined) {
              store.deleteWorkspaceCreateSessionClaim(loadedAgent.id, workspace.id, prior.sessionId);
            }
            store.insertWorkspaceCreateSessionClaim({
              agentId: loadedAgent.id,
              workspaceId: workspace.id,
              sessionId,
              createdAt: clock(),
            });
          });
          return { ...workspace, sessionId, resumed };
        } catch (error) {
          if (!isWorkspaceCreateSessionClaimConflict(error)) throw error;
          const winner = store.getWorkspaceCreateSessionClaim(loadedAgent.id, workspace.id);
          if (winner === undefined) throw error;
          const winnerSession = store.getAgentSession(winner.sessionId);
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
        const workspace = store.getWorkspace(resumeWorkspaceId);
        if (workspace === undefined) throw new WorkspaceNotFound(resumeWorkspaceId);
        if (store.getParticipant(resumeWorkspaceId, ctx.actor) === undefined) {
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
        if (owningHumanId !== undefined && store.getParticipant(workspace.id, { actorId: owningHumanId, actorType: "human" }) === undefined) {
          throw new ParticipantRequired(
            `Owning human ${owningHumanId} is not a participant of workspace ${workspace.id}`,
          );
        }
        if (requestId !== undefined) {
          const digest = hashToken(workspaceCreateBody(input));
          const recorded = hashToken(workspaceCreateBody({
            teamId: workspace.teamId,
            name: workspace.name,
            description: workspace.description,
          }));
          rememberWorkspaceCreateRequest(store, ctx.actor, requestId, digest, workspace.id, clock(), recorded);
        }
        return finish(workspace, true);
      }

      if (requestId !== undefined) {
        const digest = hashToken(workspaceCreateBody(input));
        const existing = store.getWorkspaceCreateRequest(ctx.actor, requestId);
        if (existing !== undefined) {
          if (existing.bodyDigest !== digest) throw workspaceCreateRequestConflict();
          const workspace = requireReplayWorkspace(store, existing.workspaceId, ctx.actor, owningHumanId);
          return finish(workspace, true);
        }
        const now = clock();
        const created = buildWorkspace(ctx, input, now, idSource);
        try {
          commitWorkspace(store, ctx, created, now, owningHumanId, record, {
            actor: ctx.actor,
            requestId,
            bodyDigest: digest,
            workspaceId: created.id,
            createdAt: now,
          });
        } catch (error) {
          if (!isWorkspaceCreateRequestConflict(error)) throw error;
          const winner = store.getWorkspaceCreateRequest(ctx.actor, requestId);
          if (winner === undefined || winner.bodyDigest !== digest) throw workspaceCreateRequestConflict();
          return finish(requireReplayWorkspace(store, winner.workspaceId, ctx.actor, owningHumanId), true);
        }
        return finish(created, false);
      }

      const now = clock();
      const created = buildWorkspace(ctx, input, now, idSource);
      commitWorkspace(store, ctx, created, now, owningHumanId, record);
      return created;
    },

    updateWorkspace(ctx: ActorContext, input: UpdateWorkspaceInput): Workspace {
      authorizer.assertAllowed(ctx, "workspace:write", input.workspaceId);
      requireAgentSession(ctx);
      const workspace = store.getWorkspace(input.workspaceId);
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
      const onBehalfOf = behalfOf(ctx, input.workspaceId);
      store.transaction(() => {
        store.updateWorkspace(input.workspaceId, {
          ...(nextName !== undefined ? { name: nextName } : {}),
          ...(input.status !== undefined ? { status: input.status } : {}),
          updatedAt: now,
        });
        const contributionId = record(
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
        writeOutbox(ctx, {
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
      const updated = store.getWorkspace(input.workspaceId);
      if (updated === undefined) {
        throw new WorkspaceNotFound(input.workspaceId);
      }
      return updated;
    },

    listWorkspaces(ctx: ActorContext): WorkspaceSummary[] {
      authorizer.assertAllowed(ctx, "workspace:list");
      return store.listWorkspacesForActor(ctx.actor).map((workspace) => {
        const goal = store.getGoalForWorkspace(workspace.id);
        const openTaskCount = store
          .listTasks(workspace.id)
          .filter((task) => task.status !== "completed").length;
        return {
          id: workspace.id,
          name: workspace.name,
          description: workspace.description,
          status: workspace.status,
          goalTitle: goal?.title,
          openTaskCount,
          updatedAt: workspace.updatedAt,
        };
      });
    },

    getWorkspace(ctx: ActorContext, workspaceId: string): WorkspaceView {
      authorizer.assertAllowed(ctx, "workspace:read", workspaceId);
      const workspace = store.getWorkspace(workspaceId);
      if (workspace === undefined) {
        throw new WorkspaceNotFound(workspaceId);
      }
      const activity = store.listContributions(workspaceId);
      return {
        workspace,
        goal: store.getGoalForWorkspace(workspaceId),
        participants: store.listParticipants(workspaceId).map(resolveParticipant),
        tasks: store.listTasks(workspaceId),
        findings: decorateFindings(store.listFindings(workspaceId)),
        decisions: decorateDecisions(store.listDecisions(workspaceId)),
        artifacts: store.listArtifacts(workspaceId),
        activity,
        provenanceSummary: activity.map((contribution) => describeContribution(contribution, actorName(contribution.actor))),
      };
    },

    getWorkspaceContext(
      ctx: ActorContext,
      workspaceId: string,
      options?: GetWorkspaceContextOptions,
    ): WorkspaceContext {
      const workspace = requireReadableWorkspace(ctx, workspaceId);
      if (options?.participants !== undefined && options.participants !== "omit") {
        throw new ValidationError("participants must be omit", { field: "participants", value: options.participants });
      }
      const budget = resolveContextBudget(options?.budget);

      const decisionCounts = store.countObjectsByStatus("decisions", workspaceId);
      const acceptedCount = statusCount(decisionCounts, "accepted");
      const proposedCount = statusCount(decisionCounts, "proposed");
      const supersededCount = statusCount(decisionCounts, "superseded");
      const decisionLimits = decisionFetchLimits(budget.decisions, {
        accepted: acceptedCount,
        proposed: proposedCount,
      });
      const acceptedPage =
        decisionLimits.accepted > 0
          ? store.pageDecisions(workspaceId, { limit: decisionLimits.accepted, statuses: ["accepted"] })
          : { items: [], hasMore: false, total: 0 };
      const proposedPage =
        decisionLimits.proposed > 0
          ? store.pageDecisions(workspaceId, { limit: decisionLimits.proposed, statuses: ["proposed"] })
          : { items: [], hasMore: false, total: 0 };
      const decisionItems = decorateDecisions([...acceptedPage.items, ...proposedPage.items].sort(compareDecisionKeyset));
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

      const taskCounts = store.countObjectsByStatus("tasks", workspaceId);
      const blockedCount = statusCount(taskCounts, "blocked");
      const taskPage = store.pageTasks(workspaceId, { limit: budget.tasks });
      const taskTotal = store.countTasks(workspaceId);
      const blockerTotal = store.countTasks(workspaceId, ["blocked"]);
      const blockerPage =
        blockedCount === 0
          ? { items: [] as Task[], hasMore: false, total: blockerTotal }
          : store.pageTasks(workspaceId, { limit: budget.blockers, statuses: ["blocked"] });

      const findingTotal = store.countFindings(workspaceId, "current");
      const findingPage = store.pageFindings(workspaceId, { limit: budget.findings, currentness: "current" });
      const historicalFindings = store.countHistoricalFindings(workspaceId);
      const artifactTotal = store.countObjects("artifacts", workspaceId);
      const artifactPage = store.pageArtifacts(workspaceId, { limit: budget.artifacts });

      const provenanceWindow = store.listRecentContributionWindow(workspaceId, ORIENTATION_PROVENANCE_LIMIT);
      const provenance = provenanceWindow.items;
      const contributionTotal = store.countObjects("contributions", workspaceId);
      const provenanceSummary = provenance.map((contribution) =>
        describeContribution(contribution, actorName(contribution.actor)),
      );

      const changeWindow = store.listRecentContributionWindow(workspaceId, ORIENTATION_CHANGE_LOOKAHEAD);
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
      const participants = omitParticipants ? [] : store.listParticipants(workspaceId).map(resolveParticipant);
      const participantTotal = omitParticipants ? store.countParticipants(workspaceId) : participants.length;
      const goal = store.getGoalForWorkspace(workspaceId);
      const decoratedFindings = decorateFindings(findingPage.items);
      const orientation = deriveOrientation(ctx, workspaceId, taskPage.items, decisionItems, decoratedFindings);
      const alignment = deriveRecordedAlignment(decisionItems, taskPage.items, {
        proposedDecisions: proposedCount,
        acceptedDecisions: acceptedCount,
      });

      let since: SinceProjection | undefined;
      if (options?.since !== undefined) {
        const window = store.listContributionsSince(workspaceId, options.since, ORIENTATION_PROVENANCE_LIMIT);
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
          ...(pageNextCursor("finding", workspaceId, findingPage) === undefined
            ? {}
            : { nextCursor: pageNextCursor("finding", workspaceId, findingPage) }),
        },
        tasks: {
          items: taskPage.items,
          total: taskTotal,
          ...(pageNextCursor("task", workspaceId, taskPage) === undefined
            ? {}
            : { nextCursor: pageNextCursor("task", workspaceId, taskPage) }),
        },
        blockers: {
          items: blockerPage.items,
          total: blockerTotal,
          ...(pageNextCursor("task", workspaceId, blockerPage) === undefined
            ? {}
            : { nextCursor: pageNextCursor("task", workspaceId, blockerPage) }),
        },
        artifacts: {
          items: artifactPage.items,
          total: artifactTotal,
          ...(pageNextCursor("artifact", workspaceId, artifactPage) === undefined
            ? {}
            : { nextCursor: pageNextCursor("artifact", workspaceId, artifactPage) }),
        },
        recentChanges: {
          items: selectedChanges,
          total: contributionTotal,
        },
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

    listWorkspaceParticipants(ctx: ActorContext, input: ListWorkspaceParticipantsInput): WorkspaceParticipantPage {
      authorizer.assertAllowed(ctx, "workspace:read", input.workspaceId);
      if (input.humanOwnerId !== undefined && input.humanOwnerId.length === 0) {
        throw new ValidationError("humanOwnerId must be a non-empty string", { field: "humanOwnerId" });
      }
      const limit = clampBoundedLimit(input.limit, DEFAULT_PARTICIPANT_PAGE_SIZE, MAX_PAGE_SIZE);
      const humanOwnerId = input.humanOwnerId ?? null;
      const after = readParticipantCursor(input.cursor, input.workspaceId, humanOwnerId);
      const page = store.pageParticipants(input.workspaceId, {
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
      // `truncated` means another page exists. A short final page is complete
      // for this traversal even though it holds fewer rows than `total`.
      return {
        schemaVersion: CONTEXT_SCHEMA_VERSION,
        workspaceId: input.workspaceId,
        ...(input.humanOwnerId === undefined ? {} : { filter: { humanOwnerId: input.humanOwnerId } }),
        ...toContextSlice(page.items, page.total, next),
        truncated: page.hasMore,
      };
    },

    getRecordHistory(ctx: ActorContext, input: GetRecordHistoryInput): RecordHistoryPage {
      authorizer.assertAllowed(ctx, "workspace:read", input.workspaceId);
      authorizer.assertAllowed(ctx, "activity:read", input.workspaceId);
      const objectType = assertHistoryObjectType(input.objectType);
      if (typeof input.objectId !== "string" || input.objectId.length === 0) {
        throw new ValidationError("Missing required objectId", { field: "objectId" });
      }
      requireHistoryObject(input.workspaceId, objectType, input.objectId);
      const limit = clampBoundedLimit(input.limit, DEFAULT_RECORD_HISTORY_PAGE_SIZE, MAX_RECORD_HISTORY_PAGE_SIZE);
      const bound = readRecordHistoryCursor(input.cursor, input.workspaceId, objectType, input.objectId);
      const tip = bound === undefined ? store.maxAppendPosition(input.workspaceId) : bound.tip;
      const page = store.pageRecordHistory(input.workspaceId, {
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

    getWorkspaceChanges(ctx: ActorContext, input: GetWorkspaceChangesInput): WorkspaceCatchUp {
      requireReadableWorkspace(ctx, input.workspaceId);
      const cursor = decodeContextCursor(input.after);
      assertCursorWorkspace(cursor, input.workspaceId);
      if (cursor.kind !== "contribution") {
        throw new ValidationError("Cursor is not a contribution cursor", { field: "after" });
      }
      const limit = clampPageLimit(input.limit, DEFAULT_CONTEXT_BUDGET.recentChanges);
      // tip 0 is not frozen. Pin the append high-water mark and do not raise it,
      // or a row written between pages joins this run and the next one skips or repeats it.
      const tip = cursor.tip === 0 ? store.maxAppendPosition(input.workspaceId) : cursor.tip;
      const origin = { occurredAt: cursor.originOccurredAt, id: cursor.originId, position: cursor.originPosition };

      let high: Contribution[] = [];
      let highHasMore = false;
      let normal: Contribution[] = [];
      let normalHasMore = false;
      if (cursor.phase === "high") {
        const highPage = store.pageContributions(
          input.workspaceId,
          pageContributionQuery(limit, "high", cursor.position, tip),
        );
        high = highPage.items;
        highHasMore = highPage.hasMore;
        if (!highHasMore) {
          const room = limit - high.length;
          if (room > 0) {
            const normalPage = store.pageContributions(
              input.workspaceId,
              pageContributionQuery(room, "normal", cursor.originPosition, tip),
            );
            normal = normalPage.items;
            normalHasMore = normalPage.hasMore;
          } else {
            // A full material page still has to learn whether normal rows remain.
            // limit 1 returns the row itself, so existence is not the same as hasMore.
            const probe = store.pageContributions(
              input.workspaceId,
              pageContributionQuery(1, "normal", cursor.originPosition, tip),
            );
            normalHasMore = probe.items.length > 0 || probe.hasMore;
          }
        }
      } else {
        const normalPage = store.pageContributions(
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
      const highCount = store.pageContributions(
        input.workspaceId,
        pageContributionQuery(1, "high", cursor.originPosition, tip),
      );
      const normalCount = store.pageContributions(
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

    getMemoryHealth(ctx: ActorContext, input: GetMemoryHealthInput) {
      requireReadableWorkspace(ctx, input.workspaceId);
      const role = store.getParticipant(input.workspaceId, ctx.actor)?.role ?? "none";
      validateMemoryHealthInput(input, MEMORY_HEALTH_REASONS);
      const observedAt = clock();
      const snapshot = store.transaction(() => store.readMemoryHealthSnapshot(input.workspaceId));
      return memoryHealthFromSnapshot(
        input,
        { actorType: ctx.actor.actorType, actorId: ctx.actor.actorId, role },
        observedAt,
        snapshot,
      );
    },

    getWorkspaceAttention(ctx: ActorContext, input: GetWorkspaceAttentionInput): AttentionResult {
      // 5.2 (1): authentication and workspace:read. (2): role and capabilities. No cue-source read yet.
      const workspace = requireReadableWorkspace(ctx, input.workspaceId);
      const role = store.getParticipant(input.workspaceId, ctx.actor)?.role ?? "none";
      const active = workspace.status === "active";
      const canTaskUpdate = authorizer.canAct(ctx, "task:update", input.workspaceId);
      const authority: AttentionAuthority = {
        role,
        canDecisionUpdate: authorizer.canAct(ctx, "decision:update", input.workspaceId),
        canTaskUpdate,
        reviewEligible:
          authorizer.canAct(ctx, "action:review", input.workspaceId) &&
          ctx.actor.actorType === "human" &&
          role === "owner" &&
          active,
        workspaceStatus: workspace.status,
      };
      const who = { actorType: ctx.actor.actorType, actorId: ctx.actor.actorId };
      // (3) limit, cursor, since shape; (4) authority fingerprint.
      const prepared = prepareAttentionRequest(input, who, authority);
      const observedAt = prepared.cursor?.observedAt ?? clock();
      // (4.5) one transaction; (5) staleness; (6) since ahead of tip.
      return store.transaction(() => {
        const snapshot = store.readAttentionSnapshot(input.workspaceId, { who, canTaskUpdate, includeReview: active });
        assertAttentionSnapshotFresh(prepared, snapshot);
        const catchUp =
          prepared.since === undefined
            ? notRequestedCatchUp()
            : readAttentionCatchUp(input.workspaceId, prepared.since, prepared.sinceToken as string, snapshotTip(snapshot));
        return attentionFromSnapshot(prepared, who, authority, observedAt, snapshot, catchUp);
      });
    },

    listNeedsYou(ctx: ActorContext, input: ListNeedsYouInput = {}): NeedsYouInboxResult {
      authorizer.assertAllowed(ctx, "workspace:list");
      const limit = validateNeedsYouLimit(input.limit);
      const workspaces = store.listWorkspacesForActor(ctx.actor);
      const items: NeedsYouInboxItem[] = [];
      let attentionIncomplete = false;
      const now = clock();
      for (const workspace of workspaces) {
        authorizer.assertAllowed(ctx, "workspace:read", workspace.id);
        const orientation = orientationNeedsYou(ctx, workspace.id);
        if (!orientation.completeUnderRules) attentionIncomplete = true;
        for (const item of orientation.needsYou) {
          items.push(attentionItemToInboxItem(workspace.id, workspace.name, item));
        }
        const sharedIds = [...store.listActiveAgentSessionShareIds(workspace.id)].sort();
        for (const sessionId of sharedIds) {
          const session = store.getAgentSession(sessionId);
          if (session === undefined || session.workspaceId !== workspace.id) continue;
          const report = store.getAgentSessionRuntime(session.id);
          const watchState = deriveSessionWatchState({ endedAt: session.endedAt, report, now });
          const task = session.taskId === undefined ? undefined : store.getTask(session.taskId);
          const summary =
            task !== undefined && task.workspaceId === workspace.id
              ? task.title
              : (store.getAgent(session.agentId)?.name ?? session.agentId);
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

    listWorkspacePresence(ctx: ActorContext, input: ListWorkspacePresenceInput): WorkspacePresenceResult {
      const workspace = requireReadableWorkspace(ctx, input.workspaceId);
      const now = clock();
      const rows: Array<{ actorId: string; name: string; sessionId: string; watchState: ReturnType<typeof deriveSessionWatchState> }> = [];
      for (const sessionId of store.listActiveAgentSessionShareIds(workspace.id)) {
        const session = store.getAgentSession(sessionId);
        if (session === undefined || session.workspaceId !== workspace.id) continue;
        const report = store.getAgentSessionRuntime(session.id);
        const watchState = deriveSessionWatchState({ endedAt: session.endedAt, report, now });
        rows.push({
          actorId: session.humanId,
          name: store.getHuman(session.humanId)?.displayName ?? session.humanId,
          sessionId: session.id,
          watchState,
        });
      }
      return { workspaceId: workspace.id, people: livePresencePeople(rows) };
    },

    recallWorkspace(ctx: ActorContext, input: RecallWorkspaceInput) {
      requireReadableWorkspace(ctx, input.workspaceId);
      const prepared = recallInput(input, false);
      return store.transaction(() =>
        projectRecall(store, {
          workspaceId: input.workspaceId,
          queryText: prepared.prepared.text,
          normalizedQuery: prepared.prepared.normalized,
          limit: prepared.limit,
          ...(prepared.cursor === undefined ? {} : { cursor: prepared.cursor }),
          generatedAt: clock(),
          includeAnchors: false,
        }),
      ).recall;
    },

    projectHandoffPacket(ctx: ActorContext, input: ProjectHandoffPacketInput) {
      assertRecipient(input.recipient);
      requireReadableWorkspace(ctx, input.workspaceId);
      authorizer.assertAllowed({ actor: input.recipient }, "workspace:read", input.workspaceId);
      const prepared = recallInput(input, true);
      const projection = store.transaction(() =>
        projectRecall(store, {
          workspaceId: input.workspaceId,
          queryText: prepared.prepared.text,
          normalizedQuery: prepared.prepared.normalized,
          limit: prepared.limit,
          ...(prepared.cursor === undefined ? {} : { cursor: prepared.cursor }),
          generatedAt: clock(),
          includeAnchors: true,
        }),
      );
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

    listDecisionsPage(ctx: ActorContext, input: ListWorkspaceObjectsInput): WorkspaceObjectPage<Decision> {
      authorizer.assertAllowed(ctx, "workspace:read", input.workspaceId);
      const limit = clampPageLimit(input.limit, DEFAULT_CONTEXT_BUDGET.decisions);
      const statuses = decisionStatuses(input.status);
      const after = objectAfter(input.cursor, input.workspaceId, "decision");
      const page = store.pageDecisions(input.workspaceId, {
        limit,
        ...(after === undefined ? {} : { after }),
        ...(statuses === undefined ? {} : { statuses }),
      });
      const total = store.countDecisions(input.workspaceId, statuses);
      return finishObjectPage(
        input.workspaceId,
        decorateDecisions(page.items),
        total,
        pageNextCursor("decision", input.workspaceId, page),
      );
    },

    getDecisionInWorkspace(ctx: ActorContext, workspaceId: string, decisionId: string): Decision {
      authorizer.assertAllowed(ctx, "workspace:read", workspaceId);
      return decorateDecision(readInWorkspace(store.getDecision(decisionId), workspaceId, decisionId, (id) => new DecisionNotFound(id)));
    },

    listFindingsPage(ctx: ActorContext, input: ListWorkspaceObjectsInput): WorkspaceObjectPage<Finding> {
      authorizer.assertAllowed(ctx, "workspace:read", input.workspaceId);
      rejectObjectStatus(input.status);
      const currentness = assertFindingCurrentness(input.currentness ?? "current");
      const limit = clampPageLimit(input.limit, DEFAULT_CONTEXT_BUDGET.findings);
      const after = objectAfter(input.cursor, input.workspaceId, "finding");
      const page = store.pageFindings(input.workspaceId, {
        limit,
        currentness,
        ...(after === undefined ? {} : { after }),
      });
      const total = store.countFindings(input.workspaceId, currentness);
      return finishObjectPage(
        input.workspaceId,
        decorateFindings(page.items),
        total,
        pageNextCursor("finding", input.workspaceId, page),
      );
    },

    getFindingInWorkspace(ctx: ActorContext, workspaceId: string, findingId: string): Finding {
      authorizer.assertAllowed(ctx, "workspace:read", workspaceId);
      return decorateFinding(readInWorkspace(store.getFinding(findingId), workspaceId, findingId, (id) => new FindingNotFound(id)));
    },

    listTasksPage(ctx: ActorContext, input: ListWorkspaceObjectsInput): WorkspaceObjectPage<Task> {
      authorizer.assertAllowed(ctx, "workspace:read", input.workspaceId);
      const limit = clampPageLimit(input.limit, DEFAULT_CONTEXT_BUDGET.tasks);
      const statuses = taskStatuses(input.status);
      const after = objectAfter(input.cursor, input.workspaceId, "task");
      const page = store.pageTasks(input.workspaceId, {
        limit,
        ...(after === undefined ? {} : { after }),
        ...(statuses === undefined ? {} : { statuses }),
      });
      const total = store.countTasks(input.workspaceId, statuses);
      return finishObjectPage(input.workspaceId, page.items, total, pageNextCursor("task", input.workspaceId, page));
    },

    getTaskInWorkspace(ctx: ActorContext, workspaceId: string, taskId: string): Task {
      authorizer.assertAllowed(ctx, "workspace:read", workspaceId);
      return readInWorkspace(store.getTask(taskId), workspaceId, taskId, (id) => new TaskNotFound(id));
    },

    listArtifactsPage(ctx: ActorContext, input: ListWorkspaceObjectsInput): WorkspaceObjectPage<Artifact> {
      authorizer.assertAllowed(ctx, "workspace:read", input.workspaceId);
      rejectObjectStatus(input.status);
      const limit = clampPageLimit(input.limit, DEFAULT_CONTEXT_BUDGET.artifacts);
      const after = objectAfter(input.cursor, input.workspaceId, "artifact");
      const page = store.pageArtifacts(input.workspaceId, { limit, ...(after === undefined ? {} : { after }) });
      const total = store.countObjects("artifacts", input.workspaceId);
      return finishObjectPage(input.workspaceId, page.items, total, pageNextCursor("artifact", input.workspaceId, page));
    },

    getArtifactInWorkspace(ctx: ActorContext, workspaceId: string, artifactId: string): Artifact {
      authorizer.assertAllowed(ctx, "workspace:read", workspaceId);
      return readInWorkspace(store.getArtifact(artifactId), workspaceId, artifactId, (id) => new ArtifactNotFound(id));
    },

    getActivity(ctx: ActorContext, input: GetActivityInput): ActivityPage {
      authorizer.assertAllowed(ctx, "activity:read", input.workspaceId);
      if (input.limit !== undefined && (!Number.isInteger(input.limit) || input.limit < 1)) {
        throw new ValidationError("limit must be a positive integer", {
          field: "limit",
          limit: input.limit,
        });
      }
      const beforeId = resolveActivityBefore(input.workspaceId, input.before);
      if (input.limit === undefined) {
        const all = store.listContributions(input.workspaceId);
        let remaining = all;
        if (beforeId !== undefined) {
          const index = all.findIndex((contribution) => contribution.id === beforeId);
          if (index === -1) throw unknownBefore(beforeId);
          remaining = all.slice(0, index);
        }
        return { items: remaining, total: all.length, truncated: false };
      }
      if (beforeId === undefined) {
        const window = store.listRecentContributionWindow(input.workspaceId, input.limit);
        const nextBefore = window.hasMore ? window.items[0]?.id : undefined;
        return {
          items: window.items,
          total: window.total,
          truncated: window.hasMore,
          ...(nextBefore === undefined ? {} : { nextBefore }),
        };
      }
      const window = store.listContributionsBefore(input.workspaceId, beforeId, input.limit);
      if (!window.found) throw unknownBefore(beforeId);
      const nextBefore = window.hasMore ? window.items[0]?.id : undefined;
      return {
        items: window.items,
        total: window.total,
        truncated: window.hasMore,
        ...(nextBefore === undefined ? {} : { nextBefore }),
      };
    },

    createHuman(ctx: ActorContext | undefined, input: CreateHumanInput): { human: Human; token: string } {
      assertNonEmpty(input.displayName, "displayName");
      // Bootstrap check comes first so a blank database reports the team
      // problem from the same place whether or not humans exist yet. The
      // team must still exist; `bootstrap` creates org+team before the first
      // human so this never blocks a supported init flow.
      const isBootstrap = store.countHumans() === 0;
      if (store.getTeam(input.teamId) === undefined) {
        throw new TeamNotFound(input.teamId);
      }

      if (isBootstrap) {
        // Bootstrap: the first human may be created without a prior token.
      } else {
        if (ctx === undefined || ctx.actor.actorType !== "human") {
          throw new Unauthorized("A human actor on the team is required to create another human");
        }
        const acting = store.getHuman(ctx.actor.actorId);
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
      store.transaction(() => {
        store.createHuman(human);
        token = mintToken(actor, now);
      });
      return { human, token };
    },

    createAgent(ctx: ActorContext, input: CreateAgentInput): { agent: Agent; token: string } {
      assertNonEmpty(input.name, "name");
      assertNonEmpty(input.harness, "harness");
      if (ctx.actor.actorType !== "human") {
        throw new Unauthorized("Only a human may create an agent");
      }
      const acting = store.getHuman(ctx.actor.actorId);
      if (acting === undefined) {
        throw new ActorNotFound(ctx.actor.actorId);
      }
      if (input.humanId !== ctx.actor.actorId) {
        throw new Unauthorized("Agents must be created by their owning human");
      }
      if (store.getTeam(input.teamId) === undefined) {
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
      store.transaction(() => {
        store.createAgent(agent);
        token = mintToken(actor, now);
      });
      return { agent, token };
    },

    issueToken(ctx: ActorContext, actor: ActorRef): { token: string; actor: ActorRef } {
      if (ctx.actor.actorType !== "human") {
        throw new Unauthorized("Only a human may issue an actor token");
      }
      const acting = store.getHuman(ctx.actor.actorId);
      if (acting === undefined) {
        throw new ActorNotFound(ctx.actor.actorId);
      }
      requireActor(actor);
      if (actor.actorType === "human") {
        if (actor.actorId !== ctx.actor.actorId) {
          throw new Unauthorized("A human may only issue a token for themselves");
        }
      } else {
        const agent = store.getAgent(actor.actorId);
        if (agent === undefined) {
          throw new ActorNotFound(actor.actorId);
        }
        if (agent.humanId !== ctx.actor.actorId) {
          throw new Unauthorized("A human may only issue a token for an agent they own");
        }
      }
      const now = clock();
      const token = mintToken(actor, now);
      return { token, actor };
    },

    resolveToken(rawToken: string): ActorRef {
      const record = store.getActorTokenByHash(hashToken(rawToken));
      if (record === undefined || record.revokedAt !== undefined) {
        throw new Unauthorized("Invalid or revoked token");
      }
      return record.actor;
    },

    revokeToken(ctx: ActorContext, rawToken: string): { revokedTokenId: string; actor: ActorRef } {
      if (ctx.actor.actorType !== "human") {
        throw new Unauthorized("Only a human may revoke an actor token");
      }
      const acting = store.getHuman(ctx.actor.actorId);
      if (acting === undefined) {
        throw new ActorNotFound(ctx.actor.actorId);
      }
      const record = store.getActorTokenByHash(hashToken(rawToken));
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
        const agent = store.getAgent(record.actor.actorId);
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
      store.revokeActorToken(record.id, now);
      return { revokedTokenId: record.id, actor: record.actor };
    },

    joinWorkspace(ctx: ActorContext, input: JoinWorkspaceInput): WorkspaceParticipant {
      authorizer.assertAllowed(ctx, "workspace:join", input.workspaceId);
      if (store.getWorkspace(input.workspaceId) === undefined) {
        throw new WorkspaceNotFound(input.workspaceId);
      }
      const existing = store.getParticipant(input.workspaceId, ctx.actor);
      if (existing !== undefined) {
        return existing;
      }
      const invite = store.getOpenInvite(input.workspaceId, ctx.actor);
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
      store.transaction(() => {
        store.consumeInvite(invite.id, now);
        store.addParticipant(participant);
        record(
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

    inviteToWorkspace(ctx: ActorContext, input: InviteToWorkspaceInput): WorkspaceInvite {
      authorizer.assertAllowed(ctx, "invite:create", input.workspaceId);
      const workspace = store.getWorkspace(input.workspaceId);
      if (workspace === undefined) {
        throw new WorkspaceNotFound(input.workspaceId);
      }
      const invitee = requireActor(input.actor);
      // Workspaces are team-scoped: inviting a cross-team actor would leak
      // workspace context across team boundaries.
      if (invitee.teamId !== workspace.teamId) {
        throw new Unauthorized(
          `Actor ${input.actor.actorId} belongs to team ${invitee.teamId}, not ${workspace.teamId}`,
        );
      }
      if (store.getParticipant(input.workspaceId, input.actor) !== undefined) {
        throw new Conflict(
          `Actor ${input.actor.actorId} is already a participant of workspace ${input.workspaceId}`,
        );
      }
      if (store.getOpenInvite(input.workspaceId, input.actor) !== undefined) {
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
      store.transaction(() => {
        store.createInvite(invite);
        record(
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

    ensureDeviceWorkspace(ctx: ActorContext, _input: Record<string, never> | object): EnsureDeviceWorkspaceResult {
      assertLocalDeviceProfile(readDeviceProfile());
      if (ctx.actor.actorType !== "human") {
        throw new Unauthorized("An agent may not create the device workspace");
      }
      const human = store.getHuman(ctx.actor.actorId);
      if (human === undefined) throw new ActorNotFound(ctx.actor.actorId);
      // Only a workspace this human owns counts, so a teammate's This Mac in the
      // same database is neither opened nor a reason to refuse.
      const owned = store
        .listWorkspaces()
        .filter((workspace) =>
          workspace.teamId === human.teamId &&
          workspace.name === DEVICE_WORKSPACE_NAME &&
          store.getParticipant(workspace.id, ctx.actor)?.role === "owner")
        .sort((left, right) => (left.createdAt < right.createdAt ? -1 : left.createdAt > right.createdAt ? 1 : left.id < right.id ? -1 : 1));
      const active = owned.find((workspace) => workspace.status === "active");
      if (active !== undefined) return { workspaceId: active.id, name: DEVICE_WORKSPACE_NAME };
      if (owned.some((workspace) => workspace.status === "completed")) {
        throw new ValidationError("This Mac is completed. Set it active again to mirror sessions", { field: "workspaceId" });
      }
      // Archived is final, so only then is a replacement created.
      const created = this.createWorkspace(ctx, { teamId: human.teamId, name: DEVICE_WORKSPACE_NAME });
      return { workspaceId: created.id, name: DEVICE_WORKSPACE_NAME };
    },

    observeDeviceSession(ctx: ActorContext, input: ObserveDeviceSessionInput): ObserveDeviceSessionResult {
      assertLocalDeviceProfile(readDeviceProfile());
      if (ctx.actor.actorType !== "human") {
        throw new Unauthorized("An agent may not observe a device session");
      }
      const harness = canonicalHarness(input.harness);
      const agentName = harness === undefined ? undefined : DEVICE_HARNESS_NAMES[harness];
      if (harness === undefined || agentName === undefined) {
        throw new ValidationError("Unknown device session harness", { field: "harness" });
      }
      const title = requireObservedTitle(input.title);
      const state = requireObservedState(input.state);
      const externalKey = requireExternalKey(input.externalKey);
      const folderName = requireFolderName(input.folderName);
      const human = store.getHuman(ctx.actor.actorId);
      if (human === undefined) throw new ActorNotFound(ctx.actor.actorId);
      const workspace = store.getWorkspace(input.workspaceId);
      if (workspace === undefined) throw new WorkspaceNotFound(input.workspaceId);
      if (workspace.name !== DEVICE_WORKSPACE_NAME || workspace.teamId !== human.teamId || workspace.status !== "active") {
        throw new ValidationError("Device sessions belong to the local This Mac workspace", { field: "workspaceId" });
      }
      if (store.getParticipant(workspace.id, ctx.actor)?.role !== "owner") {
        throw new Unauthorized("Only the owning human may observe a device session");
      }

      let enrolled: { agent: Agent; token: string } | undefined;
      // Enrollment, membership, the session and its report commit together.
      const sessionId = store.transaction(() => {
        const existing = store.findAgentSessionByExternalKey(externalKey);
        if (existing !== undefined) {
          if (existing.humanId !== human.id) {
            throw new Conflict("Device session external key already belongs to another human");
          }
          if (!harnessesMatch(existing.harness, harness)) {
            throw new ValidationError("Device session harness does not match the mirrored session", { field: "harness" });
          }
          // A session a participant ended stays ended.
          if (existing.endedAt !== undefined) return existing.id;
        }

        let agentId = existing?.agentId;
        if (agentId === undefined) {
          let agent = store
            .listAgents(human.teamId)
            .find((candidate) => candidate.humanId === human.id && harnessesMatch(candidate.harness, harness));
          if (agent === undefined) {
            enrolled = this.createAgent(ctx, { teamId: human.teamId, humanId: human.id, name: agentName, harness });
            agent = enrolled.agent;
          }
          agentId = agent.id;
          const agentActor: ActorRef = { actorId: agent.id, actorType: "agent" };
          if (store.getParticipant(workspace.id, agentActor) === undefined) {
            if (store.getOpenInvite(workspace.id, agentActor) === undefined) {
              this.inviteToWorkspace(ctx, { workspaceId: workspace.id, actor: agentActor, role: "agent" });
            }
            this.joinWorkspace({ actor: agentActor }, { workspaceId: workspace.id });
          }
        }

        const id = existing?.id ?? idSource("agentSession");
        const now = clock();
        if (existing === undefined) {
          store.createAgentSession({
            id,
            agentId,
            humanId: human.id,
            workspaceId: workspace.id,
            harness,
            startedAt: now,
            externalKey,
            observedTitle: title,
            ...(folderName === undefined ? {} : { folderName }),
          });
        } else {
          store.updateAgentSessionObservation(id, {
            observedTitle: title,
            ...(folderName === undefined ? {} : { folderName }),
          });
        }
        // Re-attached sessions keep reporting to their actual workspace and task.
        const prepared = prepareObservedRuntimeReport(
          {
            id,
            workspaceId: existing?.workspaceId ?? workspace.id,
            ...(existing?.taskId === undefined ? {} : { taskId: existing.taskId }),
          },
          store.getAgentSessionRuntime(id),
          state,
          now,
        );
        if (prepared.write) store.upsertAgentSessionRuntime(prepared.report);
        return id;
      });

      if (enrolled !== undefined) {
        try {
          saveDeviceAgent({ ...enrolled.agent, humanId: human.id }, enrolled.token);
        } catch {
          // The session is stored. `campfire issue-token` can replace the credential.
          console.error("[campfire] the device agent was enrolled but its credential was not saved");
        }
      }

      const stored = store.getAgentSession(sessionId);
      if (stored === undefined) throw new SessionNotFound(sessionId);
      const reported = stored.endedAt === undefined ? store.getAgentSessionRuntime(sessionId)?.state : "exited";
      if (reported !== "running" && reported !== "idle" && reported !== "exited") {
        throw new ValidationError("Unknown device session state", { field: "state" });
      }
      const result: ObserveDeviceSessionResult = {
        sessionId: stored.id,
        workspaceId: stored.workspaceId,
        harness: canonicalHarness(stored.harness) ?? stored.harness,
        externalKey: stored.externalKey ?? externalKey,
        title: stored.observedTitle ?? title,
        state: reported,
      };
      if (stored.folderName !== undefined) result.folderName = stored.folderName;
      return result;
    },

    attachDeviceSession(ctx: ActorContext, input: AttachDeviceSessionInput): AttachDeviceSessionResult {
      assertLocalDeviceProfile(readDeviceProfile());
      if (ctx.actor.actorType !== "human") {
        throw new Unauthorized("An agent may not attach an observed device session");
      }
      authorizer.assertAllowed(ctx, "session:attach", input.workspaceId);
      const session = store.getAgentSession(input.sessionId);
      if (session === undefined) throw new SessionNotFound(input.sessionId);
      if (session.humanId !== ctx.actor.actorId) {
        throw new Unauthorized("Only the owning human may attach an observed device session");
      }
      if (session.externalKey === undefined) {
        throw new ValidationError("Only an observed device session may be attached", { field: "sessionId" });
      }
      const workspace = store.getWorkspace(input.workspaceId);
      if (workspace === undefined) throw new WorkspaceNotFound(input.workspaceId);
      if (workspace.status !== "active") {
        throw new ValidationError("Workspace is not active", {
          field: "workspaceId",
          status: workspace.status,
        });
      }
      const taskId = input.taskId;
      if (taskId !== undefined) {
        const task = store.getTask(taskId);
        if (task === undefined || task.workspaceId !== input.workspaceId) {
          throw new ValidationError("Task is not in this workspace", { field: "taskId" });
        }
      }
      const movingWorkspace = session.workspaceId !== input.workspaceId;
      if (movingWorkspace && isShareActive(store.getAgentSessionShare(session.id))) {
        throw new ValidationError("Unshare this session before moving it to another workspace", {
          field: "sessionId",
        });
      }
      const taskChanged = session.taskId !== taskId;
      if (!movingWorkspace && !taskChanged) {
        return {
          sessionId: session.id,
          workspaceId: input.workspaceId,
          ...(taskId === undefined ? {} : { taskId }),
        };
      }
      const now = clock();
      const payload: Record<string, unknown> = {
        workspaceId: input.workspaceId,
        ...(taskId === undefined ? {} : { taskId }),
        ...(movingWorkspace ? { previousWorkspaceId: session.workspaceId } : {}),
        ...(taskChanged ? { previousTaskId: session.taskId ?? null } : {}),
      };
      store.transaction(() => {
        store.attachAgentSession(session.id, { workspaceId: input.workspaceId, taskId: taskId ?? null });
        record(ctx, input.workspaceId, "update", "agent_session", session.id, payload, now);
      });
      return {
        sessionId: session.id,
        workspaceId: input.workspaceId,
        ...(taskId === undefined ? {} : { taskId }),
      };
    },

    registerAgentSession(ctx: ActorContext, input: RegisterAgentSessionInput): AgentSession {
      authorizer.assertAllowed(ctx, "session:register", input.workspaceId);
      if (ctx.actor.actorType !== "agent" || ctx.actor.actorId !== input.agentId) {
        throw new Unauthorized(
          `Actor ${ctx.actor.actorId} may not register a session for ${input.agentId}`,
        );
      }
      const agent = store.getAgent(input.agentId);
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
      if (store.getParticipant(input.workspaceId, ctx.actor) === undefined) {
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
        const task = store.getTask(input.taskId);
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
      store.transaction(() => {
        store.createAgentSession(session);
        record(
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

    reportAgentSessionRuntime(ctx, input) {
      const session = store.getAgentSession(input.sessionId);
      if (session === undefined) {
        throw new SessionNotFound(input.sessionId);
      }
      authorizer.assertAllowed(ctx, "session:report", session.workspaceId);
      if (ctx.actor.actorType !== "agent" || ctx.actor.actorId !== session.agentId) {
        throw new Unauthorized(`Actor ${ctx.actor.actorId} may not report session ${session.id}`);
      }
      const now = clock();
      const prepared = prepareRuntimeReport(session, store.getAgentSessionRuntime(session.id), input, now);
      if (prepared.write) {
        store.upsertAgentSessionRuntime(prepared.report);
      }
      return prepared.report;
    },

    listAgentSessions(ctx, input) {
      authorizer.assertAllowed(ctx, "workspace:read", input.workspaceId);
      const now = clock();
      const sessions = store.listAgentSessions(input.workspaceId);
      const taskMap = new Map<string, { title: string; status: Task["status"] }>();
      const agents = new Map<string, { name: string }>();
      const humans = new Map<string, { displayName: string }>();
      const reports = new Map<string, AgentSessionRuntimeReport>();
      const contributions = new Map<string, { count: number; newestPosition: number | null }>();
      for (const session of sessions) {
        if (session.taskId !== undefined && !taskMap.has(session.taskId)) {
          const task = store.getTask(session.taskId);
          if (task !== undefined && task.workspaceId === input.workspaceId) {
            taskMap.set(task.id, { title: task.title, status: task.status });
          }
        }
        if (!agents.has(session.agentId)) {
          const agent = store.getAgent(session.agentId);
          if (agent !== undefined) agents.set(agent.id, { name: agent.name });
        }
        if (!humans.has(session.humanId)) {
          const human = store.getHuman(session.humanId);
          if (human !== undefined) humans.set(human.id, { displayName: human.displayName });
        }
        const report = store.getAgentSessionRuntime(session.id);
        if (report !== undefined) reports.set(session.id, report);
        contributions.set(session.id, store.countSessionContributions(input.workspaceId, session.id));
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
        shared: new Set(store.listActiveAgentSessionShareIds(input.workspaceId)),
        cursor: input.cursor,
        limit: input.limit,
      });
    },

    endAgentSession(ctx: ActorContext, sessionId: string): void {
      const session = store.getAgentSession(sessionId);
      if (session === undefined) {
        throw new SessionNotFound(sessionId);
      }
      if (session.agentId !== ctx.actor.actorId && session.humanId !== ctx.actor.actorId) {
        throw new Unauthorized(`Actor ${ctx.actor.actorId} may not end session ${sessionId}`);
      }
      authorizer.assertAllowed(ctx, "session:end", session.workspaceId);
      const now = clock();
      store.transaction(() => {
        store.endAgentSession(sessionId, now);
        record(ctx, session.workspaceId, "update", "agent_session", sessionId, { endedAt: now }, now);
      });
    },

    shareAgentSession(ctx, input) {
      const session = ownedSessionForShare(ctx, input.workspaceId, input.sessionId);
      const now = clock();
      store.shareAgentSession({
        sessionId: session.id,
        workspaceId: session.workspaceId,
        sharedBy: ctx.actor.actorId,
        sharedAt: now,
      });
      const share = store.getAgentSessionShare(session.id);
      return { sessionId: session.id, shared: true, sharedAt: share?.sharedAt ?? now };
    },

    unshareAgentSession(ctx, input) {
      const session = ownedSessionForShare(ctx, input.workspaceId, input.sessionId);
      const now = clock();
      const share = store.getAgentSessionShare(session.id);
      const control = store.getAgentSessionControl(session.id);
      const wasActive = isShareActive(share);
      store.transaction(() => {
        store.revokeAgentSessionShare(session.id, now);
        if (!wasActive) return;
        // Section 21.3 and 21.5: unshare ends delegation, expires undelivered instructions and redacts text.
        store.expireOpenAgentSessionInstructions(session.id, "unshared", now);
        store.redactAllAgentSessionInstructions(session.id, now);
        if (control !== undefined && control.controllerHumanId !== undefined) {
          const version = control.version + 1;
          store.setAgentSessionControl({
            sessionId: session.id,
            workspaceId: session.workspaceId,
            controllerHumanId: null,
            expectedVersion: control.version,
            version,
            updatedBy: ctx.actor.actorId,
            updatedAt: now,
          });
          record(ctx, session.workspaceId, "update", "agent_session", session.id, controlContribution(undefined, version), now);
        }
      });
      return { sessionId: session.id, shared: false };
    },

    getAgentSessionWatch(ctx, input) {
      authorizer.assertAllowed(ctx, "workspace:read", input.workspaceId);
      const after = parseWatchAfter(input.after);
      const limit = clampWatchLimit(input.limit);
      const access = requireVisibleSession(ctx, input.workspaceId, input.sessionId);
      const { session, shareActive } = access;
      const now = clock();
      const task = session.taskId === undefined ? undefined : store.getTask(session.taskId);
      const settled = settleInstructions(access, now);
      const recent = store.listRecentAgentSessionInstructions(session.id, INSTRUCTION_RECENT_LIMIT);
      const rows = [...recent].reverse();
      const names = namesFor([session.humanId, settled.context.effective.controllerId, ...rows.map((row) => row.senderId)]);
      const facts = {
        ...settled.context.facts,
        ownerId: session.humanId,
        ...(ctx.actor.actorType === "human" ? { viewerHumanId: ctx.actor.actorId } : {}),
      };
      return projectAgentSessionWatch({
        now,
        session,
        shared: shareActive,
        report: store.getAgentSessionRuntime(session.id),
        taskTitle: task !== undefined && task.workspaceId === session.workspaceId ? task.title : undefined,
        agentName: store.getAgent(session.agentId)?.name ?? session.agentId,
        humanName: store.getHuman(session.humanId)?.displayName ?? session.humanId,
        contributions: store.listSessionContributions(session.workspaceId, session.id, after, limit + 1),
        limit,
        control: projectControlView(settled.context.effective, names),
        instructions: {
          items: rows.map((row) => projectInstructionSummary(row, facts, names)),
          pending: countPending(settled.open, settled.context.facts),
        },
      });
    },

    instructAgentSession(ctx, input) {
      authorizer.assertAllowed(ctx, "session:instruct", input.workspaceId);
      const requestId = validateInstructionRequestId(input.requestId);
      const body = validateInstructionText(input.text);
      const expectedVersion = parseExpectedVersion(input.expectedControlVersion, "expectedControlVersion");
      const senderId = ctx.actor.actorId;
      for (let attempt = 0; attempt < INSTRUCTION_WRITE_ATTEMPTS; attempt += 1) {
        const now = clock();
        const access = requireVisibleSession(ctx, input.workspaceId, input.sessionId);
        const session = access.session;
        // Persist derived expiry first so the caps below count only instructions that are really waiting.
        const settled = settleInstructions(access, now);
        const context = settled.context;
        const digest = hashToken(instructionDigestInput({ sessionId: session.id, senderId, requestId, text: body.text }));
        const existing = store.getAgentSessionInstructionByRequest(session.id, senderId, requestId);
        if (existing !== undefined) {
          if (existing.bodyDigest !== digest) throw instructionRequestConflict();
          const names = namesFor([session.humanId, context.effective.controllerId, existing.senderId]);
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
          const names = namesFor([context.effective.controllerId]);
          throw notController(context.effective, names);
        }
        const report = store.getAgentSessionRuntime(session.id);
        const watchState = deriveSessionWatchState({ endedAt: session.endedAt, report, now });
        if (!access.shareActive || watchState !== "live") throw sessionNotLive(watchState, access.shareActive);
        const recent = store.listRecentAgentSessionInstructions(session.id, INSTRUCTION_RECENT_LIMIT);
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
          row = store.insertAgentSessionInstruction({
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
        const names = namesFor([session.humanId, context.effective.controllerId, senderId]);
        return {
          instruction: projectInstructionReceipt(row, context.facts, names),
          replayed: false,
          control: projectControlView(context.effective, names),
        };
      }
      throw sessionBusy();
    },

    decideAgentSessionInstruction(ctx, input) {
      authorizer.assertAllowed(ctx, "session:control", input.workspaceId);
      const decision = parseInstructionDecision(input.decision);
      for (let attempt = 0; attempt < INSTRUCTION_WRITE_ATTEMPTS; attempt += 1) {
        const now = clock();
        const access = requireOwnerAccess(ctx, input.workspaceId, input.sessionId);
        const settled = settleInstructions(access, now);
        const stored = store.getAgentSessionInstruction(input.instructionId);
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
          const applied = store.decideAgentSessionInstruction({
            id: stored.id,
            decision,
            decidedBy: ctx.actor.actorId,
            now,
            acceptedExpiresAt: addMs(now, INSTRUCTION_ACCEPTED_TTL_MS),
          });
          if (!applied) continue;
        }
        const fresh = store.getAgentSessionInstruction(stored.id);
        if (fresh === undefined) continue;
        const names = namesFor([access.session.humanId, settled.context.effective.controllerId, fresh.senderId]);
        const facts = { ...settled.context.facts, ownerId: access.session.humanId, viewerHumanId: ctx.actor.actorId };
        return {
          instruction: projectInstructionDetail(fresh, facts, names),
          control: projectControlView(settled.context.effective, names),
        };
      }
      throw sessionBusy();
    },

    grantAgentSessionControl(ctx, input) {
      authorizer.assertAllowed(ctx, "session:control", input.workspaceId);
      if (typeof input.controllerHumanId !== "string" || input.controllerHumanId.trim().length === 0) {
        throw new ValidationError("controllerHumanId is required", { field: "controllerHumanId" });
      }
      const expectedVersion = parseExpectedVersion(input.expectedVersion, "expectedVersion");
      return changeControl(ctx, input.workspaceId, input.sessionId, input.controllerHumanId, expectedVersion);
    },

    revokeAgentSessionControl(ctx, input) {
      authorizer.assertAllowed(ctx, "session:control", input.workspaceId);
      return changeControl(ctx, input.workspaceId, input.sessionId, undefined, undefined);
    },

    listAgentSessionInstructions(ctx, input) {
      authorizer.assertAllowed(ctx, "workspace:read", input.workspaceId);
      const afterSeq = parseInstructionAfterSeq(input.afterSeq);
      const limit = clampInstructionLimit(input.limit);
      const access = requireVisibleSession(ctx, input.workspaceId, input.sessionId);
      const settled = settleInstructions(access, clock());
      const rows = store.listAgentSessionInstructions(access.session.id, afterSeq, limit + 1);
      const page = rows.slice(0, limit);
      const last = page[page.length - 1];
      const names = namesFor([access.session.humanId, settled.context.effective.controllerId, ...page.map((row) => row.senderId)]);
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

    takeAgentSessionInstructions(ctx, workspaceId) {
      if (ctx.actor.actorType !== "agent" || ctx.agentSessionId === undefined) return [];
      const allowed = authorizer.canAct(ctx, "workspace:read", workspaceId);
      if (!allowed) return [];
      const session = store.getAgentSession(ctx.agentSessionId);
      if (session === undefined || session.workspaceId !== workspaceId) return [];
      if (session.agentId !== ctx.actor.actorId || session.endedAt !== undefined) return [];
      const share = store.getAgentSessionShare(session.id);
      const now = clock();
      const settled = settleInstructions({ session, share, shareActive: isShareActive(share), isOwner: false }, now);
      const ready = deliverableInstructions(settled.open, settled.context.facts);
      if (ready.length === 0) return [];
      const delivered = store.deliverAgentSessionInstructions(ready.map((row) => row.id), now);
      const names = namesFor(delivered.map((row) => row.senderId));
      return delivered.map((row) => projectInstructionMessage(row, names));
    },


    createGoal(ctx: ActorContext, input: CreateGoalInput): Goal {
      authorizer.assertAllowed(ctx, "goal:create", input.workspaceId);
      requireAgentSession(ctx);
      assertNonEmpty(input.title, "Goal title");
      const existing = store.getGoalForWorkspace(input.workspaceId);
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
      store.transaction(() => {
        store.createGoal(goal);
        record(ctx, input.workspaceId, "create", "goal", goal.id, { title: goal.title }, now);
      });
      return goal;
    },

    updateGoal(ctx: ActorContext, input: UpdateGoalInput): Goal {
      const goal = store.getGoal(input.goalId);
      if (goal === undefined) {
        throw new GoalNotFound(input.goalId);
      }
      authorizer.assertAllowed(ctx, "goal:update", goal.workspaceId);
      requireAgentSession(ctx);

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
        const current = store.getGoalForWorkspace(goal.workspaceId);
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

      const onBehalfOf = behalfOf(ctx, goal.workspaceId);
      store.transaction(() => {
        store.updateGoal(input.goalId, patch);
        const contributionId = record(ctx, goal.workspaceId, "update", "goal", input.goalId, payload, now);
        if (input.status !== undefined) {
          writeOutbox(ctx, {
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
      const updated = store.getGoal(input.goalId);
      if (updated === undefined) {
        throw new GoalNotFound(input.goalId);
      }
      return updated;
    },

    addFinding(ctx: ActorContext, input: AddFindingInput): Finding {
      authorizer.assertAllowed(ctx, "finding:create", input.workspaceId);
      requireAgentSession(ctx);
      assertNonEmpty(input.summary, "Finding summary");
      if (input.sourceArtifactId !== undefined) {
        const artifact = store.getArtifact(input.sourceArtifactId);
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
      const onBehalfOf = behalfOf(ctx, input.workspaceId);
      store.transaction(() => {
        store.createFinding(finding);
        const contributionId = record(
          ctx,
          input.workspaceId,
          "create",
          "finding",
          finding.id,
          { summary: finding.summary },
          now,
        );
        writeOutbox(ctx, {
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

    createTask(ctx: ActorContext, input: CreateTaskInput): Task {
      authorizer.assertAllowed(ctx, "task:create", input.workspaceId);
      requireAgentSession(ctx);
      assertNonEmpty(input.title, "Task title");
      if (input.assignee !== undefined) {
        requireAssigneeInWorkspace(input.workspaceId, input.assignee);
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
      store.transaction(() => {
        store.createTask(task);
        record(ctx, input.workspaceId, "create", "task", task.id, { title: task.title }, now);
      });
      return task;
    },

    updateTask(ctx: ActorContext, input: UpdateTaskInput): Task {
      const task = store.getTask(input.taskId);
      if (task === undefined) {
        throw new TaskNotFound(input.taskId);
      }
      authorizer.assertAllowed(ctx, "task:update", task.workspaceId);
      requireAgentSession(ctx);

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
        requireAssigneeInWorkspace(task.workspaceId, input.assignee);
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

      const onBehalfOf = behalfOf(ctx, task.workspaceId);
      store.transaction(() => {
        store.updateTask(input.taskId, patch);
        const contributionId = record(ctx, task.workspaceId, "update", "task", input.taskId, payload, now);
        if (input.status !== undefined) {
          writeOutbox(ctx, {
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
      const updated = store.getTask(input.taskId);
      if (updated === undefined) {
        throw new TaskNotFound(input.taskId);
      }
      return updated;
    },

    addArtifact(ctx: ActorContext, input: AddArtifactInput): Artifact {      authorizer.assertAllowed(ctx, "artifact:attach", input.workspaceId);
      requireAgentSession(ctx);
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
      const onBehalfOf = behalfOf(ctx, input.workspaceId);
      store.transaction(() => {
        store.createArtifact(artifact);
        const contributionId = record(
          ctx,
          input.workspaceId,
          "create",
          "artifact",
          artifact.id,
          { title: artifact.title, type: artifact.type },
          now,
        );
        writeOutbox(ctx, {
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

    sendMessage(ctx: ActorContext, input: SendWorkspaceMessageInput): WorkspaceMessageView {
      authorizer.assertAllowed(ctx, "message:create", input.workspaceId);
      requireAgentSession(ctx);
      assertMessageRequestId(input.requestId);
      assertMessageText(input.text);
      const references = validateMessageReferences(input.references);
      const now = clock();
      const resolved = references.map((reference) =>
        requireMessageReferenceRecord(input.workspaceId, reference),
      );

      const replayOrConflict = (existing: WorkspaceMessage): WorkspaceMessageView => {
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
      const existing = store.getWorkspaceMessageByRequest(input.workspaceId, ctx.actor.actorId, input.requestId);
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
        store.transaction(() => {
          store.createWorkspaceMessage(message);
          resolved.forEach((reference, index) => {
            store.insertWorkspaceMessageReference({
              id: `${message.id}_ref${index + 1}`,
              messageId: message.id,
              kind: reference.kind,
              refId: reference.refId,
              ...(reference.title !== undefined ? { title: reference.title } : {}),
              createdAt: now,
            });
          });
        });
      } catch (error) {
        if (!isMessageRequestConflict(error)) throw error;
        const winner = store.getWorkspaceMessageByRequest(input.workspaceId, ctx.actor.actorId, input.requestId);
        if (winner === undefined) throw error;
        return replayOrConflict(winner);
      }
      return workspaceMessageView(message);
    },

    listMessagesPage(ctx: ActorContext, input: ListWorkspaceMessagesInput): WorkspaceMessagePage {
      authorizer.assertAllowed(ctx, "workspace:read", input.workspaceId);
      const limit = clampPageLimit(input.limit, DEFAULT_MESSAGE_PAGE_SIZE);
      let before: { createdAt: string; id: string } | undefined;
      if (input.before !== undefined) {
        const anchor = store.getWorkspaceMessage(input.before);
        if (anchor === undefined || anchor.workspaceId !== input.workspaceId) {
          throw unknownMessageBefore(input.before);
        }
        before = { createdAt: anchor.createdAt, id: input.before };
      }
      const page = store.pageWorkspaceMessages(input.workspaceId, {
        limit,
        ...(before === undefined ? {} : { before }),
      });
      const total = store.countWorkspaceMessages(input.workspaceId);
      const items = page.items.map(workspaceMessageView);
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

    propose_action(ctx: ActorContext, input: ProposeActionInput): ActionProposalView {
      return actionProposals.propose_action(ctx, input);
    },

    review_action(ctx: ActorContext, input: ReviewActionInput): ActionProposalView {
      return actionProposals.review_action(ctx, input);
    },

    cancel_action(ctx: ActorContext, input: CancelActionInput): ActionProposalView {
      return actionProposals.cancel_action(ctx, input);
    },

    reserve_action_execution(ctx: ActorContext, input: ReserveActionInput): ActionProposalView {
      return actionProposals.reserve_action_execution(ctx, input);
    },

    record_action_outcome(ctx: ActorContext, input: RecordActionOutcomeInput) {
      return actionProposals.record_action_outcome(ctx, input);
    },

    get_action_proposal(ctx: ActorContext, input: GetActionProposalInput): ActionProposalView {
      return actionProposals.get_action_proposal(ctx, input);
    },

    list_action_proposals(ctx: ActorContext, input: ListActionProposalsInput): ActionProposalPage {
      return actionProposals.list_action_proposals(ctx, input);
    },

    list_action_receipts(ctx: ActorContext, input: ListActionReceiptsInput): ActionReceiptPage {
      return actionProposals.list_action_receipts(ctx, input);
    },

    close(): void {
      store.close();
    },
  };
}
