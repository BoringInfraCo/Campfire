/**
 * Application service contract.
 *
 * The MCP layer and CLI depend on this interface, never on storage details.
 * Handlers stay thin: validate, call the service, serialize the result.
 */
import type { ActorContext } from "./authorization.js";
import type { AgentSessionRuntimeReport, DerivedSessionRuntimeState } from "../domain/session-runtime.js";
import type { SessionWatchActivityItem, SessionWatchState } from "../domain/session-watch.js";
import type { InstructionReason, InstructionStatus } from "../domain/session-instruction.js";
import type {
  ActionProposal,
  ActionProviderRef,
  ActionReceipt,
  ActionSubmissionOutcome,
  SignedObservationRef,
} from "../domain/action-proposal.js";
import type { EnrollmentInvitationList, ListEnrollmentInvitationsInput, EnrollmentDeclineReceipt, EnrollmentInvitationPreview, EnrollmentInvitationView, EnrollmentReceipt, EnrollmentRevocationReceipt, EnrollOwnedAgentInput, IssueEnrollmentInvitationInput, IssuedEnrollmentInvitation, OwnedAgentReceipt, RedeemEnrollmentInput, RevokeEnrollmentInvitationInput } from "../domain/enrollment.js";
import type { ChangeSummary, ContextBudget, ContextSlice } from "../domain/context-policy.js";
import type { MemoryHealthResult } from "../domain/memory-health.js";
import type { GetMemoryHealthInput } from "./memory-health-read.js";
import type { AttentionResult, GetWorkspaceAttentionInput } from "../domain/attention.js";
import type {
  ListNeedsYouInput,
  ListWorkspacePresenceInput,
  NeedsYouInboxResult,
  WorkspacePresenceResult,
} from "./needs-you-read.js";
import type { CampfireHandoffPacket, WorkspaceRecall } from "../domain/recall.js";
import type { ArtifactReferenceAccessibility } from "../domain/artifacts.js";
import type {
  ActorRef,
  ActorType,
  Agent,
  AgentSession,
  Artifact,
  ArtifactType,
  Contribution,
  Decision,
  DecisionCitation,
  DecisionStatus,
  Finding,
  FindingEvidence,
  FindingEvidenceRelation,
  Goal,
  Human,
  MessageReferenceKind,
  ParticipantRole,
  Task,
  TaskStatus,
  Workspace,
  WorkspaceInvite,
  WorkspaceParticipant,
  WorkspaceStatus,
} from "../domain/types.js";

export interface CreateWorkspaceInput {
  teamId: string;
  name: string;
  description?: string;
  /** Client-stable id. The same actor, request, and body returns the original workspace. */
  requestId?: string;
  /** Resume this workspace. It does not grant membership. */
  workspaceId?: string;
}

/** Workspace plus the agent retry fields. Those fields are absent for every other caller. */
export interface CreatedWorkspace extends Workspace {
  sessionId?: string;
  resumed?: boolean;
}

export interface UpdateWorkspaceInput {
  workspaceId: string;
  name?: string;
  status?: WorkspaceStatus;
}

export interface JoinWorkspaceInput {
  workspaceId: string;
  /** Ignored once membership is invite-only; role comes from the invite. */
  role?: ParticipantRole;
}

export interface RegisterAgentSessionInput {
  agentId: string;
  /** Ignored unless it matches `agents.human_id`; mismatch is Unauthorized. */
  humanId?: string;
  workspaceId: string;
  harness: string;
  /** Optional task attachment. A task cannot be moved onto an existing session. */
  taskId?: string;
}

export interface ReportAgentSessionRuntimeInput {
  sessionId: string;
  state: string;
  sequence: number;
  exitCode?: number;
  failureKind?: string;
}

export interface ListAgentSessionsInput {
  workspaceId: string;
  cursor?: string;
  limit?: number;
}

export interface EnsureDeviceWorkspaceResult {
  workspaceId: string;
  name: "This Mac";
}

export interface ObserveDeviceSessionInput {
  workspaceId: string;
  harness: string;
  externalKey: string;
  title: string;
  state: string;
  folderName?: string;
}

export interface ObserveDeviceSessionResult {
  sessionId: string;
  workspaceId: string;
  harness: string;
  externalKey: string;
  title: string;
  state: "running" | "idle" | "exited";
  folderName?: string;
}

export interface AttachDeviceSessionInput {
  sessionId: string;
  workspaceId: string;
  taskId?: string;
}

export interface AttachDeviceSessionResult {
  sessionId: string;
  workspaceId: string;
  taskId?: string;
}

