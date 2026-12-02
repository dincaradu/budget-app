import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/app";
import { createDatabase, type DbClient } from "../src/db";

describe("Production static & SPA serving", () => {
  let tmpRoot: string;
  let webDistDir: string;
  let uploadsDir: string;
  let db: DbClient;
  let app: ReturnType<typeof createApp>;

  beforeAll(async () => {
    tmpRoot = mkdtempSync(join(tmpdir(), "budget-static-test-"));
    webDistDir = join(tmpRoot, "dist");
    uploadsDir = join(tmpRoot, "uploads");
    mkdirSync(join(webDistDir, "assets"), { recursive: true });
    mkdirSync(uploadsDir, { recursive: true });

    writeFileSync(
      join(webDistDir, "index.html"),
      "<!doctype html><html><body><div id=\"root\"></div></body></html>"
    );
    writeFileSync(join(webDistDir, "favicon.svg"), "<svg></svg>");
    writeFileSync(
      join(webDistDir, "assets", "app-abc123.js"),
      "console.log('budget');"
    );
    writeFileSync(join(tmpRoot, "secret.txt"), "TOP_SECRET");

    db = await createDatabase(":memory:");
    app = createApp(db, { webDistDir, uploadsDir });
  });

  afterAll(async () => {
    await db.close();
    rmSync(tmpRoot, { recursive: true, force: true });
  });

  test("serves index.html with no-cache at /", async () => {
    const res = await app.handle(new Request("http://localhost/"));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-cache");
    const text = await res.text();
    expect(text).toContain('<div id="root"></div>');
  });

  test("falls back to index.html for SPA client-side routes", async () => {
    const loanRes = await app.handle(new Request("http://localhost/loans/loan_1"));
    expect(loanRes.status).toBe(200);
    expect(loanRes.headers.get("cache-control")).toBe("no-cache");
    expect(await loanRes.text()).toContain('<div id="root"></div>');

    const timelineRes = await app.handle(
      new Request("http://localhost/timeline?month=2026-12")
    );
    expect(timelineRes.status).toBe(200);
    expect(timelineRes.headers.get("cache-control")).toBe("no-cache");
    expect(await timelineRes.text()).toContain('<div id="root"></div>');
  });

  test("serves hashed assets with immutable cache headers", async () => {
    const res = await app.handle(
      new Request("http://localhost/assets/app-abc123.js")
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe(
      "public, max-age=31536000, immutable"
    );
    expect(await res.text()).toBe("console.log('budget');");
  });

  test("serves root static files like favicon.svg with no-cache", async () => {
    const res = await app.handle(new Request("http://localhost/favicon.svg"));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-cache");
    expect(await res.text()).toBe("<svg></svg>");
  });

  test("returns 404 for missing assets instead of index.html", async () => {
    const res = await app.handle(
      new Request("http://localhost/assets/does-not-exist.js")
    );
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body).toEqual({ error: "Not found" });
  });

  test("returns 404 JSON for unknown /api routes instead of index.html", async () => {
    const res = await app.handle(
      new Request("http://localhost/api/does-not-exist")
    );
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body).toEqual({ error: "Not found" });
  });

  test("keeps /api/health working", async () => {
    const res = await app.handle(new Request("http://localhost/api/health"));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; timestamp: string };
    expect(body.ok).toBe(true);
    expect(typeof body.timestamp).toBe("string");
  });

  test("blocks encoded path traversal attempts", async () => {
    const res = await app.handle(
      new Request("http://localhost/..%2fsecret.txt")
    );
    expect([403, 404]).toContain(res.status);
    const text = await res.text();
    expect(text).not.toContain("TOP_SECRET");

    const assetsRes = await app.handle(
      new Request("http://localhost/assets/..%2f..%2fsecret.txt")
    );
    expect([403, 404]).toContain(assetsRes.status);
    expect(await assetsRes.text()).not.toContain("TOP_SECRET");
  });
});
