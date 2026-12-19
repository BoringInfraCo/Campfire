/**
 * In-process serve + view.
 *
 * `campfire start` owns both listeners for this CLI session. Sprint 018 may
 * start this same command detached when a loopback harness session finds
 * nothing listening. This function does not install a machine daemon.
 * Tokens stay in this process; the Viewer browser never receives one.
 */
import { spawn } from "node:child_process";
import { DEFAULT_HTTP_HOST, DEFAULT_HTTP_PORT, startCampfireHttpServer } from "../http/server.js";
import { DEFAULT_VIEWER_HOST, DEFAULT_VIEWER_PORT, isViewerDeviceMethod, startCampfireViewer } from "../viewer/server.js";
import { assertLocalWritesAllowed } from "../publication/state.js";
import type { CampfireRuntime } from "../runtime.js";
import type { ActorContext } from "../service/authorization.js";
import { dispatchCampfireMethod } from "../http/dispatch.js";
import type { OperatorDatabase } from "./operator-database.js";

export interface RunningLocalWorkspace {
  apiUrl: string;
  viewerUrl: string;
  close(): Promise<void>;
}

export async function startLocalWorkspace(options: {
  runtime: CampfireRuntime;
  human: ActorContext;
  httpHost?: string;
  httpPort?: number;
  viewerHost?: string;
  viewerPort?: number;
  /**
   * The owning human's databases, used by the Viewer only. The HTTP API stays on
   * `runtime`, so agents do not move to another database.
   */
  operator?: OperatorDatabase;
}): Promise<RunningLocalWorkspace> {
  const http = await startCampfireHttpServer({
    runtime: options.runtime,
    host: options.httpHost ?? DEFAULT_HTTP_HOST,
    port: options.httpPort ?? DEFAULT_HTTP_PORT,
  });
  try {
    const viewer = await startCampfireViewer({
      call: async (method, params) => {
        if (options.operator !== undefined) return options.operator.dispatch(options.human, method, params ?? {});
        // The device mirror writes the local database, so a publication freeze applies.
        if (isViewerDeviceMethod(method)) assertLocalWritesAllowed(options.runtime.config.databasePath);
        return dispatchCampfireMethod(options.runtime.service, options.human, method, params ?? {});
      },
      deviceProfileMode: "local",
      host: options.viewerHost ?? DEFAULT_VIEWER_HOST,
      port: options.viewerPort ?? DEFAULT_VIEWER_PORT,
    });
    let closed = false;
    return {
      apiUrl: http.url,
      viewerUrl: viewer.url,
      async close(): Promise<void> {
        if (closed) return;
        closed = true;
        await viewer.close();
        await http.close();
      },
    };
  } catch (error) {
    await http.close();
    throw error;
  }
}

export function shouldOpenBrowser(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.CAMPFIRE_NO_BROWSER === "1" || env.CI === "true" || env.CI === "1") return false;
  return process.stdout.isTTY === true;
}

export function openLoopbackUrl(url: string): void {
  const command = process.platform === "darwin" ? "open" : process.platform === "win32" ? "cmd" : "xdg-open";
  const args = process.platform === "win32" ? ["/c", "start", "", url] : [url];
  const child = spawn(command, args, { stdio: "ignore", detached: true });
  child.unref();
}