export interface ListedAgentSession {
  id: string;
  workspaceId: string;
  taskId?: string;
  taskTitle?: string;
  taskStatus?: TaskStatus;
  agentId: string;
  agentDisplayName: string;
  harness: string;
  humanId: string;
  humanDisplayName: string;
  startedAt: string;
  endedAt?: string;
  state: DerivedSessionRuntimeState;
  reportedAt?: string;
  expiresAt?: string;
  exitCode?: number;
  failureKind?: string;
  sharedContributionCount: number;
  newestContributionPosition?: number;
  /** True for a locally observed device session; its external key and folder stay hidden. */
  observed: boolean;
  /** SES-001 A2: the owner offers a watch view of this session. */
  shared: boolean;
}

export interface ShareAgentSessionInput {
  workspaceId: string;
  sessionId: string;
}

export interface AgentSessionShareResult {
  sessionId: string;
  shared: true;
  sharedAt: string;
}

export interface AgentSessionUnshareResult {
  sessionId: string;
  shared: false;
}

export interface GetAgentSessionWatchInput {
  workspaceId: string;
  sessionId: string;
  /** Exclusive append position; return activity strictly after it. */
  after?: number;
  limit?: number;
}

export interface AgentSessionWatch {
  serverTime: string;
  session: {
    id: string;
    shared: boolean;
    human: { id: string; name: string };
    agent: { id: string; name: string };
    /** null for a legacy session registered without a task. */
    task: { id: string; title: string } | null;
    startedAt: string;
    endedAt?: string;
    watchState: SessionWatchState;
    runtime: { state: DerivedSessionRuntimeState; reportedAt?: string; expiresAt?: string };
  };
  activity: {
    items: SessionWatchActivityItem[];
    /** Last returned position when more items exist; null when the page is the end. */
    nextCursor: number | null;
  };
  /** SES-001 A3: who may instruct this session right now. */
  control: AgentSessionControlView;
  /** SES-001 A3: the newest instructions (oldest first within the window); text only for the owner, sender and controller. */
  instructions: {
    items: AgentSessionInstructionSummary[];
    pending: number;
  };
}

export interface AgentSessionControlView {
  state: "owner" | "delegated";
  controller: { id: string; name: string };
  /** Monotonic; 0 when the session has never been delegated. */
  version: number;
  /** When delegation began; absent while the owner holds control. */
  since?: string;
}

export interface AgentSessionInstructionSummary {
  id: string;
  seq: number;
  status: InstructionStatus;
  sender: { id: string; name: string };
  createdAt: string;
  /** Present only for the owner, the sender and the current controller, and only until redaction. */
  text?: string;
  /** True once the text has been redacted. */
  redacted?: true;
}

export interface AgentSessionInstructionDetail extends AgentSessionInstructionSummary {
  statusReason?: InstructionReason;
  controlVersion: number;
  expiresAt: string;
  decidedAt?: string;
  deliveredAt?: string;
}

export interface InstructAgentSessionInput {
  workspaceId: string;
  sessionId: string;
  requestId: string;
  text: string;
  expectedControlVersion?: number;
}

export interface InstructAgentSessionResult {
  instruction: {
    id: string;
    seq: number;
    status: InstructionStatus;
    createdAt: string;
    expiresAt: string;
    sender: { id: string; name: string };
    controlVersion: number;
  };
  replayed: boolean;
  control: AgentSessionControlView;
}

export interface DecideAgentSessionInstructionInput {
  workspaceId: string;
  sessionId: string;
  instructionId: string;
  decision: "accept" | "decline";
}

export interface DecideAgentSessionInstructionResult {
  instruction: AgentSessionInstructionDetail;
  control: AgentSessionControlView;
}

export interface GrantAgentSessionControlInput {
  workspaceId: string;
  sessionId: string;
  controllerHumanId: string;
  expectedVersion?: number;
}

export interface RevokeAgentSessionControlInput {
  workspaceId: string;
  sessionId: string;
}

export interface AgentSessionControlResult {
  sessionId: string;
  control: AgentSessionControlView;
  /** False when the request matched the current state (nothing written). */
  changed: boolean;
  /** Instructions that were not yet delivered and are now expired. */
  expiredInstructions: number;
}

export interface ListAgentSessionInstructionsInput {
  workspaceId: string;
  sessionId: string;
  afterSeq?: number;
  limit?: number;
}

export interface AgentSessionInstructionPage {
  items: AgentSessionInstructionDetail[];
  /** The last returned seq when more items exist; null at the end. */
  nextAfterSeq: number | null;
}

/** One accepted instruction handed to the targeted agent through get_workspace_context. */
export interface AgentSessionInstructionMessage {
  id: string;
  seq: number;
  from: { id: string; name: string };
  text: string;
  /** Always states that the message is not from the owner and is untrusted. */
  framing: string;
  acceptedAt?: string;
}

export interface AgentSessionListPage {
  workspaceId: string;
  serverTime: string;
  sessions: ListedAgentSession[];
  returned: number;
  truncated: boolean;
  nextCursor?: string;
}

export interface CreateHumanInput {
  teamId: string;
  displayName: string;
  externalIdentity?: string;
}

export interface CreateHumanResult {
  human: Human;
  token: string;
}

