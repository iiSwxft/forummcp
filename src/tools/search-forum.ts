import { withBrowserSession } from "../browser.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { fetchHtml } from "../crawl.js";
import { searchViaSubforums } from "../search-fallback.js";
import { filterThreads, parseThreadList } from "../parsers/thread-list.js";
import { FORUM_INDEX, readForumCatalog, saveForumCatalog } from "../forum-catalog.js";
import { getForumIndex } from "../forum-index.js";
import { SearchLoginRequiredError, searchNativeThreads } from "../forum-search.js";
import { RateLimitedError } from "../rate-limit.js";

const SEARCH_BUDGET_MS = 45_000;

function readLocalSearch(query: string, subforum?: string) {
  const index = getForumIndex();
  const indexedQuery = /\b(?:cn|chinese)\b/i.test(query)
    ? query.replace(/\b(?:cn|chinese)\b/gi, "WeGame")
    : query;
  const hits = index.search(indexedQuery, subforum, 20).filter((hit) => hit.kind === "thread");
  return {
    count: hits.length,
    source: "local_index" as const,
    incomplete: true,
    coverage: index.status(subforum),
    results: hits,
  };
}

function rateLimitedSearch(error: RateLimitedError, query: string, subforum?: string) {
  const retryAfterSeconds = Math.max(0, Math.ceil((error.retryAt - Date.now()) / 1_000));
  const indexed = readLocalSearch(query, subforum);
  return {
    content: [{ type: "text" as const, text: JSON.stringify({
      ...indexed,
      rateLimited: true,
      retryAfterSeconds,
      hint: indexed.count > 0
        ? "Cached matches may be stale. Live search is temporarily rate limited."
        : "No indexed matches. Retry live search after the cooldown.",
    }) }],
    ...(indexed.count === 0 ? { isError: true } : {}),
  };
}

async function runFallbackSearch(query: string, deadlineAt: number, requiresLoginForNativeSearch: boolean) {
  console.error(`[search] Native search unavailable — checking the local index and subforums for "${query}"`);
  const indexed = readLocalSearch(query);
  if (indexed.count > 0) return {
    ...indexed,
    requiresLoginForNativeSearch,
    hint: "These indexed listings may be stale. Open a thread to verify it live.",
  };
  const catalog = await readForumCatalog() ?? await saveForumCatalog(await fetchHtml(FORUM_INDEX, { deadlineAt }));
  const { results, scannedSubforums } = await searchViaSubforums(query, async (url) => {
    const html = await fetchHtml(url, { deadlineAt });
    const slug = new URL(url).pathname.match(/^\/forum\/([a-z0-9-]+)\/$/)?.[1];
    if (slug) {
      const entries = parseThreadList(html);
      if (entries.length > 0) getForumIndex().recordListing(slug, 1, entries);
    }
    return html;
  }, catalog.subforums);

  return {
    count: results.length,
    source: "subforum_scan" as const,
    incomplete: true,
    scannedSubforums,
    requiresLoginForNativeSearch,
    hint: requiresLoginForNativeSearch
      ? "Sign in for native search, or pass an exact subforum slug to browse it."
      : "Native search was unavailable; this scan does not cover the whole forum.",
    results,
  };
}

export function registerSearchForum(server: McpServer): void {
  server.tool(
    "search_forum",
    "Use for live UnknownCheats evidence when a user asks about game hacking, cheats, anti-cheat, reversing, offsets, or a forum thread. Uses advanced search when logged in, scans relevant subforums as a guest, or browses a named subforum.",
    {
      query: z.string().optional().default("").describe("Search query string; optional when browsing a subforum"),
      subforum: z.string().optional().describe("Subforum slug to browse directly (e.g. 'apex-legends')"),
      title_only: z.boolean().optional().default(true).describe("Search only in thread titles (default true, more accurate)"),
      sort_by: z.enum(["relevancy", "lastpost", "replycount", "views", "threadstart"]).optional().default("relevancy").describe("Sort results by"),
      search_user: z.string().optional().describe("Filter by thread author username"),
    },
    { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
    async ({ query, subforum, title_only, sort_by, search_user }) => withBrowserSession(async () => {
      const deadlineAt = Date.now() + SEARCH_BUDGET_MS;
      try {
        if (!subforum && !query.trim()) {
          return {
            content: [{ type: "text", text: "Provide query or subforum" }],
            isError: true,
          };
        }

        if (subforum) {
          const url = `https://www.unknowncheats.me/forum/${subforum}/`;
          const html = await fetchHtml(url, { deadlineAt });
          const entries = parseThreadList(html);
          if (entries.length > 0) getForumIndex().recordListing(subforum, 1, entries);
          const results = filterThreads(entries, { query, includeSticky: true });
          return {
            content: [{ type: "text", text: JSON.stringify({ count: results.length, subforum, results }) }],
          };
        }

        const { results, pageTitle, pagination } = await searchNativeThreads(query, title_only, sort_by, search_user ?? "", deadlineAt);

        console.error(`[search] "${query}" → ${results.length} results, page: ${pageTitle}`);

        return {
          content: [{ type: "text", text: JSON.stringify({ count: results.length, source: "unknowncheats", pageTitle, pagination, results }) }],
        };
      } catch (err) {
        if (err instanceof RateLimitedError) return rateLimitedSearch(err, query, subforum);
        const message = err instanceof Error ? err.message : String(err);
        if (subforum) {
          return { content: [{ type: "text", text: `Error: ${message}` }], isError: true };
        }
        try {
          const requiresLogin = err instanceof SearchLoginRequiredError;
          const payload = await runFallbackSearch(query, deadlineAt, requiresLogin);
          return {
            content: [{ type: "text", text: JSON.stringify({
              ...payload,
              ...(requiresLogin ? {} : { nativeSearchError: message }),
            }) }],
          };
        } catch (fallbackErr) {
          if (fallbackErr instanceof RateLimitedError) return rateLimitedSearch(fallbackErr, query, subforum);
          const fallbackMessage = fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr);
          return {
            content: [{ type: "text", text: `Error: ${message} (fallback also failed: ${fallbackMessage})` }],
            isError: true,
          };
        }
      }
    })
  );
}
