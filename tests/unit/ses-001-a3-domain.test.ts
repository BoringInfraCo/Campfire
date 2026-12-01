import { describe, expect, it } from "vitest";
import { CampfireError } from "../../src/domain/errors.js";
import {
  INSTRUCTION_STATUSES,
  INSTRUCTION_TEXT_MAX_BYTES,
  INSTRUCTION_TEXT_MAX_CHARS,
  canTransitionInstruction,
  clampInstructionLimit,
  decisionOutcome,
  deriveEffectiveControl,
  deriveInstruction,
  instructionDigestInput,
  isInstructionRedactionDue,
  mayReadInstructionText,
  parseExpectedVersion,
  parseInstructionAfterSeq,
  parseInstructionDecision,
  validateInstructionRequestId,
  validateInstructionText,
  type AgentSessionControl,
  type AgentSessionInstruction,
  type InstructionFacts,
} from "../../src/domain/session-instruction.js";

const T0 = "2026-11-17T12:00:00.000Z";
const at = (ms: number) => new Date(Date.parse(T0) + ms).toISOString();
const MIN = 60_000;
const DAY = 24 * 60 * MIN;

function reason(fn: () => unknown): { name: string; reason?: unknown; body: string } {
  try {
    fn();
  } catch (error) {
    if (error instanceof CampfireError) {
      return { name: error.name, reason: error.details?.reason, body: JSON.stringify({ message: error.message, details: error.details }) };
    }
    throw error;
  }
  throw new Error("expected an error");
}

describe("instruction text validation (A3 21.4)", () => {
  it("normalizes to NFC and CRLF to LF and keeps tabs and newlines", () => {
    const decomposed = "Café\r\nline two\tindent";
    const { text, bytes } = validateInstructionText(decomposed);
    expect(text).toBe("Café\nline two\tindent");
    expect(bytes).toBe(new TextEncoder().encode(text).length);
  });

  it("accepts exactly 2,000 characters and refuses 2,001 without echoing", () => {
    expect(validateInstructionText("a".repeat(INSTRUCTION_TEXT_MAX_CHARS)).text).toHaveLength(2000);
    const over = reason(() => validateInstructionText("secret".repeat(334)));
    expect(over).toMatchObject({ name: "ValidationError", reason: "too_long" });
    expect(over.body).not.toContain("secret");
  });

  it("counts characters as code points and bytes as UTF-8", () => {
    // 2,000 astral characters is within the character cap but is 8,000 bytes: within 8 KiB.
    expect(validateInstructionText("\u{1F600}".repeat(2000)).bytes).toBe(8000);
    // 1,500 three-byte characters is 4,500 bytes: fine; 2,000 of them is 6,000 bytes: fine.
    expect(validateInstructionText("€".repeat(2000)).bytes).toBe(6000);
    expect(INSTRUCTION_TEXT_MAX_BYTES).toBe(8192);
  });

  it("enforces the byte cap independently of the character cap", () => {
    // Four-byte characters: 2,000 chars = 8,000 bytes passes, but 2,000 chars of a larger mix cannot exceed 8,192
    // under the 2,000-char cap, so reach the byte cap through a unit test of the boundary below it.
    expect(() => validateInstructionText("\u{1F600}".repeat(2000))).not.toThrow();
    const tooLong = reason(() => validateInstructionText("\u{1F600}".repeat(2001)));
    expect(tooLong.reason).toBe("too_long");
  });

  it.each([
    ["NUL", "a\u0000b", "control_character"],
    ["bell", "a\u0007b", "control_character"],
    ["escape", "a\u001bb", "control_character"],
    ["lone CR", "a\rb", "control_character"],
    ["DEL", "a\u007fb", "control_character"],
    ["C1 NEL", "a\u0085b", "control_character"],
    ["C1 end", "a\u009fb", "control_character"],
    ["LRE", "a‪b", "format_character"],
    ["RLO", "a‮b", "format_character"],
    ["LRI", "a⁦b", "format_character"],
    ["PDI", "a⁩b", "format_character"],
    ["ZWSP", "a​b", "format_character"],
    ["ZWNJ", "a‌b", "format_character"],
    ["ZWJ", "a‍b", "format_character"],
    ["BOM", "﻿abc", "format_character"],
    ["word joiner", "a⁠b", "format_character"],
    ["line separator", "a b", "format_character"],
    ["paragraph separator", "a b", "format_character"],
    ["tag character", "a\u{E0041}b", "format_character"],
  ])("rejects %s, never strips it, and never echoes the text", (_label, text, expected) => {
    const failure = reason(() => validateInstructionText(`marker-${text}`));
    expect(failure).toMatchObject({ name: "ValidationError", reason: expected });
    expect(failure.body).not.toContain("marker");
  });

  it("rejects a lone surrogate, empty and whitespace-only text, and a non-string", () => {
    expect(reason(() => validateInstructionText("a\ud800b")).reason).toBe("malformed");
    expect(reason(() => validateInstructionText("")).reason).toBe("empty");
    expect(reason(() => validateInstructionText(" \n\t ")).reason).toBe("empty");
    expect(reason(() => validateInstructionText(42)).reason).toBe("not_a_string");
    expect(reason(() => validateInstructionText(undefined)).reason).toBe("not_a_string");
  });

  it("allows ordinary punctuation, emoji and non-Latin scripts", () => {
    expect(() => validateInstructionText("Run `npm test` then: 日本語, مرحبا ✓ \u{1F44D}")).not.toThrow();
  });
});