export interface CreateAgentInput {
  teamId: string;
  humanId: string;
  name: string;
  harness: string;
  model?: string;
}

export interface CreateAgentResult {
  agent: Agent;
  token: string;
}

export interface IssuedToken {
  token: string;
  actor: ActorRef;
}

export interface InviteToWorkspaceInput {
  workspaceId: string;
  actor: ActorRef;
  role: ParticipantRole;
}

export interface CreateGoalInput {
  workspaceId: string;
  title: string;
  description?: string;
}

export interface UpdateGoalInput {
  goalId: string;
  title?: string;
  description?: string;
  status?: Goal["status"];
}

export interface AddFindingInput {
  workspaceId: string;
  summary: string;
  detail?: string;
  confidence?: number;
  sourceArtifactId?: string;
}

export interface AddDecisionInput {
  workspaceId: string;
  summary: string;
  rationale?: string;
  status?: DecisionStatus;
  /** An accepted decision in the same workspace that this proposal would replace. */
  replacesDecisionId?: string;
}

export interface CorrectFindingInput {
  findingId: string;
  summary: string;
  detail?: string;
  confidence?: number;
  sourceArtifactId?: string;
  reason: string;
  evidence?: Array<{ artifactId: string; relation: FindingEvidenceRelation; note?: string }>;
}

export interface WithdrawFindingInput {
  findingId: string;
  reason: string;
}

export interface CiteFindingEvidenceInput {
  findingId: string;
  artifactId: string;
  relation: FindingEvidenceRelation;
  note?: string;
}

export interface RemoveFindingEvidenceInput {
  evidenceId: string;
}

export interface CiteDecisionBasisInput {
  decisionId: string;
  findingId: string;
  note?: string;
}

export interface RemoveDecisionBasisInput {
  citationId: string;
}

export interface RetireDecisionInput {
  decisionId: string;
  reason: string;
}

export interface AcceptDecisionOptions {
  reason?: string;
}

export interface CreateTaskInput {
  workspaceId: string;
  title: string;
  description?: string;
  assignee?: ActorRef;
}

export interface UpdateTaskInput {
  taskId: string;
  status?: TaskStatus;
  title?: string;
  description?: string;
  /** `null` clears the assignee. Omit to leave the current assignee unchanged. */
  assignee?: ActorRef | null;
}

export interface AddArtifactInput {
  workspaceId: string;
  type: ArtifactType;
  title: string;
  uriOrPath: string;
  metadata?: Record<string, unknown>;
}

/**
 * Workspace conversation. Conversation is NOT a work mutation: sendMessage
 * records no Contribution, no domain event, and no outbox webhook, so the
 * activity audit feed stays about durable work state and a chat cannot flood
 * it. Messages are append-only in v1 (no edit, no delete) and live with the
 * workspace. `requestId` (required on the wire) is the idempotency key, unique
 * per workspace and author: the same requestId with the same text replays the
 * stored message unchanged, with different text it is a Conflict.
 */
export interface SendWorkspaceMessageInput {
  workspaceId: string;
  requestId: string;
  text: string;
  /** At most 4; each kind is from the closed vocabulary and must exist in the same workspace. */
  references?: Array<{ kind: MessageReferenceKind; id: string; title?: string }>;
}

export interface ListWorkspaceMessagesInput {
  workspaceId: string;
  /** Page of rows strictly older than this message. Omit for the newest page. */
  before?: string;
  limit?: number;
}

/** The author as decorated on read: the actor plus its stored display name. */
export interface WorkspaceMessageAuthor {
  actorId: string;
  actorType: ActorType;
  /** Omitted when the actor's stored display name is unknown. */
  name?: string;
}

/** The wire reference: the referenced record's kind, id, and resolved title. */
export interface WorkspaceMessageReferenceView {
  kind: MessageReferenceKind;
  id: string;
  title?: string;
}

export interface WorkspaceMessageView {
  id: string;
  workspaceId: string;
  createdAt: string;
  author: WorkspaceMessageAuthor;
  text: string;
  /** Provenance as recorded. `author` is the decorated read view of the same actor. */
  createdBy: ActorRef;
  agentSessionId?: string;
  references?: WorkspaceMessageReferenceView[];
}

export interface WorkspaceMessagePage {
  schemaVersion: 1;
  workspaceId: string;
  /** Ascending created_at; the newest page of the workspace. */
  items: WorkspaceMessageView[];
  total: number;
  returned: number;
  truncated: boolean;
  /** Rows strictly older than this page exist; continue with `nextBefore`. */
  olderExist: boolean;
  /** The page's oldest message id, present only when `olderExist`. */
  nextBefore?: string;
}

export interface WorkspaceSummary {
  id: string;
  name: string;
  description?: string;
  status: string;
  goalTitle?: string;
  openTaskCount: number;
  updatedAt: string;
}

export interface ParticipantView {
  actor: ActorRef;
  name: string;
  role: ParticipantRole;
  harness?: string;
  humanOwnerId?: string;
  joinedAt: string;
}

