import { expect, test } from "bun:test";
import { requiresForumSearchLogin } from "../src/auth.ts";

test("search can detect a guest or sign-in page without a homepage request", () => {
  expect(requiresForumSearchLogin('<input type="hidden" name="securitytoken" value="guest">')).toBe(true);
  expect(requiresForumSearchLogin('<form action="login.php"><input name="vb_login_password" type="password"></form>')).toBe(true);
});

test("valid signed-in search and generic error pages are not reported as login gates", () => {
  expect(requiresForumSearchLogin(`
    <a href="login.php?do=logout&amp;logouthash=example">Log Out</a>
    <form id="searchform"><input name="query"><input name="securitytoken" value="member"></form>
  `)).toBe(false);
  expect(requiresForumSearchLogin('<title>Search unavailable</title><p>Try again later.</p>')).toBe(false);
});
