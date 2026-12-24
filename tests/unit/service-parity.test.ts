/**
 * SDLC audit Slice 4: mechanical parity gate for the twin service
 * implementations (sync `campfire-service.ts` vs D1 `async-service.ts`).
 *
 * Method names are enumerated by parsing the interface blocks in
 * `src/service/service.ts` (`CampfireService`) and
 * `src/worker/async-service.ts` (`AsyncCampfireService`) — never a
 * hand-copied list. The parsed sync set is additionally cross-checked
 * against the constructed sync instance's own function properties, so
 * a parser miss (e.g. a future multi-line signature) fails here too.
 * Any new interface method missing from either twin, or any public
 * function on either twin beyond its interface, fails this test.
 */
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createCounterIdSource } from "../../src/domain/ids.js";
import { createCampfireService } from "../../src/service/campfire-service.js";
import type { CampfireService } from "../../src/service/service.js";
import { openInMemoryStore } from "../../src/store/sqlite-store.js";
import {
  createActionProposalActions,
  type ActionProposalHost,
} from "../../src/service/action-proposal-actions.js";
import {
  createAsyncActionProposalActions,
  type AsyncActionProposalHost,
} from "../../src/service/async-action-proposal-actions.js";
import {
  createAsyncCampfireService,
  type AsyncCampfireService,
} from "../../src/worker/async-service.js";
import { createD1Store, migrateD1 } from "../../src/worker/d1-store.js";
import { sqliteD1 } from "../helpers/sqlite-d1.js";

/**
 * Documented sync-only divergence (Slice 4 finding): these three methods
 * exist on `CampfireService` and the sync twin only. They depend on the
 * local on-disk profile (`deviceProfile`, remote-mode rejection) and
 * the local operator credential file (`rememberDeviceAgent`), neither
 * of which exists in the Worker/D1 runtime, and `AsyncCampfireService`
 * deliberately omits them. All three gate on
 * `assertLocalDeviceProfile(readDeviceProfile())` as their first step.
 * Encoded explicitly — and asserted below to be exactly the
 * sync-minus-async interface diff — so the divergence is loud if either
 * side changes, not a silent exemption.
 */
const SYNC_ONLY_METHODS = ["ensureDeviceWorkspace", "observeDeviceSession", "attachDeviceSession"] as const;

const NOW = "2026-01-01T00:00:00.000Z";

/** Extract the body of `export interface <name> { ... }` by brace depth. */
function interfaceBody(source: string, interfaceName: string): string {
  const header = new RegExp(`export interface ${interfaceName} \\{`).exec(source);
  if (header === null) throw new Error(`interface ${interfaceName} not found`);
  const bodyStart = header.index + header[0].length;
  let depth = 1;
  let index = bodyStart;
  while (index < source.length && depth > 0) {
    const char = source[index] ?? "";
    const next = source[index + 1] ?? "";
    if (char === "/" && next === "/") {
      const end = source.indexOf("\n", index);
      index = end === -1 ? source.length : end + 1;
    } else if (char === "/" && next === "*") {
      const end = source.indexOf("*/", index + 2);
      index = end === -1 ? source.length : end + 2;
    } else if (char === '"' || char === "'" || char === "`") {
      index += 1;
      while (index < source.length && source[index] !== char) {
        if (source[index] === "\\") index += 1;
        index += 1;
      }
      index += 1;
    } else {
      if (char === "{") depth += 1;
      if (char === "}") depth -= 1;
      index += 1;
    }
  }
  if (depth !== 0) throw new Error(`interface ${interfaceName} is not closed`);
  return source.slice(bodyStart, index - 1);
}

/** Method names declared in an interface: one `name(...)` per line at depth 1. */
function parseInterfaceMethodNames(source: string, interfaceName: string): string[] {
  const withoutComments = interfaceBody(source, interfaceName)
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/[^\n]*/g, "");
  const names: string[] = [];
  for (const match of withoutComments.matchAll(/^\s*([A-Za-z_$][\w$]*)\s*(?:<[^>\n]*>)?\s*\(/gm)) {
    names.push(match[1] ?? "");
  }
  return names.sort();
}

/** Public function names on an instance: own properties plus prototype chain. */
function functionNames(instance: object): string[] {
  const names = new Set<string>();
  let current: object | null = instance;
  while (current !== null && current !== Object.prototype) {
    for (const key of Object.getOwnPropertyNames(current)) {
      if (typeof Reflect.get(instance, key) === "function") names.add(key);
    }
    current = Object.getPrototypeOf(current) as object | null;
  }
  return [...names].sort();
}

