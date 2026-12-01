import { readFileSync } from "node:fs";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { CONVERSATION_SCHEMA_SQL } from "../../src/store/conversation-schema.js";
import { applyMigrations, CURRENT_SCHEMA_VERSION, schemaVersion } from "../../src/store/migrations.js";
import { migrateD1 } from "../../src/worker/d1-store.js";
import { sqliteD1 } from "../helpers/sqlite-d1.js";

const NOW = "2026-01-01T00:00:00.000Z";
const FILE = new URL("../../migrations/0018_workspace_messages.sql", import.meta.url);
const open: Database.Database[] = [];
afterEach(() => { for (const db of open.splice(0)) db.close(); });

const MESSAGE_COLUMNS = [
  "id", "workspace_id", "text", "request_id", "created_by_actor_id", "created_by_actor_type",
  "agent_session_id", "created_at",
];
const REFERENCE_COLUMNS = ["id", "message_id", "kind", "ref_id", "title", "created_at"];

describe("migration 0018 workspace_messages", () => {
  it("keeps the bundled SQL identical to the migration file", () => {
    const strip = (sql: string) => sql.split("\n").filter((line) => !line.startsWith("--")).join("\n").replace(/\s+/g, " ").trim();
    expect(strip(readFileSync(FILE, "utf8"))).toBe(strip(CONVERSATION_SCHEMA_SQL));
  });

  it("is additive, the request key is unique per workspace and author, and the published schema version is untouched", () => {
    const db = new Database(":memory:");
    open.push(db);
    applyMigrations(db, () => NOW);
    expect((db.prepare("PRAGMA table_info(workspace_messages)").all() as Array<{ name: string }>).map((c) => c.name)).toEqual(MESSAGE_COLUMNS);
    expect((db.prepare("PRAGMA table_info(workspace_message_references)").all() as Array<{ name: string }>).map((c) => c.name)).toEqual(REFERENCE_COLUMNS);
    const unique = (db.prepare("PRAGMA index_list(workspace_messages)").all() as Array<{ name: string; unique: number }>).filter((i) => i.unique === 1);
    const shapes = unique.map((i) => (db.prepare(`PRAGMA index_info(${i.name})`).all() as Array<{ name: string }>).map((c) => c.name).join(","));
    expect(shapes.filter((shape) => shape !== "id").sort()).toEqual(["workspace_id,created_by_actor_id,request_id"]);
    expect((db.prepare("PRAGMA index_info(idx_workspace_messages_workspace)").all() as Array<{ name: string }>).map((c) => c.name)).toEqual(["workspace_id", "created_at"]);
    expect((db.prepare("PRAGMA index_info(idx_workspace_message_references_message)").all() as Array<{ name: string }>).map((c) => c.name)).toEqual(["message_id"]);
    expect(schemaVersion(db)).toBe(CURRENT_SCHEMA_VERSION);
    expect(CURRENT_SCHEMA_VERSION).toBe(11);
  });

  it("refuses a reference kind outside the closed vocabulary", () => {
    const db = new Database(":memory:");
    open.push(db);
    applyMigrations(db, () => NOW);
    db.pragma("foreign_keys = OFF");
    db.prepare(
      "INSERT INTO workspace_messages (id, workspace_id, text, request_id, created_by_actor_id, created_by_actor_type, agent_session_id, created_at) VALUES ('m1', 'w', 't', 'r', 'hum', 'human', NULL, ?)",
    ).run(NOW);
    expect(() =>
      db.prepare(
        "INSERT INTO workspace_message_references (id, message_id, kind, ref_id, title, created_at) VALUES ('mr1', 'm1', 'transcript', 'x', NULL, ?)",
      ).run(NOW),
    ).toThrow(/CHECK/);
    expect(() =>
      db.prepare(
        "INSERT INTO workspace_message_references (id, message_id, kind, ref_id, title, created_at) VALUES ('mr2', 'm1', 'task', 'task_1', NULL, ?)",
      ).run(NOW),
    ).not.toThrow();
  });

  it("applies to a 0017-era database that holds data and leaves every existing row untouched", () => {
    const db = new Database(":memory:");
    open.push(db);
    applyMigrations(db, () => NOW);
    db.pragma("foreign_keys = OFF");
    db.exec("DROP INDEX idx_workspace_messages_request; DROP TABLE workspace_message_references; DROP TABLE workspace_messages");
    expect((db.prepare("PRAGMA table_info(workspace_messages)").all() as unknown[])).toEqual([]);
    db.prepare("INSERT INTO agent_session_shares (session_id, workspace_id, shared_by, shared_at) VALUES ('ses_1','w','hum',?)").run(NOW);
    const before = {
      shares: db.prepare("SELECT * FROM agent_session_shares").all(),
      versions: db.prepare("SELECT version FROM schema_migrations ORDER BY version").all(),
    };
    applyMigrations(db, () => NOW);
    applyMigrations(db, () => NOW);
    expect((db.prepare("PRAGMA table_info(workspace_messages)").all() as Array<{ name: string }>).map((c) => c.name)).toEqual(MESSAGE_COLUMNS);
    expect(db.prepare("SELECT COUNT(*) AS n FROM workspace_messages").get()).toEqual({ n: 0 });
    expect({
      shares: db.prepare("SELECT * FROM agent_session_shares").all(),
      versions: db.prepare("SELECT version FROM schema_migrations ORDER BY version").all(),
    }).toEqual(before);
  });

  it("creates the tables on a fresh D1 and applies the 0018 file to a D1 with data, twice", async () => {
    const adapter = sqliteD1();
    open.push(adapter.database);
    await migrateD1(adapter.binding);
    expect((adapter.database.prepare("PRAGMA table_info(workspace_messages)").all() as Array<{ name: string }>).map((c) => c.name)).toEqual(MESSAGE_COLUMNS);
    const db = adapter.database;
    db.pragma("foreign_keys = OFF");
    db.exec("DROP INDEX idx_workspace_messages_request; DROP TABLE workspace_message_references; DROP TABLE workspace_messages");
    db.exec(`INSERT INTO agent_session_shares (session_id, workspace_id, shared_by, shared_at) VALUES ('ses_1','w','hum','${NOW}')`);
    const before = db.prepare("SELECT * FROM agent_session_shares").all();
    const file = readFileSync(FILE, "utf8");
    await adapter.binding.exec(file);
    await adapter.binding.exec(file);
    expect((db.prepare("PRAGMA table_info(workspace_messages)").all() as Array<{ name: string }>).map((c) => c.name)).toEqual(MESSAGE_COLUMNS);
    expect((db.prepare("PRAGMA table_info(workspace_message_references)").all() as Array<{ name: string }>).map((c) => c.name)).toEqual(REFERENCE_COLUMNS);
    expect(db.prepare("SELECT * FROM agent_session_shares").all()).toEqual(before);
  });
});
