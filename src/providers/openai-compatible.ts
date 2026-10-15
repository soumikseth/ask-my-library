import {
  ProviderError,
  providerMessage,
} from "./errors.js";
import type { GenerateRequest, GenerateResult, LlmProvider, TokenUsage } from "../lib/types.js";

export interface OpenAICompatibleOptions {
  id: string;
  label: string;
  model: string;
  baseUrl: string;
  apiKey?: string;
  kind?: "hosted" | "local";
  timeoutMs?: number;
  extraHeaders?: Record<string, string>;
  fetchImpl?: typeof fetch;
}

interface ChatUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
}

function mapUsage(usage: ChatUsage | undefined): TokenUsage | undefined {
  if (!usage) return undefined;
  return {
    promptTokens: usage.prompt_tokens,
    completionTokens: usage.completion_tokens,
    totalTokens: usage.total_tokens,
  };
}

function parseDelta(line: string): string | undefined {
  if (!line.startsWith("data:")) return undefined;
  const payload = line.slice(5).trim();
  if (!payload || payload === "[DONE]") return undefined;
  try {
    const json = JSON.parse(payload) as {
      choices?: Array<{ delta?: { content?: unknown } }>;
    };
    const content = json.choices?.[0]?.delta?.content;
    return typeof content === "string" && content.length > 0 ? content : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Groq, OpenRouter, OpenAI and Ollama all speak the /chat/completions shape.
 * One implementation, four configurations.
 */
export class OpenAICompatibleProvider implements LlmProvider {
  readonly id: string;
  readonly label: string;
  readonly model: string;
  readonly kind: "hosted" | "local";

  private readonly baseUrl: string;
  private readonly apiKey?: string;
  private readonly timeoutMs: number;
  private readonly extraHeaders: Record<string, string>;
  private readonly fetchImpl: typeof fetch;

  constructor(options: OpenAICompatibleOptions) {
    this.id = options.id;
    this.label = options.label;
    this.model = options.model;
    this.kind = options.kind ?? "hosted";
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    if (options.apiKey) this.apiKey = options.apiKey;
    this.timeoutMs = options.timeoutMs ?? 30_000;
    this.extraHeaders = options.extraHeaders ?? {};
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async complete(request: GenerateRequest): Promise<GenerateResult> {
    const response = await this.request("/chat/completions", request, false);
    const data = (await response.json().catch(() => null)) as {
      model?: unknown;
      choices?: Array<{ message?: { content?: unknown } }>;
      usage?: ChatUsage;
    } | null;

    const content = data?.choices?.[0]?.message?.content;
    if (typeof content !== "string") {
      throw new ProviderError(this.id, `${this.label} returned an unexpected response shape.`);
    }

    return {
      text: content.trim(),
      model: typeof data?.model === "string" ? data.model : this.model,
      usage: mapUsage(data?.usage),
    };
  }

  async *stream(request: GenerateRequest): AsyncIterable<string> {
    const response = await this.request("/chat/completions", request, true);
    if (!response.body) {
      throw new ProviderError(this.id, `${this.label} returned an empty stream.`);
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
          const delta = parseDelta(line);
          if (delta) yield delta;
          newline = buffer.indexOf("\n");
        }
      }
      buffer += decoder.decode();
      const delta = parseDelta(buffer.trim());
      if (delta) yield delta;
    } finally {
      reader.releaseLock();
    }
  }

  private async request(
    path: string,
    request: GenerateRequest,
    stream: boolean,
  ): Promise<Response> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      ...this.extraHeaders,
    };
    if (this.apiKey) headers.Authorization = `Bearer ${this.apiKey}`;

    const signal = request.signal
      ? AbortSignal.any([request.signal, AbortSignal.timeout(this.timeoutMs)])
      : AbortSignal.timeout(this.timeoutMs);

    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          model: this.model,
          messages: [
            { role: "system", content: request.system },
            { role: "user", content: request.prompt },
          ],
          temperature: request.temperature ?? 0.2,
          max_tokens: request.maxTokens ?? 700,
          stream,
        }),
        signal,
      });
    } catch (cause) {
      throw new ProviderError(this.id, `Could not reach ${this.label}.`, { cause });
    }

    if (!response.ok) {
      const body = await response.text().catch(() => "");
      throw new ProviderError(
        this.id,
        `${this.label} returned HTTP ${response.status}: ${providerMessage(body)}`,
        { status: response.status },
      );
    }

    return response;
  }
}
