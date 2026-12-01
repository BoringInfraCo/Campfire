/**
 * Campfire domain model (Sprint 001).
 *
 * These types are deliberately harness-independent. See AGENTS.md and
 * docs/ARCHITECTURE.md. Object provenance is modelled by `Provenance` and is
 * required on every meaningful contribution.
 */

export type ActorType = "human" | "agent";

/** A reference to a human or agent actor. Never collapses the actor type. */
export interface ActorRef {
  actorId: string;
  actorType: ActorType;
}

export type WorkspaceStatus = "active" | "completed" | "archived";
export type GoalStatus = "active" | "completed" | "abandoned";
export type TaskStatus = "open" | "in_progress" | "blocked" | "completed";
export type DecisionStatus = "proposed" | "accepted" | "superseded";
/** Whether a finding is what the workspace currently believes. */
export type FindingCurrentness = "current" | "superseded" | "withdrawn";
/**
 * The closed evidence-relation vocabulary (COR-001). Exported as a value so
 * every boundary — the service validator and the MCP input schemas — enumerates
 * the same set instead of drifting.
 */
export const FINDING_EVIDENCE_RELATIONS = ["supports", "contradicts"] as const;
export type FindingEvidenceRelation = (typeof FINDING_EVIDENCE_RELATIONS)[number];
export type FindingTransitionKind = "superseded" | "withdrawn";
/**
 * The closed workspace-message reference vocabulary. Exported as a value so the
 * service validator, the HTTP dispatch, and tests enumerate the same set
 * instead of drifting.
 */
export const MESSAGE_REFERENCE_KINDS = ["task", "decision", "finding", "artifact", "agent_session"] as const;
export type MessageReferenceKind = (typeof MESSAGE_REFERENCE_KINDS)[number];
export type DecisionTransitionKind = "superseded" | "rejected";
export type ParticipantRole = "owner" | "member" | "agent" | "viewer";

export type ArtifactType =
  | "file"
  | "pull_request"
  | "commit"
  | "log"
  | "trace"
  | "document"
  | "deployment"
  | "screenshot"
  | "report"
  | "other";

/** Who or what produced a contribution, in which session, and when. */
export interface Provenance {
  createdBy: ActorRef;
  /** Present when the contribution was produced through an agent session. */
  agentSessionId?: string;
  createdAt: string;
}

export interface Organization {
  id: string;
  name: string;
  createdAt: string;
}

export interface Team {
  id: string;
  organizationId: string;
  name: string;
  createdAt: string;
}

export interface Human {
  id: string;
  teamId: string;
  displayName: string;
  externalIdentity?: string;
  createdAt: string;
}

/**
 * An agent identity. Distinct from a model or a session. May be owned by a
 * human (`humanId`) or, later, by an organization.
 */
export interface Agent {
  id: string;
  teamId: string;
  humanId?: string;
  name: string;
  harness: string;
  model?: string;
  instanceMetadata?: Record<string, unknown>;
  createdAt: string;
}

/** A single run of an agent inside a workspace for a specific human. */
export interface AgentSession {
  id: string;
  agentId: string;
  humanId: string;
  workspaceId: string;
  /** Set when the session is attached to one task. Omitted by older callers. */
  taskId?: string;
  harness: string;
  startedAt: string;
  endedAt?: string;
  /** Stable local mirror key. Not published. */
  externalKey?: string;
  /** Title observed from the harness. Not a path. */
  observedTitle?: string;
  /** Last path component only. Not published. */
  folderName?: string;
}

export interface Workspace {
  id: string;
  teamId: string;
  name: string;
  description?: string;
  status: WorkspaceStatus;
  createdBy: ActorRef;
  createdAt: string;
  updatedAt: string;
}

export interface WorkspaceParticipant {
  workspaceId: string;
  actor: ActorRef;
  role: ParticipantRole;
  joinedAt: string;
}

export interface Goal extends Provenance {
  id: string;
  workspaceId: string;
  title: string;
  description?: string;
  status: GoalStatus;
  updatedAt: string;
}

export interface Task extends Provenance {
  id: string;
  workspaceId: string;
  title: string;
  description?: string;
  status: TaskStatus;
  assignee?: ActorRef;
  updatedAt: string;
}

