export class ProviderError extends Error {
  readonly provider: string;
  readonly status?: number;

  constructor(
    provider: string,
    message: string,
    options: { status?: number; cause?: unknown } = {},
  ) {
    super(message, { cause: options.cause });
    this.name = "ProviderError";
    this.provider = provider;
    if (options.status !== undefined) this.status = options.status;
  }
}

export function providerMessage(body: string): string {
  const trimmed = body.replace(/\s+/g, " ").trim();
  return trimmed.length > 300 ? `${trimmed.slice(0, 300)}…` : trimmed;
}
