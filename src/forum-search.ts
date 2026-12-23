import { load } from "cheerio";
import { navigateWithRetry, paceRequests, readDocumentResponse } from "./browser.js";
import { getForumIndex } from "./forum-index.js";
import { parseThreadList } from "./parsers/thread-list.js";
import { normalizeName } from "./offset-discovery.js";
import { requiresForumSearchLogin } from "./auth.js";

const SEARCH_URL = "https://www.unknowncheats.me/forum/search.php";

export class SearchLoginRequiredError extends Error {
  constructor() {
    super("Forum advanced search requires a logged-in session");
    this.name = "SearchLoginRequiredError";
  }
}

export async function searchNativeThreads(query: string, titleOnly = true, sortBy = "relevancy", searchUser = "", deadlineAt?: number) {
  const { page, html: searchFormHtml } = await navigateWithRetry(SEARCH_URL, deadlineAt, { requireDocument: true });
  if (requiresForumSearchLogin(searchFormHtml)) throw new SearchLoginRequiredError();

  const submitted = await page.evaluate((opts) => {
    // Prefer the advanced-search form (id="searchform") — it carries titleonly/sortby/
    // searchuser. The navbar quicksearch posts the same action but any-word matches.
    const byId = document.getElementById("searchform");
    const form = (byId?.querySelector('input[name="query"]') ? byId : null) ??
      [...document.forms].find((candidate) =>
        candidate.querySelector('input[name="query"]') &&
        (candidate.name === "searchform" || (candidate.action.includes("search.php") && candidate.querySelector('select[name="titleonly"]'))));
    if (!form) return false;
    const input = form.querySelector('input[name="query"][size="35"]') as HTMLInputElement | null
      ?? form.querySelector('input[name="query"]') as HTMLInputElement | null;
    if (!input) return false;
    input.value = opts.query;
    const titleSelect = form.querySelector('select[name="titleonly"]') as HTMLSelectElement | null;
    if (titleSelect?.querySelector(`option[value="${opts.titleOnly ? "1" : "0"}"]`)) titleSelect.value = opts.titleOnly ? "1" : "0";
    const showThreads = form.querySelector('input[name="showposts"][value="0"]') as HTMLInputElement | null;
    if (showThreads) showThreads.checked = true;
    const sortSelect = form.querySelector('select[name="sortby"]') as HTMLSelectElement | null;
    if (sortSelect?.querySelector(`option[value="${opts.sortBy}"]`)) sortSelect.value = opts.sortBy;
    if (opts.searchUser) {
      const userInput = form.querySelector('input[name="searchuser"]') as HTMLInputElement | null;
      if (userInput) userInput.value = opts.searchUser;
    }
    return true;
  }, { query, titleOnly, sortBy, searchUser });
  if (!submitted) throw new Error(`Forum search form is unavailable (page: ${await page.title()})`);

  await paceRequests(deadlineAt);
  const [response] = await Promise.all([
    page.waitForNavigation({ waitUntil: "domcontentloaded", timeout: Math.max(1, Math.min(30_000, (deadlineAt ?? Infinity) - Date.now())) }),
    page.evaluate(() => {
      const byId = document.getElementById("searchform");
      const form = (byId?.querySelector('input[name="query"]') ? byId : null) ??
        [...document.forms].find((candidate) =>
          candidate.querySelector('input[name="query"]') &&
          (candidate.name === "searchform" || (candidate.action.includes("search.php") && candidate.querySelector('select[name="titleonly"]'))));
      if (!form) throw new Error("Forum search form disappeared before submission");
      const button = form.querySelector('input[type="submit"], button[type="submit"]') as HTMLElement | null;
      if (button) button.click();
      else (form as HTMLFormElement).requestSubmit();
    }),
  ]);

  const html = await readDocumentResponse(page, response);
  if (requiresForumSearchLogin(html)) throw new SearchLoginRequiredError();
  const parsed = parseThreadList(html);
  const $ = load(html);
  const pageTitle = $("title").text().trim();
  const errorText = $(".standard_error, .errorwrap, .blockbody .error").first().text().trim();
  if (errorText) throw new Error(`Forum search failed: ${errorText}`);
  if (!/Search Results/i.test(pageTitle)) {
    throw new Error(`Forum did not return search results (page: ${pageTitle || "untitled"})`);
  }
  const terms = normalizeName(query).split(" ").filter(Boolean);
  const results = titleOnly
    ? parsed.filter((thread) => terms.every((term) => normalizeName(thread.title).split(" ").includes(term)))
    : parsed;
  if (results.length > 0) getForumIndex().recordSearchResults(results);
  const pageNav = $(".pagenav td.vbmenu_control").first().text().trim();
  const pageMatch = pageNav.match(/Page (\d+) of (\d+)/);
  const pagination = pageMatch ? { currentPage: Number(pageMatch[1]), totalPages: Number(pageMatch[2]) } : undefined;
  return { results, pageTitle, pagination, resultsUrl: page.url() };
}
