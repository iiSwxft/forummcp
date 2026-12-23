import { connect } from "puppeteer-real-browser";
import { existsSync, mkdirSync } from "node:fs";
import path from "path";
import { fileURLToPath } from "url";
import { isApacheNotFoundPage, normalizeThreadUrl } from "./forum-url.js";
import { getAvailableDebuggingPort } from "./browser-port.js";
import { ForumCooldown, RateLimitedError } from "./rate-limit.js";
import { defaultDataPath } from "./data-paths.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const COOKIES_PATH = path.join(__dirname, "..", "cookies.json");
const PROFILE_DIR = process.env.UC_PROFILE_DIR ?? defaultDataPath("chrome-profile");
// Interstitial-only markers. Do NOT add "challenge-platform" or bare
// "cf-turnstile" — CF injects its beacon script into every cleared page.
const CLOUDFLARE_INDICATORS = [
  "Just a moment",
  "cf-browser-verification",
  "Checking your browser",
  "_cf_chl_opt",
  "cf-turnstile-response",
  "cf-chl-widget",
];
const CLOUDFLARE_TITLES = /^\s*(just a moment|security check|attention required)/i;

function hasCloudflareChallenge(html: string): boolean {
  if (CLOUDFLARE_INDICATORS.some((indicator) => html.includes(indicator))) return true;
  const title = html.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1] ?? "";
  return CLOUDFLARE_TITLES.test(title);
}
const NAV_TIMEOUT = 30_000;
const NAV_TIMEOUT_RETRY = 60_000;
const CF_WAIT_MS = Number(process.env.UC_CF_WAIT_MS ?? 45_000);
const MIN_NAV_INTERVAL_MS = Number(process.env.UC_MIN_REQUEST_INTERVAL_MS ?? 1_200);
const configuredRetries = Number(process.env.UC_RATE_LIMIT_RETRIES ?? 3);
const RATE_LIMIT_MAX_RETRIES = Number.isSafeInteger(configuredRetries) && configuredRetries >= 0 ? configuredRetries : 3;
const cooldown = new ForumCooldown();
let lastNavAt = 0;

export async function paceRequests(deadlineAt = Infinity): Promise<void> {
  for (;;) {
    cooldown.assertReady();
    const now = Date.now();
    const wait = Math.max(0, MIN_NAV_INTERVAL_MS - (now - lastNavAt));
    if (now + wait >= deadlineAt) throw new Error("Browser operation time budget exhausted");
    if (!(wait > 0)) {
      lastNavAt = now;
      return;
    }
    await Bun.sleep(wait);
  }
}

function useRealDisplay(): boolean {
  return !!(process.env.DISPLAY || process.env.WAYLAND_DISPLAY);
}

export function useHeadless(): boolean {
  return process.env.UC_HEADLESS === "1" || (process.platform !== "win32" && !useRealDisplay());
}

const ALLOWED_HOSTS = new Set([
  "www.unknowncheats.me",
  "unknowncheats.me",
  "cheatglobal.com",
  "www.cheatglobal.com",
]);

export function validateUrl(url: string): void {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`Invalid URL: ${url}`);
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error(`Blocked URL scheme: ${parsed.protocol} — only http/https allowed`);
  }
  if (!ALLOWED_HOSTS.has(parsed.hostname)) {
    throw new Error(`Blocked URL host: ${parsed.hostname} — only unknowncheats.me and cheatglobal.com are allowed`);
  }
}

type BrowserInstance = {
  browser: Awaited<ReturnType<typeof connect>>["browser"];
  page: Awaited<ReturnType<typeof connect>>["page"];
};

type HttpResponse = NonNullable<Awaited<ReturnType<BrowserInstance["page"]["goto"]>>>;

export async function readDocumentResponse(
  page: Pick<BrowserInstance["page"], "content">,
  response: Pick<HttpResponse, "status" | "headers"> | null,
): Promise<string> {
  const html = await page.content();
  cooldown.checkResponse({ html, status: response?.status(), retryAfter: response?.headers()["retry-after"] });
  return html;
}

let instance: BrowserInstance | null = null;
let sessionTail: Promise<void> = Promise.resolve();

