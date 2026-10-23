import { describe, expect, it } from "vitest";

import { listProviders, resolveProvider } from "../src/providers/index.js";
import { ProviderError } from "../src/providers/errors.js";
import { FakeProvider } from "../src/providers/fake.js";
import { GeminiProvider } from "../src/providers/gemini.js";
import { OpenAICompatibleProvider } from "../src/providers/openai-compatible.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("provider selection", () => {
  it("falls back to the offline provider when no key is configured", () => {
    const provider = resolveProvider({});
    expect(provider).toBeInstanceOf(FakeProvider);
    expect(provider.kind).toBe("offline");
  });

  it("auto-selects the first configured hosted provider", () => {
    expect(resolveProvider({ GROQ_API_KEY: "g" }).id).toBe("groq");
    expect(resolveProvider({ GROQ_API_KEY: "g", GEMINI_API_KEY: "x" }).id).toBe("gemini");
    expect(
      resolveProvider({ OPENROUTER_API_KEY: "o", OPENAI_API_KEY: "x" }).id,
    ).toBe("openrouter");
  });

  it("honours an explicit provider and its model override", () => {
    const provider = resolveProvider({ LLM_PROVIDER: "groq", GROQ_API_KEY: "k", GROQ_MODEL: "m" });
    expect(provider.id).toBe("groq");
    expect(provider.model).toBe("m");
  });

  it("fails fast when the selected provider has no key", () => {
    expect(() => resolveProvider({ LLM_PROVIDER: "gemini" })).toThrow(/GEMINI_API_KEY/);
  });

  it("rejects an unknown provider", () => {
    expect(() => resolveProvider({ LLM_PROVIDER: "magic" })).toThrow(ProviderError);
  });

  it("only selects Ollama automatically when asked", () => {
    expect(resolveProvider({}).id).toBe("fake");
    expect(resolveProvider({ OLLAMA_AUTO: "true" }).id).toBe("ollama");
  });

  it("describes providers without leaking keys", () => {
    const listed = listProviders({ GEMINI_API_KEY: "super-secret" });
    const gemini = listed.find((provider) => provider.id === "gemini");
    expect(gemini?.configured).toBe(true);
    expect(gemini?.selected).toBe(true);
    expect(JSON.stringify(listed)).not.toContain("super-secret");
  });
});

describe("OpenAI-compatible providers", () => {
  it("maps the request and response shape", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      return jsonResponse({
        model: "served-model",
        choices: [{ message: { content: "  Hello  " } }],
        usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
      });
    }) as typeof fetch;

    const provider = new OpenAICompatibleProvider({
      id: "groq",
      label: "Groq",
      model: "llama-test",
      baseUrl: "https://example.test/v1/",
      apiKey: "secret",
      fetchImpl,
    });

    const result = await provider.complete({ system: "sys", prompt: "hi", maxTokens: 42 });
    expect(result.text).toBe("Hello");
    expect(result.model).toBe("served-model");
    expect(result.usage).toEqual({ promptTokens: 10, completionTokens: 2, totalTokens: 12 });

    expect(calls[0]?.url).toBe("https://example.test/v1/chat/completions");
    const headers = new Headers(calls[0]?.init?.headers);
    expect(headers.get("authorization")).toBe("Bearer secret");
    const body = JSON.parse(String(calls[0]?.init?.body)) as Record<string, unknown>;
    expect(body.model).toBe("llama-test");
    expect(body.max_tokens).toBe(42);
    expect(body.stream).toBe(false);
    expect(body.messages).toEqual([
      { role: "system", content: "sys" },
      { role: "user", content: "hi" },
    ]);
  });

  it("surfaces provider errors with status and body", async () => {
    const fetchImpl = (async () =>
      new Response("rate limit exceeded", { status: 429 })) as typeof fetch;
    const provider = new OpenAICompatibleProvider({
      id: "openai",
      label: "OpenAI",
      model: "m",
      baseUrl: "https://example.test/v1",
      apiKey: "k",
      fetchImpl,
    });

    await expect(provider.complete({ system: "s", prompt: "p" })).rejects.toMatchObject({
      name: "ProviderError",
      status: 429,
      provider: "openai",
    });
  });

  it("parses server-sent event deltas", async () => {
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"Hel"}}]}\n\n'));
        controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"lo"}}]}\n\n'));
        controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        controller.close();
      },
    });
    const fetchImpl = (async () =>
      new Response(stream, {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      })) as typeof fetch;

    const provider = new OpenAICompatibleProvider({
      id: "groq",
      label: "Groq",
      model: "m",
      baseUrl: "https://example.test/v1",
      apiKey: "k",
      fetchImpl,
    });

    let text = "";
    for await (const delta of provider.stream({ system: "s", prompt: "p" })) text += delta;
    expect(text).toBe("Hello");
  });
});

describe("Gemini provider", () => {
  it("uses the generateContent shape and key parameter", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      return jsonResponse({
        candidates: [{ content: { parts: [{ text: "Ground" }, { text: "ed." }] } }],
        usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 2, totalTokenCount: 5 },
      });
    }) as typeof fetch;

    const provider = new GeminiProvider({ apiKey: "key with space", model: "gemini-test", fetchImpl });
    const result = await provider.complete({ system: "rules", prompt: "question" });

    expect(result.text).toBe("Grounded.");
    expect(result.usage?.totalTokens).toBe(5);
    expect(calls[0]?.url).toContain(":generateContent?key=key%20with%20space");

    const body = JSON.parse(String(calls[0]?.init?.body)) as {
      systemInstruction: { parts: Array<{ text: string }> };
      contents: Array<{ parts: Array<{ text: string }> }>;
    };
    expect(body.systemInstruction.parts[0]?.text).toBe("rules");
    expect(body.contents[0]?.parts[0]?.text).toBe("question");
  });

  it("reports a blocked prompt", async () => {
    const fetchImpl = (async () =>
      jsonResponse({ promptFeedback: { blockReason: "SAFETY" } })) as typeof fetch;
    const provider = new GeminiProvider({ apiKey: "k", model: "m", fetchImpl });

    await expect(provider.complete({ system: "s", prompt: "p" })).rejects.toThrow(/SAFETY/);
  });
});