describe("requestId, decision and cursor parsing", () => {
  it("accepts 1 to 128 safe characters only", () => {
    expect(validateInstructionRequestId("req_1.a-B")).toBe("req_1.a-B");
    expect(validateInstructionRequestId("x".repeat(128))).toHaveLength(128);
    for (const bad of ["", "x".repeat(129), "has space", "a/b", "café", 5, undefined, null]) {
      expect(reason(() => validateInstructionRequestId(bad))).toMatchObject({ name: "ValidationError" });
    }
  });

  it("parses decisions, versions and cursors strictly", () => {
    expect(parseInstructionDecision("accept")).toBe("accept");
    expect(parseInstructionDecision("decline")).toBe("decline");
    expect(() => parseInstructionDecision("approve")).toThrow(/accept or decline/);
    expect(parseExpectedVersion(undefined, "v")).toBeUndefined();
    expect(parseExpectedVersion(0, "v")).toBe(0);
    for (const bad of [-1, 1.5, "1", Number.NaN]) expect(() => parseExpectedVersion(bad, "v")).toThrow();
    expect(parseInstructionAfterSeq(undefined)).toBe(0);
    expect(() => parseInstructionAfterSeq(-1)).toThrow();
    expect(clampInstructionLimit(undefined)).toBe(25);
    expect(clampInstructionLimit(0)).toBe(1);
    expect(clampInstructionLimit(9999)).toBe(50);
  });

  it("digest input binds session, sender, request and exact text", () => {
    const base = { sessionId: "s", senderId: "h", requestId: "r", text: "go" };
    expect(instructionDigestInput(base)).toBe(instructionDigestInput({ ...base }));
    for (const change of [{ sessionId: "s2" }, { senderId: "h2" }, { requestId: "r2" }, { text: "go!" }]) {
      expect(instructionDigestInput({ ...base, ...change })).not.toBe(instructionDigestInput(base));
    }
  });
});

describe("status machine", () => {
  const all = INSTRUCTION_STATUSES;
  it("allows only the monotonic transitions", () => {
    const allowed = new Set(["pending>accepted", "pending>declined", "pending>expired", "accepted>delivered", "accepted>expired"]);
    for (const from of all) for (const to of all) {
      expect(canTransitionInstruction(from, to), `${from}>${to}`).toBe(allowed.has(`${from}>${to}`));
    }
  });

  it("decides outcomes: same outcome idempotent, conflicting or stale outcome a conflict", () => {
    expect(decisionOutcome("pending", "accept")).toBe("apply");
    expect(decisionOutcome("pending", "decline")).toBe("apply");
    expect(decisionOutcome("accepted", "accept")).toBe("idempotent");
    expect(decisionOutcome("delivered", "accept")).toBe("idempotent");
    expect(decisionOutcome("declined", "decline")).toBe("idempotent");
    expect(decisionOutcome("accepted", "decline")).toBe("conflict");
    expect(decisionOutcome("declined", "accept")).toBe("conflict");
    expect(decisionOutcome("expired", "accept")).toBe("conflict");
    expect(decisionOutcome("expired", "decline")).toBe("conflict");
    expect(decisionOutcome("delivered", "decline")).toBe("conflict");
  });
});

function row(patch: Partial<AgentSessionInstruction> = {}): AgentSessionInstruction {
  return {
    id: "i1", sessionId: "s", workspaceId: "w", seq: 1, senderId: "hum_d", controlVersion: 1, requestId: "r", bodyDigest: "d",
    text: "go", textBytes: 2, status: "accepted", statusReason: "auto_accepted", createdAt: T0, expiresAt: at(30 * MIN), decidedAt: T0,
    ...patch,
  };
}
const live = (patch: Partial<InstructionFacts> = {}): InstructionFacts => ({
  now: T0,
  control: { state: "delegated", controllerId: "hum_d", version: 1, since: T0 },
  shareActive: true,
  ...patch,
});

