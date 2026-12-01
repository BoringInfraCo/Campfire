/**
 * The intent bridge's /health names the human it is bound to.
 *
 * The desktop verifies same-profile writes before sending one: /health
 * answers { version, channel, human: { id, name? } }. `name` rides along
 * only when the bridge's local profile resolved the operator's display
 * name; when it is unknown — e.g. the remote profile path, which resolves
 * the actor id only — the KEY is absent, never null.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beginHuman } from "../../src/bootstrap/listen.js";
import { persistHumanProfile } from "../../src/bootstrap/profile.js";
import { installedCampfireVersion } from "../../src/bootstrap/version.js";
import { resolveOperatorCall } from "../../src/intent/resolve.js";
import { startCampfireIntentBridge, type RunningIntentBridge } from "../../src/intent/server.js";
import { createRuntimeFromPath } from "../../src/runtime.js";

describe("intent bridge /health", () => {
  const running: RunningIntentBridge[] = [];
  const dirs: string[] = [];

  afterEach(async () => {
    while (running.length > 0) {
      const bridge = running.pop();
      if (bridge !== undefined) await bridge.close();
    }
    vi.unstubAllEnvs();
    while (dirs.length > 0) {
      const dir = dirs.pop();
      if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
    }
  });

  it("carries the bound human's id and omits the name key when unknown", async () => {
    const bridge = await startCampfireIntentBridge({
      call: async () => undefined,
      host: "127.0.0.1",
      port: 0,
      actor: { actorId: "hum_o", actorType: "human" },
    });
    running.push(bridge);

    const response = await fetch(`${bridge.url}/health`);
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      version: string;
      channel: string;
      human: Record<string, unknown>;
    };
    // Exact shape: version, channel, and the bound human id — with no name
    // key at all when the profile did not resolve one (never null).
    expect(body).toEqual({
      version: installedCampfireVersion(),
      channel: "intent",
      human: { id: "hum_o" },
    });
    expect("name" in body.human).toBe(false);
  });

  it("carries the local profile's display name for the bound human", async () => {
    const dir = mkdtempSync(join(tmpdir(), "campfire-intent-health-"));
    dirs.push(dir);
    vi.stubEnv("CAMPFIRE_CONFIG_DIR", join(dir, "config"));
    vi.stubEnv("CAMPFIRE_DATA_DIR", join(dir, "data"));
    vi.stubEnv("CAMPFIRE_URL", "");
    vi.stubEnv("CAMPFIRE_TOKEN", "");
    vi.stubEnv("CAMPFIRE_DB", "");
    const dbPath = join(dir, "campfire.db");
    const runtime = createRuntimeFromPath(dbPath);
    let humanId: string;
    try {
      const started = beginHuman(runtime.store, runtime.service, runtime.config, "Sergio");
      humanId = started.humanId;
      persistHumanProfile({
        databasePath: dbPath,
        humanId: started.humanId,
        humanName: "Sergio",
        humanToken: started.token,
      });
    } finally {
      runtime.close();
    }

    const operator = await resolveOperatorCall();
    expect(operator.mode).toBe("local");
    expect(operator.actor).toEqual({ actorId: humanId, actorType: "human" });
    expect(operator.humanName).toBe("Sergio");
    try {
      const bridge = await startCampfireIntentBridge({
        call: operator.call,
        host: "127.0.0.1",
        port: 0,
        actor: operator.actor,
        humanName: operator.humanName,
      });
      running.push(bridge);

      const response = await fetch(`${bridge.url}/health`);
      expect(response.status).toBe(200);
      const body = (await response.json()) as {
        version: string;
        channel: string;
        human: Record<string, unknown>;
      };
      expect(body).toEqual({
        version: installedCampfireVersion(),
        channel: "intent",
        human: { id: humanId, name: "Sergio" },
      });
    } finally {
      await operator.close();
    }
  });
});
