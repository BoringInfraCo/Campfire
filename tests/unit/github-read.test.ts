import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runCliEntry } from "../../src/cli/index.js";
import {
  assertGithubRepo,
  listGithubChecks,
  listGithubPulls,
  readGithubRepo,
  readGithubStatus,
} from "../../src/integrations/github-read.js";
import {
  readWorkspaceGithubBinding,
  writeWorkspaceGithubBinding,
} from "../../src/store/workspace-github-store.js";
import { openSqliteStore } from "../../src/store/sqlite-store.js";

const temps: string[] = [];

afterEach(() => {
  delete process.env.CAMPFIRE_GH_BIN;
});

function fakeGh(script: string): string {
  const dir = mkdtempSync(join(tmpdir(), "campfire-gh-"));
  temps.push(dir);
  const path = join(dir, "gh");
  writeFileSync(path, script, { mode: 0o755 });
  chmodSync(path, 0o755);
  process.env.CAMPFIRE_GH_BIN = path;
  return path;
}

const CONNECTED_GH = `#!/bin/sh
if [ "$1" = "auth" ]; then
  echo "github.com" >&2
  echo "  ✓ Logged in to github.com account sgr0691 (keyring)" >&2
  echo "  - Token: gho_should_never_leak" >&2
  echo "  - Token scopes: 'repo', 'workflow'" >&2
  exit 0
fi
if [ "$1" = "api" ] && [ "$2" = "user" ]; then
  echo '{"login":"sgr0691"}'
  exit 0
fi
if [ "$1" = "api" ] && [ "$2" = "repos/BoringInfraCo/campfire-desktop" ]; then
  echo '{"id":42,"full_name":"BoringInfraCo/campfire-desktop","default_branch":"main"}'
  exit 0
fi
if [ "$1" = "api" ] && echo "$2" | grep -q "/pulls?"; then
  echo '[{"number":7,"title":"Add sources","html_url":"https://github.com/BoringInfraCo/campfire-desktop/pull/7","user":{"login":"sgr0691"},"head":{"sha":"abc123"}}]'
  exit 0
fi
if [ "$1" = "api" ] && echo "$2" | grep -q "/check-runs"; then
  echo '{"check_runs":[{"name":"test","status":"completed","conclusion":"success","html_url":"https://github.com/BoringInfraCo/campfire-desktop/runs/1"}]}'
  exit 0
fi
echo "unexpected $*" >&2
exit 1
`;

describe("github read path", () => {
  it("rejects a repo name that is not owner/name", () => {
    expect(() => assertGithubRepo("campfire-desktop")).toThrow(/owner\/name/);
    expect(() => assertGithubRepo("owner/name;rm")).toThrow(/owner\/name/);
  });

  it("reports a missing gh binary without throwing", () => {
    process.env.CAMPFIRE_GH_BIN = join(tmpdir(), "campfire-missing-gh");
    expect(readGithubStatus()).toEqual({
      connected: false,
      scopes: [],
      reason: "GitHub CLI (gh) is not installed on this Mac.",
    });
  });

  it("reports logged-out gh as disconnected", () => {
    fakeGh(`#!/bin/sh
echo "You are not logged into any GitHub hosts." >&2
exit 1
`);
    expect(readGithubStatus().connected).toBe(false);
  });

  it("reads login and scopes and never returns a token", () => {
    fakeGh(CONNECTED_GH);
    const status = readGithubStatus();
    expect(status).toMatchObject({ connected: true, login: "sgr0691" });
    expect(JSON.stringify(status)).not.toMatch(/gho_|github_pat_|Token:/);
    expect(readGithubRepo("BoringInfraCo/campfire-desktop")).toEqual({
      repository: "BoringInfraCo/campfire-desktop",
      repositoryId: "42",
      defaultBranch: "main",
    });
    expect(listGithubPulls("BoringInfraCo/campfire-desktop")[0]).toMatchObject({
      number: 7,
      title: "Add sources",
      checkState: "success",
    });
    expect(listGithubChecks("BoringInfraCo/campfire-desktop", "main")[0]).toMatchObject({
      name: "test",
      conclusion: "success",
    });
  });

  it("fails closed when the repo cannot be read", () => {
    fakeGh(`#!/bin/sh
if [ "$1" = "auth" ]; then echo "  - Token scopes: 'repo'" >&2; exit 0; fi
if [ "$1" = "api" ] && [ "$2" = "user" ]; then echo '{"login":"sgr0691"}'; exit 0; fi
echo "HTTP 404" >&2
exit 1
`);
    expect(() => readGithubRepo("BoringInfraCo/missing")).toThrow(/could not read/);
  });

  it("stores a workspace binding with no secret", () => {
    const dir = mkdtempSync(join(tmpdir(), "campfire-gh-db-"));
    const dbPath = join(dir, "campfire.db");
    const store = openSqliteStore(dbPath);
    store.close();
    writeWorkspaceGithubBinding(dbPath, "ws_1", {
      repository: "BoringInfraCo/campfire-desktop",
      repositoryId: "42",
      defaultBranch: "main",
    });
    const binding = readWorkspaceGithubBinding(dbPath, "ws_1");
    expect(binding).toMatchObject({
      workspaceId: "ws_1",
      repository: "BoringInfraCo/campfire-desktop",
      repositoryId: "42",
      defaultBranch: "main",
    });
    expect(JSON.stringify(binding)).not.toMatch(/token|secret|gho_/i);
  });

  it("prints github status JSON from the CLI", async () => {
    fakeGh(CONNECTED_GH);
    const chunks: string[] = [];
    const log = console.log.bind(console);
    console.log = ((...args: unknown[]) => {
      chunks.push(args.map(String).join(" "));
    }) as typeof console.log;
    try {
      const code = await runCliEntry(["github", "status", "--output", "json"]);
      expect(code).toBe(0);
    } finally {
      console.log = log;
    }
    const printed = chunks.join("");
    expect(printed).toContain('"login":"sgr0691"');
    expect(printed).not.toMatch(/gho_|github_pat_/);
  });
});
