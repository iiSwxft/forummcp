import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { isLoggedIn, isLoggedInXenForo } from "../auth.js";
import { navigateWithRetry, useHeadless, withBrowserSession } from "../browser.js";

const SIGN_IN = {
  unknowncheats: { url: "https://www.unknowncheats.me/forum/", authenticated: isLoggedIn, statusTool: "check_login" },
  cheatglobal: { url: "https://cheatglobal.com/login/", authenticated: isLoggedInXenForo, statusTool: "cg_check_login" },
} as const;

export function registerOpenLogin(server: McpServer): void {
  server.tool(
    "open_login",
    "Open the selected forum's sign-in page in the visible shared browser. Ask the operator to sign in there and wait for confirmation before checking login or retrying an authenticated action. Never request credentials in chat.",
    { forum: z.enum(["unknowncheats", "cheatglobal"]).default("unknowncheats").describe("Forum to sign in to") },
    async ({ forum }) => withBrowserSession(async () => {
      if (useHeadless()) {
        return {
          content: [{ type: "text", text: "A visible browser is required. Disable UC_HEADLESS and run the MCP on a desktop with a display." }],
          isError: true,
        };
      }

      const site = SIGN_IN[forum];
      try {
        const { page, html } = await navigateWithRetry(site.url, Date.now() + 30_000, {
          requireDocument: true,
          waitForVerification: false,
        });
        await page.bringToFront();
        const loggedIn = site.authenticated(html);
        return {
          content: [{ type: "text", text: JSON.stringify({
            opened: true,
            forum,
            loggedIn,
            ...(loggedIn ? {} : { checkWith: site.statusTool }),
            message: loggedIn
              ? "The shared browser is already signed in."
              : "Complete any verification, then sign in in the browser window and tell me when you're done. Don't send credentials in chat.",
          }) }],
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return { content: [{ type: "text", text: `Error: ${message}` }], isError: true };
      }
    }),
  );
}