export interface Finding extends Provenance {
  id: string;
  workspaceId: string;
  summary: string;
  detail?: string;
  confidence?: number;
  sourceArtifactId?: string;
  /**
   * Reads from the store always set this. A write may omit it; the store
   * records `current`. Historical text is never rewritten in place.
   */
  currentness?: FindingCurrentness;
  predecessorId?: string;
  successorId?: string;
  correctionReason?: string;
  correctedBy?: ActorRef;
  correctedSessionId?: string;
  correctedAt?: string;
  /** Read decoration. Evidence rows live in their own table. */
  evidence?: FindingEvidence[];
}

/** One artifact's relationship to a finding. The artifact stays a typed reference. */
export interface FindingEvidence {
  id: string;
  workspaceId: string;
  findingId: string;
  artifactId: string;
  relation: FindingEvidenceRelation;
  note?: string;
  createdBy: ActorRef;
  agentSessionId?: string;
  createdAt: string;
}

export interface Decision extends Provenance {
  id: string;
  workspaceId: string;
  summary: string;
  rationale?: string;
  status: DecisionStatus;
  approvedBy?: ActorRef;
  updatedAt: string;
  predecessorId?: string;
  successorId?: string;
  supersedeReason?: string;
  supersededBy?: ActorRef;
  supersededSessionId?: string;
  supersededAt?: string;
  /** Read decoration. Citation rows live in their own table. */
  citations?: DecisionCitation[];
  /**
   * Computed at read time when a current decision cites a finding that is no
   * longer current. Not stored, and not a lifecycle change.
   */
  needsReview?: true;
  needsReviewFindingIds?: string[];
}

/** A decision's cited finding. Citation does not validate or revoke the decision. */
export interface DecisionCitation {
  id: string;
  workspaceId: string;
  decisionId: string;
  findingId: string;
  note?: string;
  createdBy: ActorRef;
  agentSessionId?: string;
  createdAt: string;
}

export interface Artifact extends Provenance {
  id: string;
  workspaceId: string;
  type: ArtifactType;
  title: string;
  uriOrPath: string;
  metadata?: Record<string, unknown>;
}

/**
 * One workspace message. Conversation, not a work mutation: sending a message
 * records no Contribution, no domain event, and no outbox webhook, so the
 * activity audit feed stays about durable work state. Append-only in v1: there
 * is no edit and no delete, and messages live with the workspace (workspace
 * deletion cascades). `createdBy`/`agentSessionId`/`createdAt` are the
 * provenance; the read view decorates `author` with the actor's stored display
 * name and attaches reference rows from `workspace_message_references`.
 */
export interface WorkspaceMessage extends Provenance {
  id: string;
  workspaceId: string;
  text: string;
  /**
   * The send's idempotency key, stored but not part of the read wire shape:
   * unique per workspace and author, so a replay returns the original message
   * and a changed text conflicts.
   */
  requestId?: string;
  /** Read decoration. Reference rows live in their own table. */
  references?: MessageReference[];
}

/** A message's pointer at one shared record. `refId` is the referenced record's id. */
export interface MessageReference {
  id: string;
  messageId: string;
  kind: MessageReferenceKind;
  refId: string;
  title?: string;
  createdAt: string;
}

export type ContributionAction =
  | "create"
  | "update"
  | "join"
  | "register_session"
  | "read";

export type ContributionObjectType =
  | "workspace"
  | "goal"
  | "task"
  | "finding"
  | "decision"
  | "artifact"
  | "participant"
  | "agent_session"
  | "enrollment_invitation"
  | "invite"
  | "action_proposal"
  | "action_receipt";

/** SHA-256 hash of a raw actor token. The secret itself is never persisted. */
export interface ActorToken {
  id: string;
  actor: ActorRef;
  tokenHash: string;
  createdAt: string;
  revokedAt?: string;
}

/** Invite-only workspace membership. Role is taken from the invite on consume. */
export interface WorkspaceInvite {
  id: string;
  workspaceId: string;
  actor: ActorRef;
  role: ParticipantRole;
  invitedBy: ActorRef;
  createdAt: string;
  consumedAt?: string;
}

/** Append-only record describing a meaningful mutation. */
export interface Contribution {
  id: string;
  workspaceId: string;
  actor: ActorRef;
  agentSessionId?: string;
  action: ContributionAction;
  objectType: ContributionObjectType;
  objectId: string;
  payload?: Record<string, unknown>;
  /** Per-workspace 1-based append order. The store assigns it; ids are not monotonic. */
  appendPosition: number;
  createdAt: string;
}

/** A contribution before the store assigns `appendPosition`. */
export type NewContribution = Omit<Contribution, "appendPosition">;
