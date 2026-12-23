# forummcp

A TypeScript MCP server for reading and searching game-cheat forums — [UnknownCheats](https://www.unknowncheats.me) (vBulletin) and [CheatGlobal](https://cheatglobal.com) (XenForo). It uses Bun, a local Chrome window, and Cheerio to parse forum pages. Fork of [amangly/mcp-unknowncheat](https://github.com/amangly/mcp-unknowncheat) extended with CheatGlobal support.

## Demo

https://github.com/user-attachments/assets/9f00f783-0a03-4e8d-b5b6-abd308936f20

## Install

Install [Bun](https://bun.sh) and Google Chrome. The server uses `puppeteer-real-browser` and your installed browser; installation does not download a browser. Set `UC_CHROME_PATH` to an absolute Chrome or Chromium executable path if Chrome is not in its standard location. Clone and run the source:

```sh
git clone https://github.com/iiSwxft/forummcp.git
cd forummcp
bun install --frozen-lockfile
bun run start
```

The server uses MCP over standard input and output. Chrome opens when a tool first needs a page. It keeps a dedicated profile under the local application data directory (`forummcp/chrome-profile`) so verification and sign-in can survive restarts. Existing profiles and indexes under the previous application data directory are reused if the corresponding new paths do not exist. Set `UC_PROFILE_DIR` to an absolute path to choose another profile. On Linux without a graphical display, Chrome runs headless; set `UC_HEADLESS=1` to request headless mode elsewhere. Verification and sign-in are completed manually in the visible browser. Browser-backed reads wait up to 45 seconds for verification by default (`UC_CF_WAIT_MS`), subject to each tool's time budget. Do not run two servers against the same profile.

## Connect an MCP client

Install Bun and Chrome first. Your MCP client starts the server with `bun run /absolute/path/to/forummcp/src/index.ts`; you do not need to leave a separate terminal running.

### Codex

Add the server from a terminal (adjust the path to your checkout):

```sh
codex mcp add forummcp -- bun run C:/path/to/forummcp/src/index.ts
codex mcp list
```

Or add this to `~/.codex/config.toml` (on Windows, `%USERPROFILE%\.codex\config.toml`):

```toml
[mcp_servers.forummcp]
command = "bun"
args = ["run", "C:/path/to/forummcp/src/index.ts"]
tool_timeout_sec = 120
```

Restart Codex after editing the config file.

### Claude Code

```sh
claude mcp add --scope user forummcp -- bun run C:/path/to/forummcp/src/index.ts
claude mcp list
```

Use `--scope project` if the server should be available only in one project.

### Claude Desktop and Cursor

Add the server entry under `mcpServers` in the client's JSON config. Claude Desktop uses `%APPDATA%\Claude\claude_desktop_config.json` on Windows or `~/Library/Application Support/Claude/claude_desktop_config.json` on macOS. Cursor uses `~/.cursor/mcp.json` for all projects or `.cursor/mcp.json` in one project.

```json
{
  "mcpServers": {
    "forummcp": {
      "command": "bun",
      "args": ["run", "C:/path/to/forummcp/src/index.ts"]
    }
  }
}
```

Merge this entry into an existing `mcpServers` object if you already have other servers. Quit and reopen the client after saving the file.

### VS Code

Add this to `.vscode/mcp.json` in your workspace, then run **MCP: List Servers** from the Command Palette to start or inspect it:

```json
{
  "servers": {
    "forummcp": {
      "type": "stdio",
      "command": "bun",
      "args": ["run", "C:/path/to/forummcp/src/index.ts"]
    }
  }
}
```

For other clients, configure a local stdio MCP server named `forummcp` with command `bun` and args `run` + the absolute `src/index.ts` path. If the client cannot find Bun, use its absolute executable path. On first use, allow time for the package to start and for any browser challenge; where supported, set a tool timeout of at least 120 seconds. Ask the client to list its MCP tools to confirm the connection.

## Sign in for downloads

When an attachment or another action requires an account, check the shared browser session with `check_login` (`cg_check_login` for CheatGlobal). If signed out, the assistant calls `open_login` to bring the forum up in the visible browser, then asks the operator to complete any verification and sign in there. Enter credentials only in the forum browser window, never in chat. Once the operator confirms, the assistant checks session status again and retries the requested action. For example, `open_login({ forum: "unknowncheats" })` opens the UnknownCheats page with its sign-in controls.

Public pages and local index queries do not require an account. A signed-in session does not override forum permissions, verification prompts, or rate limits. Headless installations require access to a visible desktop for interactive sign-in.

## Tools

| Tool | Purpose |
|---|---|
| `check_login` | Check session status |
| `open_login` | Open either forum in the visible browser for manual sign-in |
| `login` | Legacy programmatic sign-in; use `open_login` in chat |
| `search_forum` | Search threads or browse a subforum |
| `get_thread` | Read the latest three pages of a thread by default, or an explicit page |
| `extract_code` | Extract code blocks from a thread |
| `download_file` | Download and inspect an attachment |
| `list_subforums` | List forum sections from a 24-hour local directory; use `refresh: true` to rebuild it |
| `crawl_subforum` | Collect threads from subforum pages |
| `bulk_get_threads` | Read the first and latest three pages of several threads by default |
| `get_user_reputation` | Read reputation details |
| `find_latest_offsets` | Compare recent pages of up to three plausible offsets threads by default |
| `debug_page` | Inspect page structure |
| `crawl_cache` | Inspect or clear the HTML cache |
| `index_subforum` | Refresh a bounded local thread and post index for one subforum |
| `search_index` | Search indexed titles, snippets, and sampled posts without a network request |
| `index_status` | Show local index coverage, counts, and last update times; optionally filter by subforum |
| `cg_login` | Legacy programmatic CheatGlobal sign-in; use `open_login` in chat |
| `cg_check_login` | Check whether the shared session is logged into CheatGlobal |
| `cg_get_thread` | Read a CheatGlobal thread (`/konu/<slug>.<id>/`); latest three pages by default |
| `cg_list_forum` | List threads on a CheatGlobal section page |
| `cg_search_forum` | Search CheatGlobal via its XenForo quick search (may require login) |

CheatGlobal tools use the same shared browser and request pacing as UnknownCheats. Tools that need to interact with a form or link load the document into the browser tab.

The MCP tool schemas provide the available arguments. For example:

```text
search_forum({ query: "example" })
get_thread({ url: "https://www.unknowncheats.me/forum/showthread.php?t=123" })
find_latest_offsets({ game: "Apex Legends" })
index_subforum({ subforum: "apex-legends", max_listing_pages: 1, max_threads: 5 })
search_index({ query: "offsets", subforum: "apex-legends" })
```

Shared HTML fetches and search/login form submissions honor HTTP 429 `Retry-After` and OpenWAF cooldown pages. Search and login form submissions are not automatically replayed. If live search remains rate limited, `search_forum` returns only local index matches with `rateLimited`, `retryAfterSeconds`, and incomplete coverage; it does not scan live subforums during the cooldown.

The server advertises forum research tools for game cheating scenes, cheat techniques and tooling, anti-cheat, reversing, and offsets questions. The connected AI client decides whether to invoke them; tool descriptions and server instructions guide selection but do not force a call. For a current or newest claim, compare plausible threads and read their latest three pages before concluding. Search hits and the original post alone do not establish freshness. Check `recentPagesComplete` and the fetched page numbers; a timeout or page error means coverage is incomplete. If a recent post points to a code block, use `extract_code` on that page before citing values.

The first directory lookup saves forum URLs in `forum-index.json`. Offsets lookups read the selected game's live thread listing, then compare the latest three pages of up to three plausible threads. `max_thread_pages` and `max_candidate_threads` can extend the search. For games in a shared forum, they try indexed thread titles and then native forum search. Results include every scanned thread, its page coverage, errors, and separate flags for incomplete candidate scans and incomplete discovery. A matching post does not prove the offsets work with the current game build or that unscanned threads have no newer post. If the game name is ambiguous, use a slug returned by `list_subforums` or pass an exact `thread_url`.

Browsing or crawling a subforum records its visible listing in the local index. Reading a thread records the pages visited. `index_subforum` additionally samples the first and recent post pages of changed threads, up to five by default, and rechecks unchanged threads after 24 hours. The index remains partial: `search_index` includes listing and post page counts, timestamps, and a partial coverage marker. Use live search when freshness or missing coverage matters. The SQLite database is stored under the application data directory (`forummcp/forum-index.sqlite`); set `UC_INDEX_PATH` to change it. Browser-backed tools share one page and run one at a time; a queued call returns a busy error after 10 seconds. `get_thread`, `bulk_get_threads`, `crawl_subforum`, `index_subforum`, and `find_latest_offsets` stop starting new page requests after a 45-second fetch budget. `crawl_cache` reports cache hits, queued requests, failures, and total fetch time.

## Development

If a tool returns `connect ECONNREFUSED 127.0.0.1:<port>` while Chrome stays on a blank page, update to a build containing the explicit debugging-port fix. `chrome-launcher 1.2.2` can select an old port from the dedicated profile's accumulated log on restart. The server now allocates a fresh loopback port for each launch. Close any abandoned Chrome window using the dedicated MCP profile before restarting the server; keep your ordinary Chrome windows open. A profile must be used by only one server instance at a time. This startup error occurs before forum navigation and is separate from a Cloudflare verification loop.

```sh
bun run typecheck
bun run test
bun run build
bun run inspect:html -- path/to/saved-forum-page.html
```

The browser code and tools are in `src/`; HTML parsers are in `src/parsers/`. `downloads/`, `exports/`, `cookies.json`, and `forum-index.json` are local output ignored by Git.
The HTML inspector reads a saved page locally and reports selector counts, parser coverage, pagination, and challenge markers without fetching the site.

## Contributing

Read the [contributing guide](CONTRIBUTING.md) for setup and pull requests. The [docs index](docs/README.md) links the architecture and testing guides. Report bugs in [GitHub Issues](https://github.com/iiSwxft/forummcp/issues). Include the tool call, expected and actual result, and any page that could not be fetched; remove account data before posting.

## Configuration

| Variable | Default | Purpose |
|---|---:|---|
| `UC_CF_WAIT_MS` | `45000` | Time to wait for a Cloudflare challenge, in milliseconds |
| `UC_CACHE_TTL_MS` | `300000` | HTML cache lifetime, in milliseconds |
| `UC_MIN_REQUEST_INTERVAL_MS` | `1200` | Minimum interval between crawl requests, in milliseconds |
| `UC_RATE_LIMIT_RETRIES` | `3` | Maximum read retries after a server cooldown, if the request budget permits |
| `UC_PROFILE_DIR` | User application data directory | Absolute path to the dedicated browser profile |
| `UC_INDEX_PATH` | User application data directory | Path of the local SQLite search index |

## License

Apache License 2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE). Upstream releases through 0.3.6 remain MIT licensed.