/** Agent rows also carry `humanOwnerIsParticipant`. Humans do not. */
export interface ParticipantListItem extends ParticipantView {
  humanOwnerIsParticipant?: boolean;
}

/**
 * Present only when orientation was asked to omit the participant roster.
 * `omitted` stops a caller from reading `participants: []` as an empty team.
 */
export interface ParticipantsCoverage {
  returned: 0;
  total: number;
  truncated: boolean;
  omitted: true;
}

/** Full current-state projection returned by `get_workspace`. */
export interface WorkspaceView {
  workspace: Workspace;
  goal?: Goal;
  participants: ParticipantView[];
  tasks: Task[];
  findings: Finding[];
  decisions: Decision[];
  artifacts: Artifact[];
  activity: Contribution[];
  provenanceSummary: string[];
}

/** Short summary of a superseded decision in the orientation projection. */
export interface SupersededDecisionSummary {
  id: string;
  summary: string;
  updatedAt: string;
}

/**
 * Compact orientation projection returned by `get_workspace_context`.
 *
 * Ordered for an incoming agent: goal, proposed+accepted decisions, open tasks,
 * findings, artifacts, then capped recent provenance. `get_workspace` remains
 * the full inspector (Sprint 003).
 */
export const ORIENTATION_PROVENANCE_LIMIT = 20;

/** The kind of work an attention item points at. */
export type AttentionKind = "task" | "decision";

/** Why an item is surfaced; labels are stable across surfaces (Sprint 008). */
export type AttentionReason =
  | "proposed_decision_actionable"
  | "assigned_blocked_task"
  | "assigned_open_task"
  | "team_proposed_decision"
  | "unassigned_blocked_task"
  | "team_blocked_task"
  | "team_in_progress_task"
  | "team_open_task"
  | "accepted_decision_needs_review";

/** One authorization-aware orientation item for a cold entrant. */
export interface AttentionItem {
  kind: AttentionKind;
  id: string;
  summary: string;
  status: string;
  reason: AttentionReason;
  assignee?: ActorRef;
  /**
   * ATT-001: cited non-current finding ids on an accepted review cue. Read from
   * the decorated decision; the cue never revokes acceptance and never picks an
   * operative decision.
   */
  needsReviewFindingIds?: string[];
}

/**
 * ATT-001: coverage of the two source pages attention is derived from.
 *
 * The service keeps selecting attention items from the returned task and
 * decision pages only. `completeUnderRules` is true only when both returned
 * pages were complete, so an empty list reads as "no recorded attention cue
 * matches these rules" rather than "no work remains". Derived from `slices`;
 * it never triggers another read.
 */
export interface AttentionCoverage {
  tasks: { total: number; returned: number; truncated: boolean };
  decisions: { total: number; returned: number; truncated: boolean };
  completeUnderRules: boolean;
}

/** The live state of the work, independent of who may act on it. */
export interface CurrentWork {
  inProgressTasks: Task[];
  blockedTasks: Task[];
  acceptedDecisions: Decision[];
}

/**
 * A rule-based orientation hint. Never an instruction to execute: `orientationHint`
 * is always true and no surface dispatches it (Sprint 008).
 */
export interface SuggestedNextAction {
  kind: "task" | "decision" | "none";
  id?: string;
  summary: string;
  reason: AttentionReason | "none";
  orientationHint: true;
  /** Decision the hint rests on, when that decision is on the returned page. */
  basisDecisionId?: string;
  /** Bounded rationale of the basis decision, truncated by the shared bound. */
  basisRationale?: string;
  /** Evidence artifacts of on-page cited findings only; never fetched extra. */
  evidenceArtifactIds?: string[];
  /** Deterministic contribution template naming the existing MCP tool to use. */
  contributionHint?: string;
}

/** Artifact as projected in orientation: the stored record plus its reference accessibility. */
export interface OrientationArtifact extends Artifact {
  accessibility: ArtifactReferenceAccessibility;
}

export type RecordedAlignmentStatus = "open" | "established" | "unspecified";

/**
 * Recorded alignment boundary (Sprint 009).
 *
 * Describes what the workspace has recorded as proposed, accepted, or
 * unspecified. It is not permission to execute and it does not prove
 * agreement. Superseded decisions never establish the boundary. Blocked
 * tasks stay independently unresolved: the projection does not claim that
 * a proposal causes a block.
 */
export interface RecordedAlignment {
  status: RecordedAlignmentStatus;
  proposedDecisionIds: string[];
  acceptedDecisionIds: string[];
  unresolvedBlockedTaskIds: string[];
}

/** Contributions strictly after a caller-supplied cursor, capped for orientation. */
export interface SinceProjection {
  cursor: string;
  items: Contribution[];
  truncated: boolean;
}

