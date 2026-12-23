import { expect, test } from "bun:test";
import { paceRequests, readDocumentResponse } from "../src/browser.ts";
import { ForumCooldown, RateLimitedError, rateLimitDelayMs } from "../src/rate-limit.ts";
import { searchViaSubforums } from "../src/search-fallback.ts";

const openWaf = `<title>OpenWAF</title>
  <h1>Too many requests</h1>
  <p>You have reached the request limit.</p>
  <p>Try again in 3 seconds.</p>`;

test("recognizes an OpenWAF interstitial even when it has a success status", () => {
  expect(rateLimitDelayMs({ status: 200, html: openWaf })).toBe(3_750);
  expect(rateLimitDelayMs({
    status: 200,
    html: "<title>How to handle rate limits - Forum</title><p>Try again in 8 seconds.</p>",
  })).toBeNull();
});

test("honors Retry-After in seconds and as an HTTP date on a bare 429", () => {
  const now = Date.UTC(2026, 11, 22);
  expect(rateLimitDelayMs({ status: 429, html: "", retryAfter: "7" }, now)).toBe(7_000);
  expect(rateLimitDelayMs({ status: 429, html: openWaf, retryAfter: new Date(now + 9_000).toUTCString() }, now)).toBe(9_000);
  expect(rateLimitDelayMs({ status: 429, html: "", retryAfter: "invalid" }, now)).toBe(5_000);
});

test("a later success or shorter cooldown does not release an active rate limit", () => {
  const cooldown = new ForumCooldown();
  expect(() => cooldown.checkResponse({ status: 429, retryAfter: "10", html: "" }, 1_000)).toThrow(RateLimitedError);
  cooldown.checkResponse({ status: 200, html: "<title>Forum</title>" }, 2_000);
  expect(() => cooldown.checkResponse({ status: 429, retryAfter: "1", html: "" }, 3_000)).toThrow(RateLimitedError);
  expect(() => cooldown.assertReady(10_999)).toThrow(RateLimitedError);
  expect(() => cooldown.assertReady(11_000)).not.toThrow();
});

test("an HTTP 429 from a form response blocks the next browser request", async () => {
  const page = { content: async () => "" };
  const response = { status: () => 429, headers: () => ({ "retry-after": "3" }) };
  await expect(readDocumentResponse(page, response)).rejects.toThrow(RateLimitedError);
  await expect(paceRequests()).rejects.toThrow(RateLimitedError);
});

test("subforum fallback stops at the first rate-limited listing", async () => {
  const attempts: string[] = [];
  const error = new RateLimitedError(10_000, 0);
  await expect(searchViaSubforums("example", async (url) => {
    attempts.push(url);
    throw error;
  }, [
    { slug: "example", label: "Example" },
    { slug: "example-2", label: "Example 2" },
  ])).rejects.toBe(error);
  expect(attempts).toEqual(["https://www.unknowncheats.me/forum/example/"]);
});
