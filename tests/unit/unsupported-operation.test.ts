/**
 * Unknown dispatch methods are UnsupportedOperation, distinct from validation.
 * Deterministic unit evidence over sync/async dispatch and the HTTP client.
 */
import { describe, expect, it } from "vitest";
import { createCounterIdSource } from "../../src/domain/ids.js";
import { CampfireError, UnsupportedOperation } from "../../src/domain/errors.js";
import type { ActorContext } from "../../src/service/authorization.js";
import { createCampfireService } from "../../src/service/campfire-service.js";
import { dispatchCampfireMethod } from "../../src/http/dispatch.js";
import { dispatchCampfireMethodAsync } from "../../src/worker/async-dispatch.js";
import { readCampfireResponse } from "../../src/http/client.js";
import { openInMemoryStore } from "../../src/store/sqlite-store.js";
import { createAsyncCampfireService } from "../../src/worker/async-service.js";
import { createD1Store, migrateD1 } from "../../src/worker/d1-store.js";
import { sqliteD1 } from "../helpers/sqlite-d1.js";

const NOW = "2026-01-01T00:00:00.000Z";
const owner: ActorContext = { actor: { actorId: "hum_1", actorType: "human" } };

describe("UnsupportedOperation", () => {
  it("carries the UnsupportedOperation code with message and details like other coded errors", () => {
    const error = new UnsupportedOperation("Unknown method: nope", { field: "method", method: "nope" });
    expect(error).toBeInstanceOf(CampfireError);
    expect(error.code).toBe("UnsupportedOperation");
    expect(error.name).toBe("UnsupportedOperation");
    expect(error.message).toBe("Unknown method: nope");
    expect(error.details).toEqual({ field: "method", method: "nope" });
  });

  it("is raised by sync dispatch for an unknown method, preserving the Unknown method message", () => {
    const sync = createCampfireService({ store: openInMemoryStore(), idSource: createCounterIdSource(), clock: () => NOW });
    try {
      let caught: unknown;
      try {
        dispatchCampfireMethod(sync, owner, "not_a_campfire_method", {});
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(UnsupportedOperation);
      expect((caught as CampfireError).code).toBe("UnsupportedOperation");
      expect((caught as CampfireError).message).toBe("Unknown method: not_a_campfire_method");
      expect((caught as CampfireError).details).toEqual({ field: "method", method: "not_a_campfire_method" });
    } finally {
      sync.close();
    }
  });

  it("is raised by async dispatch for an unknown method", async () => {
    const adapter = sqliteD1();
    await migrateD1(adapter.binding);
    const asyncService = createAsyncCampfireService({
      store: createD1Store(adapter.binding),
      idSource: createCounterIdSource(),
      clock: () => NOW,
    });
    try {
      await expect(dispatchCampfireMethodAsync(asyncService, owner, "not_a_campfire_method", {})).rejects.toMatchObject({
        code: "UnsupportedOperation",
        message: "Unknown method: not_a_campfire_method",
        details: { field: "method", method: "not_a_campfire_method" },
      });
    } finally {
      adapter.database.close();
    }
  });

  it("survives the HTTP client error mapping without being downgraded to ValidationError", async () => {
    const response = new Response(
      JSON.stringify({ ok: false, error: "UnsupportedOperation", message: "Unknown method: nope", details: { method: "nope" } }),
      { status: 400, headers: { "content-type": "application/json" } },
    );
    await expect(readCampfireResponse(response)).rejects.toMatchObject({
      code: "UnsupportedOperation",
      message: "Unknown method: nope",
    });
  });
});