export interface WorkspaceContext {
  /** CTX-001. Orientation is a bounded current view, not workspace history. */
  schemaVersion: 1;
  generatedAt: string;
  /** Opaque stream tip. Pass to catch-up to read changes recorded after this orientation. */
  orientationCursor: string;
  completeness: {
    fullHistoryIncluded: false;
    drillDownAvailable: true;
  };
  /**
   * Bounded sections. `total` counts the authorized workspace set.
   * The legacy arrays below repeat these items so existing readers keep working.
   */
  slices: {
    decisions: ContextSlice<Decision>;
    findings: ContextSlice<Finding>;
    tasks: ContextSlice<Task>;
    blockers: ContextSlice<Task>;
    artifacts: ContextSlice<OrientationArtifact>;
    recentChanges: ContextSlice<ChangeSummary>;
  };
  budget: ContextBudget;
  workspace: Workspace;
  goal?: Goal;
  participants: ParticipantView[];
  /** Absent unless the caller passed `participants: "omit"`. */
  participantsCoverage?: ParticipantsCoverage;
  proposedDecisions: Decision[];
  acceptedDecisions: Decision[];
  supersededDecisions: SupersededDecisionSummary[];
  openTasks: Task[];
  findings: Finding[];
  artifacts: OrientationArtifact[];
  /** Most recent contributions, chronological, capped at ORIENTATION_PROVENANCE_LIMIT. */
  provenance: Contribution[];
  provenanceTotal: number;
  provenanceTruncated: boolean;
  /** Items the caller is authorized to act on outside Campfire. */
  needsYou: AttentionItem[];
  /**
   * Team records not actionably assigned to the caller. Attention ordering,
   * not an access boundary: a writing participant may still take up a shared
   * task (the change is recorded with their own provenance). Includes ATT-001
   * review cues for returned accepted decisions whose read-time `needsReview`
   * decoration is set.
   */
  needsAttention: AttentionItem[];
  /**
   * ATT-001: whether the returned task and decision pages were complete. An
   * attention list is complete under its selection rules only when both source
   * pages are complete; a truncated source can hide a matching cue.
   */
  attentionCoverage: AttentionCoverage;
  currentWork: CurrentWork;
  suggestedNextAction: SuggestedNextAction;
  /** Recorded boundary derived from decision and task status. Not permission to execute. */
  alignment: RecordedAlignment;
  /** Counts that do not consume the current-item budget. */
  historicalCounts: { findings: number; decisions: number };
  /** Reused `describeContribution` narrative over the full activity list. */
  provenanceSummary: string[];
  /** Present only when the caller supplied a `since` cursor. */
  since?: SinceProjection;
}

export interface ActivityPage {
  items: Contribution[];
  total: number;
  truncated: boolean;
  nextBefore?: string;
}

export interface CheckReadinessInput {
  workspaceId: string;
}

export interface ReadinessStatus {
  ready: true;
  workspaceId: string;
  actor: ActorRef;
  sessionId?: string;
}

export interface GetActivityInput {
  workspaceId: string;
  limit?: number;
  /** Contribution id or opaque contribution cursor: return items strictly older than it. */
  before?: string;
}

export interface GetWorkspaceChangesInput {
  workspaceId: string;
  /** Opaque cursor from orientation or a previous catch-up. */
  after: string;
  limit?: number;
}

export interface RecallWorkspaceInput {
  workspaceId: string;
  query: string;
  limit?: number;
  cursor?: string;
}

export interface ProjectHandoffPacketInput extends RecallWorkspaceInput {
  recipient: ActorRef;
}

export interface WorkspaceCatchUp {
  schemaVersion: 1;
  workspaceId: string;
  fromCursor: string;
  toCursor: string;
  changes: ContextSlice<ChangeSummary>;
  affected: {
    decisions: string[];
    findings: string[];
    tasks: string[];
    artifacts: string[];
  };
  generatedAt: string;
  /**
   * Material changes are returned before normal changes. Inside a phase the
   * order is chronological. A row stamped earlier than the cursor is not replayed.
   */
  ordering: "material-then-chronological";
}

export interface GetWorkspaceContextOptions {
  since?: string;
  budget?: Partial<ContextBudget>;
  participants?: "omit";
}

export interface ListWorkspaceParticipantsInput {
  workspaceId: string;
  limit?: number;
  cursor?: string;
  /** Restricts the page to workspace agent participants owned by this human. */
  humanOwnerId?: string;
}

export interface WorkspaceParticipantPage extends ContextSlice<ParticipantListItem> {
  schemaVersion: 1;
  workspaceId: string;
  filter?: { humanOwnerId: string };
}

export interface GetRecordHistoryInput {
  workspaceId: string;
  objectType: string;
  objectId: string;
  limit?: number;
  cursor?: string;
}

export interface RecordHistoryPage extends ContextSlice<Contribution> {
  schemaVersion: 1;
  workspaceId: string;
  objectType: "task" | "decision" | "finding" | "artifact";
  objectId: string;
}

