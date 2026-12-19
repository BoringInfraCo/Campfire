import { describe, expect, it } from "vitest";
import { formatEntryOverview } from "../../src/cli/overview.js";

describe("entry overview", () => {
  it("prints the later-run rows and the three next commands", () => {
    expect(formatEntryOverview({
      welcome: false,
      workspaceName: "billing deploy",
      service: "running",
      agentsLabel: "Ada Codex (codex)",
      detected: [],
    })).toBe([
      "  Workspace  billing deploy",
      "  Service    Running",
      "  Agents     Ada Codex (codex)",
      "",
      "  campfire start   start the local service",
      "  campfire status  read current authorized work",
      "  campfire --help  all commands",
    ].join("\n"));
  });

  it("welcomes a first run and names only a harness whose config was written", () => {
    const text = formatEntryOverview({
      welcome: true,
      service: "stopped",
      detected: [
        { harness: "codex", prepared: true },
        { harness: "opencode", prepared: false },
      ],
    });
    expect(text).toContain("Welcome to Campfire");
    expect(text).toContain("Codex — config prepared. Restart Codex to load Campfire tools.");
    expect(text).toContain("OpenCode detected. Run campfire start to prepare its Campfire tools.");
    expect(text).toContain("Past sessions are not imported.");
    expect(text).toContain("None yet");
    expect(text).toContain("Stopped");
    expect(text).toContain("None configured");
    expect(text).not.toContain("connected");
    expect(text).not.toContain("workspace was created");
  });
});