// A tool owns the shared page until its whole workflow finishes. A navigation-only
// lock would still let another tool replace the page before evaluate()/content().
export function withBrowserSession<T>(operation: () => Promise<T>, maxQueueWaitMs = 10_000): Promise<T> {
  let started = false;
  let cancelled = false;
  let timer: ReturnType<typeof setTimeout>;
  const queueTimeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      if (started) return;
      cancelled = true;
      reject(new Error(`Browser busy: queue wait exceeded ${maxQueueWaitMs} ms`));
    }, maxQueueWaitMs);
  });
  const result = sessionTail.then(() => {
    if (cancelled) throw new Error("Browser session request cancelled while queued");
    started = true;
    clearTimeout(timer);
    return operation();
  });
  sessionTail = result.then(() => undefined, () => undefined);
  return Promise.race([result, queueTimeout]);
}

async function loadCookies(page: BrowserInstance["page"]): Promise<void> {
  try {
    const file = Bun.file(COOKIES_PATH);
    if (await file.exists()) {
      const cookies = await file.json();
      if (Array.isArray(cookies) && cookies.length > 0) {
        await page.setCookie(...cookies);
        console.error("[browser] Loaded cookies from", COOKIES_PATH);
      }
    }
  } catch (err) {
    console.error("[browser] Cookie load failed (starting fresh):", err);
  }
}

async function saveCookies(page: BrowserInstance["page"]): Promise<void> {
  try {
    const cookies = await page.cookies();
    await Bun.write(COOKIES_PATH, JSON.stringify(cookies, null, 2));
  } catch (err) {
    console.error("[browser] Cookie save failed:", err);
  }
}

async function launchBrowser(): Promise<BrowserInstance> {
  console.error("[browser] Launching Chrome...");
  const onWayland = process.env.XDG_SESSION_TYPE === "wayland" || !!process.env.WAYLAND_DISPLAY;
  const executablePath = process.env.UC_CHROME_PATH?.trim();
  const existingProfile = existsSync(PROFILE_DIR);
  mkdirSync(PROFILE_DIR, { recursive: true });
  const debuggingPort = await getAvailableDebuggingPort();
  const { browser, page } = await connect({
    headless: useHeadless(),
    turnstile: false,
    args: onWayland ? ["--ozone-platform=wayland", "--start-maximized"] : ["--start-maximized"],
    customConfig: {
      ...(executablePath ? { chromePath: executablePath } : {}),
      userDataDir: PROFILE_DIR,
      port: debuggingPort,
    },
    connectOption: { defaultViewport: null },
    disableXvfb: useRealDisplay(),
  });

  browser.on("disconnected", () => {
    console.error("[browser] Browser disconnected");
    instance = null;
  });

  if (!existingProfile) await loadCookies(page);
  return { browser, page };
}

export async function getPage(): Promise<BrowserInstance["page"]> {
  if (!instance) {
    instance = await launchBrowser();
  }
  return instance.page;
}

export async function ensureFreshBrowser(): Promise<BrowserInstance["page"]> {
  if (instance) {
    try {
      await instance.browser.close();
    } catch {
      // ignore — may already be dead
    }
    instance = null;
  }
  instance = await launchBrowser();
  return instance.page;
}

function isPendingPage(html: string): boolean {
  return html.length < 200 || hasCloudflareChallenge(html);
}

async function waitForChallenge(page: BrowserInstance["page"], initialHtml: string, deadlineAt?: number): Promise<string> {
  if (!isPendingPage(initialHtml)) return initialHtml;
  if (useHeadless()) {
    throw new Error("CloudflareBlockError: A challenge appeared in headless Chrome. Use visible Chrome to complete it manually.");
  }
  const waitMs = Number.isFinite(CF_WAIT_MS) ? Math.max(0, CF_WAIT_MS) : 45_000;
  const stopAt = Math.min(Date.now() + waitMs, deadlineAt ?? Infinity);
  console.error(`[browser] Complete Cloudflare verification manually in the visible browser (up to ${Math.ceil((stopAt - Date.now()) / 1000)} seconds).`);
  while (Date.now() < stopAt) {
    await Bun.sleep(Math.min(1_000, stopAt - Date.now()));
    try {
      const html = await page.content();
      if (!isPendingPage(html)) return html;
    } catch (error) {
      if (!isDetachedError(error)) throw error;
    }
  }
  throw new Error("CloudflareBlockError: Challenge stayed open in Chrome. Complete it manually or use forum-supported access; this server cannot guarantee automated clearance.");
}