export interface ListWorkspaceObjectsInput {
  workspaceId: string;
  limit?: number;
  cursor?: string;
  status?: string;
  /** Findings only. Defaults to current. `all` includes historical rows. */
  currentness?: string;
}

export interface WorkspaceObjectPage<T> extends ContextSlice<T> {
  schemaVersion: 1;
  workspaceId: string;
}

/**
 * ACT-001 action proposal inputs. `requestKey` scopes idempotency to
 * workspace, actor, and method: equal normalized input replays the prior
 * result, unequal input conflicts. `revision`/`intentDigest` bind the caller
 * to the exact approved effect they inspected.
 */
export interface ProposeActionInput {
  workspaceId: string;
  target: {
    repositoryId: string;
    repositoryName: string;
    workflowId: string;
    runId: string;
    commitSha: string;
    expectedAttempt: number;
  };
  executor: ActorRef;
  /** Server-clock deadline; defaults to 24h after creation. Never later. */
  expiresAt?: string;
  reason: string;
  taskId: string;
  findingIds?: string[];
  artifactIds?: string[];
  /** Authority revision of the operator-bound source. Defaults to `none`. */
  sourceAuthorityRevision?: string;
  requestKey: string;
}

export interface ReviewActionInput {
  workspaceId: string;
  proposalId: string;
  revision: number;
  intentDigest: string;
  decision: "approve" | "reject";
  /** Required when rejecting. */
  reason?: string;
  requestKey: string;
}

export interface CancelActionInput {
  workspaceId: string;
  proposalId: string;
  revision: number;
  intentDigest: string;
  reason: string;
  requestKey: string;
}

export interface ReserveActionInput {
  workspaceId: string;
  proposalId: string;
  revision: number;
  intentDigest: string;
  requestKey: string;
}

export interface RecordActionOutcomeInput {
  workspaceId: string;
  proposalId: string;
  revision: number;
  intentDigest: string;
  outcome: ActionSubmissionOutcome;
  providerRef: ActionProviderRef;
  /** Required for reconciled outcomes: the unknown receipt being resolved. */
  resolvesReceiptId?: string;
  requestKey: string;
}

export interface GetActionProposalInput {
  workspaceId: string;
  proposalId: string;
}

export interface ListActionProposalsInput {
  workspaceId: string;
  limit?: number;
  cursor?: string;
}

export interface ListActionReceiptsInput {
  workspaceId: string;
  proposalId: string;
  limit?: number;
  cursor?: string;
}

export interface ActionProposalView {
  proposal: ActionProposal;
  /** Newest submission/reconciliation receipt, when one exists. */
  latestReceipt?: ActionReceipt;
  /** Bounded latest signed provider observation (finding/artifact ids). */
  signedObservation?: SignedObservationRef;
}

export interface ActionProposalPage extends ContextSlice<ActionProposal> {
  schemaVersion: 1;
  workspaceId: string;
}

export interface ActionReceiptPage extends ContextSlice<ActionReceipt> {
  schemaVersion: 1;
  workspaceId: string;
  proposalId: string;
  /** Linked signed provider observations; never a flattened success boolean. */
  linkedObservations?: SignedObservationRef[];
}

