import { readFileSync } from "node:fs";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { V17_SQL } from "../../src/store/agent-session-instruction-schema.js";
import { applyMigrations, CURRENT_SCHEMA_VERSION, schemaVersion } from "../../src/store/migrations.js";
import { migrateD1 } from "../../src/worker/d1-store.js";
import { sqliteD1 } from "../helpers/sqlite-d1.js";

const NOW = "2026-11-17T00:00:00.000Z";
const FILE = new URL("../../migrations/0017_agent_session_instructions.sql", import.meta.url);
const open: Database.Database[] = [];
afterEach(() => { for (const db of open.splice(0)) db.close(); });

const cols = (db: Database.Database, table: string) =>
  (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string; notnull: number; pk: number }>);

const CONTROL = ["session_id", "workspace_id", "controller_human_id", "version", "updated_by", "updated_at"];
const INSTRUCTION = [
  "id", "session_id", "workspace_id", "seq", "sender_id", "control_version", "request_id", "body_digest", "text", "text_bytes",
  "status", "status_reason", "created_at", "expires_at", "decided_at", "decided_by", "delivered_at", "redacted_at",
];

describe("migration 0017 agent_session_instructions", () => {
  it("keeps the bundled SQL identical to the migration file", () => {
    const strip = (sql: string) => sql.split("\n").filter((line) => !line.startsWith("--")).join("\n").replace(/\s+/g, " ").trim();
    expect(strip(readFileSync(FILE, "utf8"))).toBe(strip(V17_SQL));
  });

  it("is additive, text is nullable, and the published schema version is untouched", () => {
    const db = new Database(":memory:");
    open.push(db);
    applyMigrations(db, () => NOW);
    expect(cols(db, "agent_session_control").map((c) => c.name)).toEqual(CONTROL);
    expect(cols(db, "agent_session_instructions").map((c) => c.name)).toEqual(INSTRUCTION);
    expect(cols(db, "agent_session_control").find((c) => c.name === "session_id")?.pk).toBe(1);
    expect(cols(db, "agent_session_control").find((c) => c.name === "controller_human_id")?.notnull).toBe(0);
    expect(cols(db, "agent_session_instructions").find((c) => c.name === "text")?.notnull).toBe(0);
    const unique = (db.prepare("PRAGMA index_list(agent_session_instructions)").all() as Array<{ name: string; unique: number }>).filter((i) => i.unique === 1);
    const shapes = unique.map((i) => (db.prepare(`PRAGMA index_info(${i.name})`).all() as Array<{ name: string }>).map((c) => c.name).join(","));
    expect(shapes.filter((shape) => shape !== "id").sort()).toEqual(["session_id,sender_id,request_id", "session_id,seq"]);
    expect((db.prepare("PRAGMA index_info(idx_agent_session_instructions_status)").all() as Array<{ name: string }>).map((c) => c.name)).toEqual(["workspace_id", "session_id", "status", "seq"]);
    expect(schemaVersion(db)).toBe(CURRENT_SCHEMA_VERSION);
    expect(CURRENT_SCHEMA_VERSION).toBe(11);
  });

  it("refuses a status or reason outside the allowlist", () => {
    const db = new Database(":memory:");
    open.push(db);
    applyMigrations(db, () => NOW);
    db.pragma("foreign_keys = OFF");
    const insert = (status: string, reason: string | null, seq = 1) => db.prepare(
      "INSERT INTO agent_session_instructions (id, session_id, workspace_id, seq, sender_id, control_version, request_id, body_digest, text, text_bytes, status, status_reason, created_at, expires_at) VALUES (?, 's', 'w', ?, 'h', 0, ?, 'd', 't', 1, ?, ?, ?, ?)",
    ).run(`i${seq}${status}`, seq, `r${seq}${status}`, status, reason, NOW, NOW);
    expect(() => insert("sent", null)).toThrow(/CHECK/);
    expect(() => insert("accepted", "because I said so")).toThrow(/CHECK/);
    expect(() => insert("accepted", "auto_accepted")).not.toThrow();
  });

  it("applies to a 0016-era database that holds data and leaves every existing row untouched", () => {
    const db = new Database(":memory:");
    open.push(db);
    applyMigrations(db, () => NOW);
    db.pragma("foreign_keys = OFF");
    db.exec("DROP INDEX idx_agent_session_instructions_status; DROP TABLE agent_session_instructions; DROP TABLE agent_session_control");
    expect(cols(db, "agent_session_control")).toEqual([]);
    db.prepare("INSERT INTO agent_session_shares (session_id, workspace_id, shared_by, shared_at) VALUES ('ses_1','w','hum',?)").run(NOW);
    db.prepare("INSERT INTO workspace_create_session_claims (agent_id, workspace_id, session_id, created_at) VALUES ('a','w','s',?)").run(NOW);
    const before = {
      shares: db.prepare("SELECT * FROM agent_session_shares").all(),
      claims: db.prepare("SELECT * FROM workspace_create_session_claims").all(),
      versions: db.prepare("SELECT version FROM schema_migrations ORDER BY version").all(),
    };
    applyMigrations(db, () => NOW);
    applyMigrations(db, () => NOW);
    expect(cols(db, "agent_session_control")).toHaveLength(6);
    expect(cols(db, "agent_session_instructions")).toHaveLength(18);
    expect(db.prepare("SELECT COUNT(*) AS n FROM agent_session_instructions").get()).toEqual({ n: 0 });
    expect({
      shares: db.prepare("SELECT * FROM agent_session_shares").all(),
      claims: db.prepare("SELECT * FROM workspace_create_session_claims").all(),
      versions: db.prepare("SELECT version FROM schema_migrations ORDER BY version").all(),
    }).toEqual(before);
  });

  it("creates the tables on a fresh D1 and applies the 0017 file to a 0016 D1 with data, twice", async () => {
    const adapter = sqliteD1();
    open.push(adapter.database);
    await migrateD1(adapter.binding);
    expect(cols(adapter.database, "agent_session_instructions").map((c) => c.name)).toEqual(INSTRUCTION);
    const db = adapter.database;
    db.pragma("foreign_keys = OFF");
    db.exec("DROP INDEX idx_agent_session_instructions_status; DROP TABLE agent_session_instructions; DROP TABLE agent_session_control");
    db.exec(`INSERT INTO agent_session_shares (session_id, workspace_id, shared_by, shared_at) VALUES ('ses_1','w','hum','${NOW}')`);
    const before = db.prepare("SELECT * FROM agent_session_shares").all();
    const file = readFileSync(FILE, "utf8");
    await adapter.binding.exec(file);
    await adapter.binding.exec(file);
    expect(cols(db, "agent_session_control").map((c) => c.name)).toEqual(CONTROL);
    expect(cols(db, "agent_session_instructions").map((c) => c.name)).toEqual(INSTRUCTION);
    expect(db.prepare("SELECT * FROM agent_session_shares").all()).toEqual(before);
  });
});