function isDetachedError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const msg = err.message;
  return (
    msg.includes("Detached Frame") ||
    msg.includes("Execution context was destroyed") ||
    msg.includes("Target closed") ||
    msg.includes("Session closed")
  );
}

function isNavigationAbortError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  return err.message.includes("ERR_ABORTED") || err.message.includes("Navigation failed");
}

// fetch() inside the already-loaded page context. Returns null when not
// applicable (cross-origin, no page) or when the response still looks like a
// challenge — caller then falls back to a real navigation.
async function fetchSameOrigin(page: BrowserInstance["page"], url: string, deadlineAt: number, timeout: number): Promise<string | null> {
  if (new URL(page.url()).origin !== new URL(url).origin) return null;
  await paceRequests(deadlineAt);
  let response;
  try {
    response = await page.evaluate(async (u, timeoutMs) => {
      const r = await fetch(u, { credentials: "include", signal: AbortSignal.timeout(timeoutMs) });
      return { status: r.status, retryAfter: r.headers.get("retry-after"), html: await r.text() };
    }, url, Math.max(1, Math.min(timeout, deadlineAt - Date.now())));
  } catch {
    return null;
  }
  cooldown.checkResponse(response);
  if (response.status === 404) throw new Error(`Forum page not found (HTTP 404): ${url}`);
  if (response.status >= 400 || isPendingPage(response.html)) return null;
  return response.html;
}

export async function navigateWithRetry(
  url: string,
  deadlineAt = Infinity,
  { requireDocument = false, waitForVerification = true } = {},
): Promise<{ page: BrowserInstance["page"]; html: string }> {
  url = normalizeThreadUrl(url);
  validateUrl(url);
  cooldown.assertReady();
  if (Date.now() >= deadlineAt) throw new Error("Browser operation time budget exhausted");
  let page = await getPage();
  let rateLimitRetries = 0;

  const remaining = (maximum: number): number => {
    const left = deadlineAt - Date.now();
    if (left <= 0) throw new Error("Browser operation time budget exhausted");
    return Math.max(1, Math.min(maximum, left));
  };

  const attempt = async (timeout: number): Promise<string> => {
    for (;;) {
      try {
        // An HTML-only fetch does not put the requested form in the shared tab.
        let html = requireDocument ? null : await fetchSameOrigin(page, url, deadlineAt, timeout);
        if (html === null) {
          await paceRequests(deadlineAt);
          const response = await page.goto(url, { waitUntil: "domcontentloaded", timeout: remaining(timeout) });
          const initialHtml = await readDocumentResponse(page, response);
          html = waitForVerification ? await waitForChallenge(page, initialHtml, deadlineAt) : initialHtml;
          if (html !== initialHtml) cooldown.checkResponse({ html });
          if (response?.status() === 404) throw new Error(`Forum page not found (HTTP 404): ${url}`);
        }
        if (isApacheNotFoundPage(html)) throw new Error(`Forum page not found (HTTP 404): ${url}`);
        remaining(1);
        await saveCookies(page);
        return html;
      } catch (error) {
        if (!(error instanceof RateLimitedError) || rateLimitRetries >= RATE_LIMIT_MAX_RETRIES) throw error;
        const now = Date.now();
        const wait = Math.max(0, error.retryAt - now);
        if (wait > NAV_TIMEOUT || now + wait >= deadlineAt) throw error;
        rateLimitRetries++;
        await Bun.sleep(wait);
      }
    }
  };

  try {
    const html = await attempt(NAV_TIMEOUT);
    return { page, html };
  } catch (err) {
    if (isNavigationAbortError(err)) {
      console.error("[browser] Navigation aborted (often ads), retrying with domcontentloaded...");
      const html = await attempt(NAV_TIMEOUT_RETRY);
      return { page, html };
    }
    if (isDetachedError(err)) {
      console.error("[browser] Detached frame error, relaunching browser and retrying...");
      page = await ensureFreshBrowser();
      const html = await attempt(NAV_TIMEOUT_RETRY);
      return { page, html };
    }
    throw err;
  }
}

export async function closeBrowser(): Promise<void> {
  if (instance) {
    try {
      await instance.browser.close();
    } catch {
      // ignore
    }
    instance = null;
  }
}
