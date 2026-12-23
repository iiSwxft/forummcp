const DEFAULT_COOLDOWN_MS = 5_000;
const BANNER_PADDING_MS = 750;

export type ForumResponse = {
  html: string;
  status?: number;
  retryAfter?: string | null;
};

export function rateLimitDelayMs({ html, status, retryAfter }: ForumResponse, now = Date.now()): number | null {
  const title = html.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1]?.trim() ?? "";
  const banner = /^(?:too many requests|rate limit(?: exceeded)?)$/i.test(title) ||
    (/reached the request limit/i.test(html) && /try again/i.test(html));
  if (status !== 429 && !banner) return null;

  const header = retryAfter?.trim() ?? "";
  const headerMs = /^\d+$/.test(header) ? Number(header) * 1_000
    : /^[a-z]/i.test(header) ? Date.parse(header) - now : NaN;
  const seconds = banner ? html.match(/try again in\s+(\d+)\s*second/i)?.[1] : undefined;
  const bannerMs = seconds === undefined ? NaN : Number(seconds) * 1_000 + BANNER_PADDING_MS;
  const hintedMs = Math.max(Number.isNaN(headerMs) ? -1 : headerMs, Number.isNaN(bannerMs) ? -1 : bannerMs);
  return hintedMs > 0 ? Math.min(hintedMs, Number.MAX_SAFE_INTEGER - now) : DEFAULT_COOLDOWN_MS;
}

export class RateLimitedError extends Error {
  constructor(readonly retryAt: number, now = Date.now()) {
    super(`Forum rate limit in effect. Try again in ${Math.ceil((retryAt - now) / 1_000)} seconds.`);
    this.name = "RateLimitedError";
  }
}

export class ForumCooldown {
  private retryAt = 0;

  checkResponse(response: ForumResponse, now = Date.now()): void {
    const delay = rateLimitDelayMs(response, now);
    if (delay !== null) {
      this.retryAt = Math.max(this.retryAt, now + delay);
      this.assertReady(now);
    }
  }

  assertReady(now = Date.now()): void {
    if (now < this.retryAt) throw new RateLimitedError(this.retryAt, now);
  }
}
