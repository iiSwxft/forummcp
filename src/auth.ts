import { load } from "cheerio";

const UC_LOGOUT_LINK = 'a[href*="login.php?do=logout"]';

export function isLoggedIn(html: string): boolean {
  const $ = load(html);
  return $(UC_LOGOUT_LINK).length > 0;
}

export function requiresForumSearchLogin(html: string): boolean {
  const $ = load(html);
  if ($(UC_LOGOUT_LINK).length > 0) return false;
  return $('input[name="securitytoken"][value="guest"], input[name="vb_login_password"]').length > 0;
}

// XenForo (CheatGlobal): XF2 stamps data-logged-in on <html>; also accept
// the account nav as a fallback in case the attribute is styled away.
export function isLoggedInXenForo(html: string): boolean {
  const $ = load(html);
  if ($("html[data-logged-in='true']").length > 0) return true;
  if ($(".p-navgroup--member, a[href*='/account/']").length > 0 &&
      $(".p-navgroup-link--logIn").length === 0) return true;
  return false;
}

export function xenForoUsername(html: string): string | undefined {
  const $ = load(html);
  const name = $(".p-navgroup--member .p-navgroup-linkText, .p-nav--user .username, a[href*='/members/'] .p-navgroup-linkText")
    .first().text().trim();
  return name || undefined;
}