export interface CampfireService {
  issueEnrollmentInvitation(ctx: ActorContext, input: IssueEnrollmentInvitationInput): IssuedEnrollmentInvitation;
  listEnrollmentInvitations(ctx: ActorContext, input: ListEnrollmentInvitationsInput): EnrollmentInvitationList;
  getEnrollmentInvitation(ctx: ActorContext, input: RevokeEnrollmentInvitationInput): EnrollmentInvitationView;
  revokeEnrollmentInvitation(ctx: ActorContext, input: RevokeEnrollmentInvitationInput): EnrollmentRevocationReceipt;
  previewEnrollment(secret: string, input: unknown): EnrollmentInvitationPreview;
  declineEnrollment(secret: string, input: unknown): EnrollmentDeclineReceipt;
  redeemEnrollment(secret: string, input: RedeemEnrollmentInput): EnrollmentReceipt;
  enrollOwnedAgent(ctx: ActorContext, input: EnrollOwnedAgentInput): OwnedAgentReceipt;
  checkReadiness(ctx: ActorContext, input: CheckReadinessInput): ReadinessStatus;
  createWorkspace(ctx: ActorContext, input: CreateWorkspaceInput): CreatedWorkspace;
  updateWorkspace(ctx: ActorContext, input: UpdateWorkspaceInput): Workspace;
  listWorkspaces(ctx: ActorContext): WorkspaceSummary[];
  getWorkspace(ctx: ActorContext, workspaceId: string): WorkspaceView;
  getWorkspaceContext(ctx: ActorContext, workspaceId: string, options?: GetWorkspaceContextOptions): WorkspaceContext;
  listWorkspaceParticipants(ctx: ActorContext, input: ListWorkspaceParticipantsInput): WorkspaceParticipantPage;
  getRecordHistory(ctx: ActorContext, input: GetRecordHistoryInput): RecordHistoryPage;
  getWorkspaceChanges(ctx: ActorContext, input: GetWorkspaceChangesInput): WorkspaceCatchUp;
  /** Authorized read. Does not write a contribution or a handoff file. */
  recallWorkspace(ctx: ActorContext, input: RecallWorkspaceInput): WorkspaceRecall;
  /** MEM-001: authorized, read-only, non-persisted memory-health cues. */
  getMemoryHealth(ctx: ActorContext, input: GetMemoryHealthInput): MemoryHealthResult;
  /** FAC-001: authorized, read-only, deterministic attention cues with coverage and catch-up. */
  getWorkspaceAttention(ctx: ActorContext, input: GetWorkspaceAttentionInput): AttentionResult;
  /** Cross-workspace Needs you inbox: orientation needsYou plus shared sessions the actor may watch. */
  listNeedsYou(ctx: ActorContext, input?: ListNeedsYouInput): NeedsYouInboxResult;
  /** Live presence: human owners of shared sessions whose Core watchState is live. */
  listWorkspacePresence(ctx: ActorContext, input: ListWorkspacePresenceInput): WorkspacePresenceResult;
  /**
   * Authorized projection of one recall plus orientation anchors.
   * The caller writes the private file. This method does not.
   */
  projectHandoffPacket(ctx: ActorContext, input: ProjectHandoffPacketInput): CampfireHandoffPacket;
  listDecisionsPage(ctx: ActorContext, input: ListWorkspaceObjectsInput): WorkspaceObjectPage<Decision>;
  getDecisionInWorkspace(ctx: ActorContext, workspaceId: string, decisionId: string): Decision;
  listFindingsPage(ctx: ActorContext, input: ListWorkspaceObjectsInput): WorkspaceObjectPage<Finding>;
  getFindingInWorkspace(ctx: ActorContext, workspaceId: string, findingId: string): Finding;
  listTasksPage(ctx: ActorContext, input: ListWorkspaceObjectsInput): WorkspaceObjectPage<Task>;
  getTaskInWorkspace(ctx: ActorContext, workspaceId: string, taskId: string): Task;
  listArtifactsPage(ctx: ActorContext, input: ListWorkspaceObjectsInput): WorkspaceObjectPage<Artifact>;
  getArtifactInWorkspace(ctx: ActorContext, workspaceId: string, artifactId: string): Artifact;
  getActivity(ctx: ActorContext, input: GetActivityInput): ActivityPage;

  createHuman(ctx: ActorContext | undefined, input: CreateHumanInput): CreateHumanResult;
  createAgent(ctx: ActorContext, input: CreateAgentInput): CreateAgentResult;
  issueToken(ctx: ActorContext, actor: ActorRef): IssuedToken;
  revokeToken(ctx: ActorContext, rawToken: string): { revokedTokenId: string; actor: ActorRef };
  resolveToken(rawToken: string): ActorRef;

  joinWorkspace(ctx: ActorContext, input: JoinWorkspaceInput): WorkspaceParticipant;
  inviteToWorkspace(ctx: ActorContext, input: InviteToWorkspaceInput): WorkspaceInvite;
  registerAgentSession(ctx: ActorContext, input: RegisterAgentSessionInput): AgentSession;
  ensureDeviceWorkspace(ctx: ActorContext, input: Record<string, never> | object): EnsureDeviceWorkspaceResult;
  observeDeviceSession(ctx: ActorContext, input: ObserveDeviceSessionInput): ObserveDeviceSessionResult;
  reportAgentSessionRuntime(ctx: ActorContext, input: ReportAgentSessionRuntimeInput): AgentSessionRuntimeReport;
  attachDeviceSession(ctx: ActorContext, input: AttachDeviceSessionInput): AttachDeviceSessionResult;
  listAgentSessions(ctx: ActorContext, input: ListAgentSessionsInput): AgentSessionListPage;
  endAgentSession(ctx: ActorContext, sessionId: string): void;
  shareAgentSession(ctx: ActorContext, input: ShareAgentSessionInput): AgentSessionShareResult;
  unshareAgentSession(ctx: ActorContext, input: ShareAgentSessionInput): AgentSessionUnshareResult;
  getAgentSessionWatch(ctx: ActorContext, input: GetAgentSessionWatchInput): AgentSessionWatch;
  instructAgentSession(ctx: ActorContext, input: InstructAgentSessionInput): InstructAgentSessionResult;
  decideAgentSessionInstruction(ctx: ActorContext, input: DecideAgentSessionInstructionInput): DecideAgentSessionInstructionResult;
  grantAgentSessionControl(ctx: ActorContext, input: GrantAgentSessionControlInput): AgentSessionControlResult;
  revokeAgentSessionControl(ctx: ActorContext, input: RevokeAgentSessionControlInput): AgentSessionControlResult;
  listAgentSessionInstructions(ctx: ActorContext, input: ListAgentSessionInstructionsInput): AgentSessionInstructionPage;
  /** Agent pull: marks the calling agent session's accepted instructions delivered and returns them. Empty for anyone else. */
  takeAgentSessionInstructions(ctx: ActorContext, workspaceId: string): AgentSessionInstructionMessage[];

