/**
 * The human entry for bare `campfire`: a welcome on first run, then a short
 * overview. It reports the stored workspace, whether the service answered,
 * and the recorded agents. It does not open the terminal console.
 */
import { harnessLabel, receiptRow } from "../presentation/receipts.js";

export interface DetectedHarness {
  harness: string;
  prepared: boolean;
}

export interface EntryOverview {
  welcome: boolean;
  workspaceName?: string;
  service: "running" | "stopped";
  agentsLabel?: string;
  detected: readonly DetectedHarness[];
}

export function formatEntryOverview(input: EntryOverview): string {
  const lines: string[] = [];
  if (input.welcome) {
    lines.push("  Welcome to Campfire", "");
    lines.push("  Local profile ready");
    if (input.detected.length === 0) {
      lines.push("  No supported harness detected. Install Codex or OpenCode, then run campfire start.");
    } else {
      for (const found of input.detected) {
        const label = harnessLabel(found.harness);
        lines.push(
          found.prepared
            ? `  ${label} — config prepared. Restart ${label} to load Campfire tools.`
            : `  ${label} detected. Run campfire start to prepare its Campfire tools.`,
        );
      }
    }
    lines.push("  Past sessions are not imported.", "");
  }
  lines.push(receiptRow("Workspace", input.workspaceName ?? "None yet"));
  lines.push(receiptRow("Service", input.service === "running" ? "Running" : "Stopped"));
  lines.push(receiptRow("Agents", input.agentsLabel ?? "None configured"));
  lines.push(
    "",
    "  campfire start   start the local service",
    "  campfire status  read current authorized work",
    "  campfire --help  all commands",
  );
  return lines.join("\n");
}
