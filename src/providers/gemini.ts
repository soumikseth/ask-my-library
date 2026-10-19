import type { GenerateRequest, GenerateResult, LlmProvider, TokenUsage } from "../lib/types.js";
import { ProviderError, providerMessage } from "./errors.js";

interface GeminiPart {
  text?: unknown;
}

interface GeminiResponse {
  candidates?: Array<{ content?: { parts?: GeminiPart[] } }>;
  promptFeedback?: { blockReason?: string };
  error?: { message?: string };
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    totalTokenCount?: number;
  };
}

function textOf(data: GeminiResponse): string {
  const parts = data.candidates?.[0]?.content?.parts ?? [];
  return parts
    .map((part) => (typeof part.text === "string" ? part.text : ""))
    .join("")
    .trim();
}

function usageOf(data: GeminiResponse): TokenUsage | undefined {
  const usage = data.usageMetadata;
  if (!usage) return undefined;
  return {
    promptTokens: usage.promptTokenCount,
    completionTokens: usage.candidatesTokenCount,
    totalTokens: usage.totalTokenCount,
  };
}

export interface GeminiOptions {
  apiKey: string;
  model: string;
  baseUrl?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export class GeminiProvider implements LlmProvider {
  readonly id = "gemini";
  readonly label = "Google Gemini";
  readonly kind = "hosted" as const;
  readonly model: string;

  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: GeminiOptions) {
    this.apiKey = options.apiKey;
    this.model = options.model;
    this.baseUrl = (options.baseUrl ?? "https://generativelanguage.googleapis.com/v1beta").replace(
      /\/+$/,
      "",
    );
    this.timeoutMs = options.timeoutMs ?? 30_000;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async complete(request: GenerateRequest): Promise<GenerateResult> {
    const response = await this.request(request, false);
    const data = (await response.json().catch(() => null)) as GeminiResponse | null;

    if (!data) {
      throw new ProviderError(this.id, "Gemini returned a response that was not JSON.");
    }
    if (data.promptFeedback?.blockReason) {
      throw new ProviderError(
        this.id,
        `Gemini blocked the request (${data.promptFeedback.blockReason}).`,
      );
    }

    const text = textOf(data);
    if (!text) {
      throw new ProviderError(this.id, "Gemini returned an empty answer.");
    }

    return { text, model: this.model, usage: usageOf(data) };
  }

  async *stream(request: GenerateRequest): AsyncIterable<string> {
    const response = await this.request(request, true);
    if (!response.body) {
      throw new ProviderError(this.id, "Gemini returned an empty stream.");
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        let newline = buffer.indexOf("\n");
        while (newline >= 0) {
          const line = buffer.slice(0, newline).replace(/\r$/, "");
          buffer = buffer.slice(newline + 1);
          const delta = this.parseStreamLine(line);
          if (delta) yield delta;
          newline = buffer.indexOf("\n");
        }
      }
      const delta = this.parseStreamLine(buffer.trim());
      if (delta) yield delta;
    } finally {
      reader.releaseLock();
    }
  }

  private parseStreamLine(line: string): string | undefined {
    if (!line.startsWith("data:")) return undefined;
    const payload = line.slice(5).trim();
    if (!payload) return undefined;
    try {
      const data = JSON.parse(payload) as GeminiResponse;
      return textOf(data) || undefined;
    } catch {
      return undefined;
    }
  }

  private async request(request: GenerateRequest, stream: boolean): Promise<Response> {
    const endpoint = stream ? ":streamGenerateContent?alt=sse" : ":generateContent";
    const url = `${this.baseUrl}/models/${encodeURIComponent(this.model)}${endpoint}?key=${encodeURIComponent(this.apiKey)}`;
    const signal = request.signal
      ? AbortSignal.any([request.signal, AbortSignal.timeout(this.timeoutMs)])
      : AbortSignal.timeout(this.timeoutMs);

    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: request.system }] },
          contents: [{ role: "user", parts: [{ text: request.prompt }] }],
          generationConfig: {
            temperature: request.temperature ?? 0.2,
            maxOutputTokens: request.maxTokens ?? 700,
          },
        }),
        signal,
      });
    } catch (cause) {
      throw new ProviderError(this.id, "Could not reach Google Gemini.", { cause });
    }

    if (!response.ok) {
      const body = await response.text().catch(() => "");
      let message = providerMessage(body);
      try {
        const parsed = JSON.parse(body) as GeminiResponse;
        if (parsed.error?.message) message = parsed.error.message;
      } catch {
        // Keep the raw body.
      }
      throw new ProviderError(this.id, `Gemini returned HTTP ${response.status}: ${message}`, {
        status: response.status,
      });
    }

    return response;
  }
}
