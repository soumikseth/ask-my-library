import type http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { createApp, type AppOptions } from "../src/server/app.js";
import { testRag } from "./helpers.js";

const servers: http.Server[] = [];

async function start(overrides: Partial<AppOptions> = {}): Promise<{
  base: string;
  server: http.Server;
}> {
  const rag = overrides.rag ?? (await testRag());
  const server = createApp({
    rag,
    publicDir: path.resolve("public"),
    rateLimitPerMinute: 1000,
    ...overrides,
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  servers.push(server);

  const address = server.address() as AddressInfo;
  return { base: `http://127.0.0.1:${address.port}`, server };
}

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) => new Promise<void>((resolve) => server.close(() => resolve())),
    ),
  );
});

describe("HTTP server", () => {
  it("reports health and corpus stats", async () => {
    const { base } = await start();
    const response = await fetch(`${base}/api/health`);
    const body = (await response.json()) as {
      status: string;
      provider: { id: string; model: string };
      stats: { documents: number; chunks: number; vocabulary: number };
    };

    expect(response.status).toBe(200);
    expect(body.status).toBe("ok");
    expect(body.provider.id).toBe("fake");
    expect(body.stats.documents).toBe(5);
    expect(body.stats.chunks).toBeGreaterThan(20);
    expect(body.stats.vocabulary).toBeGreaterThan(100);
  });

  it("serves the dashboard with a strict content security policy", async () => {
    const { base } = await start();
    const response = await fetch(`${base}/`);
    const html = await response.text();

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/html");
    expect(response.headers.get("content-security-policy")).toContain("default-src 'self'");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(html).toContain("Ask my library.");
    expect(html).toContain("/app.js");
    expect(html).not.toContain("<script>");
  });

  it("renders an essay with citation anchors", async () => {
    const { base } = await start();
    const response = await fetch(`${base}/read/reliable-webhooks`);
    const html = await response.text();

    expect(response.status).toBe(200);
    expect(html).toContain("<h1>Designing webhooks that survive retries</h1>");
    expect(html).toContain('<h2 id="sign-every-payload">');
    expect(html).toContain('<h2 id="make-delivery-idempotent">');
    expect(html).toContain("/reader.js");
  });

  it("returns 404 for unknown essays and documents", async () => {
    const { base } = await start();
    expect((await fetch(`${base}/read/not-real`)).status).toBe(404);
    expect((await fetch(`${base}/api/documents/not-real`)).status).toBe(404);
  });

  it("answers a question with resolvable citations", async () => {
    const { base } = await start();
    const response = await fetch(`${base}/api/ask`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ question: "How do I make webhook delivery idempotent?" }),
    });
    const body = (await response.json()) as {
      answer: string;
      grounded: boolean;
      question: string;
      citations: Array<{ n: number; url: string; used: boolean }>;
      sources: Array<{ id: string; score: number; snippet: string }>;
    };

    expect(response.status).toBe(200);
    expect(body.question).toContain("idempotent");
    expect(body.answer).toContain("[1]");
    expect(body.grounded).toBe(true);
    expect(body.citations.length).toBeGreaterThan(0);
    expect(body.citations[0]?.url).toMatch(/^\/read\//);
    expect(body.citations.some((citation) => citation.used)).toBe(true);
    expect(body.sources[0]?.score).toBeGreaterThan(0);
  });

  it("validates ask and search bodies", async () => {
    const { base } = await start();
    const post = (pathname: string, body: string) =>
      fetch(`${base}${pathname}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
      });

    expect((await post("/api/ask", "{not json")).status).toBe(400);
    expect((await post("/api/ask", "{}")).status).toBe(400);
    expect((await post("/api/ask", JSON.stringify({ question: "hi" }))).status).toBe(400);
    expect(
      (await post("/api/ask", JSON.stringify({ question: "x".repeat(801) }))).status,
    ).toBe(400);
    expect(
      (await post("/api/ask", JSON.stringify({ question: "Is this fine?", topK: 2.5 }))).status,
    ).toBe(400);
    expect((await post("/api/search", JSON.stringify({ query: "" }))).status).toBe(400);
  });

  it("rejects the wrong method", async () => {
    const { base } = await start();
    const response = await fetch(`${base}/api/ask`);
    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("POST");
  });

  it("rejects oversized bodies", async () => {
    const { base } = await start({ bodyLimitBytes: 512 });
    const response = await fetch(`${base}/api/ask`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ question: "x".repeat(2000) }),
    });
    expect(response.status).toBe(413);
  });

  it("rate limits questions per client", async () => {
    const { base } = await start({ rateLimitPerMinute: 1 });
    const ask = () =>
      fetch(`${base}/api/ask`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: "What is an error budget?" }),
      });

    expect((await ask()).status).toBe(200);
    const limited = await ask();
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
  });

  it("streams sources, deltas and a done event", async () => {
    const { base } = await start();
    const response = await fetch(`${base}/api/ask/stream`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ question: "What is an anti-corruption layer?" }),
    });
    const body = await response.text();

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    expect(body).toContain("event: sources");
    expect(body).toContain("event: delta");
    expect(body).toContain("event: done");
    expect(body).toContain('"grounded":true');
  });

  it("exposes search over the corpus", async () => {
    const { base } = await start();
    const response = await fetch(`${base}/api/search`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query: "select for update skip locked" }),
    });
    const body = (await response.json()) as {
      hits: Array<{ id: string; score: number; url: string }>;
    };

    expect(response.status).toBe(200);
    expect(body.hits.length).toBeGreaterThan(0);
    expect(body.hits[0]?.id).toContain("db-backed-queue");
    expect(body.hits[0]?.url).toMatch(/^\/read\//);
  });

  it("lists and reads documents", async () => {
    const { base } = await start();
    const list = (await (await fetch(`${base}/api/documents`)).json()) as {
      documents: Array<{ slug: string; passages: number }>;
    };
    expect(list.documents).toHaveLength(5);

    const doc = (await (await fetch(`${base}/api/documents/reliable-webhooks`)).json()) as {
      document: { title: string; markdown: string; passages: Array<{ id: string }> };
    };
    expect(doc.document.title).toMatch(/webhooks/i);
    expect(doc.document.markdown).toContain("## Sign every payload");
    expect(doc.document.passages.length).toBeGreaterThan(3);
  });

  it("blocks path traversal and unknown API routes", async () => {
    const { base } = await start();
    expect((await fetch(`${base}/%2e%2e/package.json`)).status).toBe(404);
    expect((await fetch(`${base}/read/..%2F..%2Fpackage.json`)).status).toBe(404);
    expect((await fetch(`${base}/api/nope`)).status).toBe(404);
  });
});