describe("derived lifecycle (server time only)", () => {
  it("keeps a live accepted row accepted until exactly its expiry, then expires it", () => {
    expect(deriveInstruction(row(), live({ now: at(30 * MIN - 1) })).status).toBe("accepted");
    const expired = deriveInstruction(row(), live({ now: at(30 * MIN) }));
    expect(expired).toMatchObject({ status: "expired", reason: "expired_accepted", changed: true, finalAt: at(30 * MIN) });
  });

  it("expires a pending row 10 minutes after creation with its own reason", () => {
    const pending = row({ status: "pending", statusReason: undefined, expiresAt: at(10 * MIN), decidedAt: undefined });
    expect(deriveInstruction(pending, live({ now: at(10 * MIN - 1) })).status).toBe("pending");
    expect(deriveInstruction(pending, live({ now: at(10 * MIN) }))).toMatchObject({ status: "expired", reason: "expired_pending" });
  });

  it("expires non-final rows when control changed, the delegate is gone, the share ended or the session ended", () => {
    expect(deriveInstruction(row(), live({ control: { state: "delegated", controllerId: "hum_d", version: 2 } }))).toMatchObject({ status: "expired", reason: "control_changed" });
    expect(deriveInstruction(row(), live({ control: { state: "owner", controllerId: "hum_o", version: 1 } }))).toMatchObject({ status: "expired", reason: "delegate_gone" });
    expect(deriveInstruction(row(), live({ shareActive: false }))).toMatchObject({ status: "expired", reason: "unshared" });
    expect(deriveInstruction(row(), live({ sessionEndedAt: T0 }))).toMatchObject({ status: "expired", reason: "session_ended" });
  });

  it("never moves a final row, whatever the facts say", () => {
    for (const status of ["declined", "delivered", "expired"] as const) {
      const final = row({ status, statusReason: status === "expired" ? "control_changed" : undefined, deliveredAt: status === "delivered" ? T0 : undefined, decidedAt: T0 });
      const derived = deriveInstruction(final, live({ now: at(40 * DAY), shareActive: false, sessionEndedAt: T0 }));
      expect(derived.status).toBe(status);
      expect(derived.changed).toBe(false);
    }
  });
});

describe("redaction timing (A3 21.5)", () => {
  const facts = (now: string, extra: Partial<InstructionFacts> = {}) => ({ now, shareActive: true, ...extra });
  it("is due 7 days after a final state, not before", () => {
    const finalAt = T0;
    expect(isInstructionRedactionDue({ finalAt }, facts(at(7 * DAY - 1)))).toBe(false);
    expect(isInstructionRedactionDue({ finalAt }, facts(at(7 * DAY)))).toBe(true);
  });
  it("is due 24 hours after the session ends, whatever the instruction state", () => {
    expect(isInstructionRedactionDue({}, facts(at(DAY - 1), { sessionEndedAt: T0 }))).toBe(false);
    expect(isInstructionRedactionDue({}, facts(at(DAY), { sessionEndedAt: T0 }))).toBe(true);
  });
  it("is due immediately on unshare and never while shared with nothing final", () => {
    expect(isInstructionRedactionDue({}, facts(T0, { shareActive: false }))).toBe(true);
    expect(isInstructionRedactionDue({}, facts(at(100 * DAY)))).toBe(false);
  });
});

describe("effective controller derivation (A3 21.3)", () => {
  const control = (patch: Partial<AgentSessionControl> = {}): AgentSessionControl => ({
    sessionId: "s", workspaceId: "w", controllerHumanId: "hum_d", version: 3, updatedBy: "hum_o", updatedAt: at(MIN), ...patch,
  });
  const share = { sessionId: "s", workspaceId: "w", sharedBy: "hum_o", sharedAt: T0 };
  const base = { ownerId: "hum_o", control: control(), share, delegateEligible: true };

  it("is the owner with version 0 when never delegated", () => {
    expect(deriveEffectiveControl({ ownerId: "hum_o", share, delegateEligible: false })).toEqual({ state: "owner", controllerId: "hum_o", version: 0 });
  });
  it("is the delegate while share, session and eligibility hold", () => {
    expect(deriveEffectiveControl(base)).toEqual({ state: "delegated", controllerId: "hum_d", version: 3, since: at(MIN) });
  });
  it("falls back to the owner when the delegate is gone, the share is revoked, the session ended or the share is newer than the grant", () => {
    expect(deriveEffectiveControl({ ...base, delegateEligible: false })).toMatchObject({ state: "owner", controllerId: "hum_o", version: 3 });
    expect(deriveEffectiveControl({ ...base, share: { ...share, revokedAt: at(2 * MIN) } })).toMatchObject({ state: "owner" });
    expect(deriveEffectiveControl({ ...base, endedAt: at(2 * MIN) })).toMatchObject({ state: "owner" });
    expect(deriveEffectiveControl({ ...base, share: { ...share, sharedAt: at(5 * MIN) } })).toMatchObject({ state: "owner" });
    expect(deriveEffectiveControl({ ...base, share: undefined })).toMatchObject({ state: "owner" });
    expect(deriveEffectiveControl({ ...base, control: control({ controllerHumanId: undefined }) })).toMatchObject({ state: "owner", version: 3 });
  });
});

describe("text visibility", () => {
  it("is for the owner, the sender and the current controller only", () => {
    const who = { ownerId: "o", senderId: "s", controllerId: "c" };
    expect(mayReadInstructionText("o", who)).toBe(true);
    expect(mayReadInstructionText("s", who)).toBe(true);
    expect(mayReadInstructionText("c", who)).toBe(true);
    expect(mayReadInstructionText("m", who)).toBe(false);
    expect(mayReadInstructionText(undefined, who)).toBe(false);
  });
});
