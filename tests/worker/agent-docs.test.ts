import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createWorkerHandler } from "../../src/worker/handler.js";

const asset = (path: string) => readFileSync(join(process.cwd(), "public", path), "utf8");

const assetsFetch = async (request: Request) => new Response(asset(new URL(request.url).pathname));
const handler = createWorkerHandler({ service: {}, assetsFetch } as unknown as Parameters<typeof createWorkerHandler>[0]);

const get = (path: string) => handler(new Request(`https://boringinfra.company${path}`));

describe("agent setup documents", () => {
  it.each([
    ["/campfire/setup.md", "text/markdown; charset=utf-8"],
    ["/campfire/llms.txt", "text/plain; charset=utf-8"],
  ])("serves %s", async (path, type) => {
    const response = await get(path);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe(type);
    expect(await response.text()).toBe(asset(path));
  });

  it("serves nothing else from the public folder", async () => {
    expect((await get("/campfire/app.js")).status).toBe(404);
    expect((await get("/campfire/other.md")).status).toBe(404);
  });

  it("points the index at the runbook and names only real flags", () => {
    expect(asset("campfire/llms.txt")).toContain("https://boringinfra.company/campfire/setup.md");
    expect(asset("campfire/setup.md")).toContain("campfire setup --apply --harness");
  });
});