/** Names from `expected` that are not functions on `instance` (the gate check). */
function missingMethods(instance: object, expected: readonly string[]): string[] {
  return expected.filter((name) => typeof Reflect.get(instance, name) !== "function").sort();
}

function dummyHost<T>(): T {
  const target: Record<string, unknown> = {};
  return new Proxy(target, {
    get(store, prop) {
      if (typeof prop !== "string") return undefined;
      if (!(prop in store)) store[prop] = () => undefined;
      return store[prop];
    },
  }) as unknown as T;
}

const syncInterfaceSource = readFileSync(
  new URL("../../src/service/service.ts", import.meta.url),
  "utf8",
);
const asyncInterfaceSource = readFileSync(
  new URL("../../src/worker/async-service.ts", import.meta.url),
  "utf8",
);
const SYNC_INTERFACE_METHODS = parseInterfaceMethodNames(syncInterfaceSource, "CampfireService");
const ASYNC_INTERFACE_METHODS = parseInterfaceMethodNames(asyncInterfaceSource, "AsyncCampfireService");

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.();
});

let syncService: CampfireService;
let asyncService: AsyncCampfireService;

beforeEach(async () => {
  let ms = Date.parse(NOW);
  const clock = () => new Date((ms += 1000)).toISOString();
  syncService = createCampfireService({
    store: openInMemoryStore(),
    idSource: createCounterIdSource(),
    clock,
  });
  cleanups.push(() => syncService.close());

  const adapter = sqliteD1();
  await migrateD1(adapter.binding);
  cleanups.push(() => adapter.database.close());
  asyncService = createAsyncCampfireService({
    store: createD1Store(adapter.binding),
    idSource: createCounterIdSource(),
    clock,
  });
});

describe("twin service parity (Slice 4)", () => {
  it("enumerates CampfireService from the interface text, matching the sync runtime set", () => {
    expect(SYNC_INTERFACE_METHODS.length).toBeGreaterThan(0);
    // Parser cross-check: the text-derived set must equal what the sync
    // factory actually builds today; drift in either direction fails.
    expect(functionNames(syncService)).toEqual(SYNC_INTERFACE_METHODS);
    expect(missingMethods(syncService, SYNC_INTERFACE_METHODS)).toEqual([]);
  });

  it("async twin provides every shared interface method and no undocumented extras", () => {
    const shared = SYNC_INTERFACE_METHODS.filter(
      (name) => !(SYNC_ONLY_METHODS as readonly string[]).includes(name),
    );
    expect(missingMethods(asyncService, shared)).toEqual([]);
    // Reverse direction: async runtime functions are exactly its interface
    // set (no allowlist needed — currently zero extras on either twin).
    expect(functionNames(asyncService)).toEqual(ASYNC_INTERFACE_METHODS);
    expect(missingMethods(asyncService, ASYNC_INTERFACE_METHODS)).toEqual([]);
  });

  it("records the sync-only divergence as exactly the interface diff", () => {
    const syncOnly = SYNC_INTERFACE_METHODS.filter((name) => !ASYNC_INTERFACE_METHODS.includes(name));
    const asyncOnly = ASYNC_INTERFACE_METHODS.filter((name) => !SYNC_INTERFACE_METHODS.includes(name));
    expect(syncOnly).toEqual([...SYNC_ONLY_METHODS].sort());
    expect(asyncOnly).toEqual([]);
    expect(SYNC_ONLY_METHODS.length).toBe(3);
  });

  it("action-proposal twins expose the same factory methods", () => {
    // Module factories differ only by the by-design `Async` infix
    // (`createActionProposalActions` vs `createAsyncActionProposalActions`);
    // the returned action method sets must match exactly, both directions.
    const syncActions = createActionProposalActions(dummyHost<ActionProposalHost>());
    const asyncActions = createAsyncActionProposalActions(dummyHost<AsyncActionProposalHost>());
    const syncNames = Object.keys(syncActions).sort();
    const asyncNames = Object.keys(asyncActions).sort();
    expect(missingMethods(asyncActions, syncNames)).toEqual([]);
    expect(missingMethods(syncActions, asyncNames)).toEqual([]);
    expect(asyncNames).toEqual(syncNames);
  });

  it("positive control: the gate check reports a deliberately removed method", () => {
    const victim = SYNC_INTERFACE_METHODS[0] ?? "";
    expect(victim).not.toBe("");
    const wrapper: Record<string, unknown> = { ...syncService };
    delete wrapper[victim];
    expect(missingMethods(wrapper, SYNC_INTERFACE_METHODS)).toEqual([victim]);
    // Same helper on the real instances reports nothing missing
    // (async compared against the shared set, per the documented divergence).
    expect(missingMethods(syncService, SYNC_INTERFACE_METHODS)).toEqual([]);
  });
});