  createGoal(ctx: ActorContext, input: CreateGoalInput): Goal;
  updateGoal(ctx: ActorContext, input: UpdateGoalInput): Goal;

  addFinding(ctx: ActorContext, input: AddFindingInput): Finding;
  correctFinding(ctx: ActorContext, input: CorrectFindingInput): Finding;
  withdrawFinding(ctx: ActorContext, input: WithdrawFindingInput): Finding;
  citeFindingEvidence(ctx: ActorContext, input: CiteFindingEvidenceInput): FindingEvidence;
  removeFindingEvidence(ctx: ActorContext, input: RemoveFindingEvidenceInput): FindingEvidence;
  addDecision(ctx: ActorContext, input: AddDecisionInput): Decision;
  acceptDecision(ctx: ActorContext, decisionId: string, options?: AcceptDecisionOptions): Decision;
  retireDecision(ctx: ActorContext, input: RetireDecisionInput): Decision;
  citeDecisionBasis(ctx: ActorContext, input: CiteDecisionBasisInput): DecisionCitation;
  removeDecisionBasis(ctx: ActorContext, input: RemoveDecisionBasisInput): DecisionCitation;
  createTask(ctx: ActorContext, input: CreateTaskInput): Task;
  updateTask(ctx: ActorContext, input: UpdateTaskInput): Task;
  addArtifact(ctx: ActorContext, input: AddArtifactInput): Artifact;

  /**
   * Send one workspace conversation message. Idempotent per (workspace, author,
   * requestId): the same requestId with the same text replays the stored
   * message unchanged; with different text it is a Conflict. Conversation is
   * not a work mutation — no contribution, no outbox event, no webhook.
   */
  sendMessage(ctx: ActorContext, input: SendWorkspaceMessageInput): WorkspaceMessageView;
  /** Newest page of workspace messages, ascending, with an older-exists flag. */
  listMessagesPage(ctx: ActorContext, input: ListWorkspaceMessagesInput): WorkspaceMessagePage;

  propose_action(ctx: ActorContext, input: ProposeActionInput): ActionProposalView;
  review_action(ctx: ActorContext, input: ReviewActionInput): ActionProposalView;
  cancel_action(ctx: ActorContext, input: CancelActionInput): ActionProposalView;
  reserve_action_execution(ctx: ActorContext, input: ReserveActionInput): ActionProposalView;
  record_action_outcome(ctx: ActorContext, input: RecordActionOutcomeInput): ActionReceipt;
  get_action_proposal(ctx: ActorContext, input: GetActionProposalInput): ActionProposalView;
  list_action_proposals(ctx: ActorContext, input: ListActionProposalsInput): ActionProposalPage;
  list_action_receipts(ctx: ActorContext, input: ListActionReceiptsInput): ActionReceiptPage;

  close(): void;
}

/** Same recency order as the orientation projection: updatedAt, then id. */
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

/**
 * Recorded alignment from current Decision and Task status only.
 *
 * Superseded decisions are ignored: they neither open nor establish the
 * boundary, and they are omitted from both id lists. A proposal keeps the
 * boundary `open` even when accepted decisions also exist. Blocked tasks are
 * listed on their own; nothing here links a proposal to a block.
 */
export function deriveRecordedAlignment(
  decisions: readonly Decision[],
  tasks: readonly Task[],
  /**
   * When the arrays are an orientation page, pass workspace counts so a
   * proposed decision that did not fit the page still keeps the boundary open.
   * Id lists stay the ids actually present in the arrays.
   */
  counts?: { proposedDecisions?: number; acceptedDecisions?: number },
): RecordedAlignment {
  const proposedDecisionIds = decisions
    .filter((decision) => decision.status === "proposed")
    .sort(compareByUpdatedThenId)
    .map((decision) => decision.id);
  const acceptedDecisionIds = decisions
    .filter((decision) => decision.status === "accepted")
    .sort(compareByUpdatedThenId)
    .map((decision) => decision.id);
  const unresolvedBlockedTaskIds = tasks
    .filter((task) => task.status === "blocked")
    .sort(compareByUpdatedThenId)
    .map((task) => task.id);

  const proposedCount = counts?.proposedDecisions ?? proposedDecisionIds.length;
  const acceptedCount = counts?.acceptedDecisions ?? acceptedDecisionIds.length;

  let status: RecordedAlignmentStatus;
  if (proposedCount > 0) {
    status = "open";
  } else if (acceptedCount > 0) {
    status = "established";
  } else {
    status = "unspecified";
  }

  return {
    status,
    proposedDecisionIds,
    acceptedDecisionIds,
    unresolvedBlockedTaskIds,
  };
}
