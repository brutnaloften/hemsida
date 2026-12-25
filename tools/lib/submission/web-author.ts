/**
 * Recognises an issue opened by the web-submission GitHub App (docs/design/submission-flow.md,
 * section 4.2 items 3-4; bead hemsida-taop). Such an issue skips the confirmation checkbox: the
 * visitor already confirmed on the site, and the App's `<slug>[bot]` authorship is something no
 * person can forge (a user login cannot contain `[bot]`, and GitHub sets `user.type`).
 *
 * The App is identified ONLY by the repository variable `SUBMISSION_WEB_BOT_LOGIN`. While it is
 * unset, empty or malformed, `parseWebBotLogin` returns null and every check here is false, so the
 * whole web path is inert. The workflows also guard on the variable in their own `if:`
 * expressions; this module is the second, independently tested layer.
 *
 * No imports, so a Cloudflare Worker can share it.
 */

/** The extra label the Worker sets on every issue it opens, next to `user-submission`. */
export const WEB_SUBMISSION_LABEL = 'web-submission';

/** The label every submission issue carries (same value as `./ledger.ts`'s `SUBMISSION_LABEL`,
 * repeated here to keep this module import-free). */
const SUBMISSION_LABEL = 'user-submission';

/** A GitHub App bot login: the App's slug (lowercase letters, digits, hyphens) plus `[bot]`. */
const APP_BOT_LOGIN_RE = /^[a-z0-9](?:[a-z0-9-]{0,62})\[bot\]$/;

/** Bot accounts that must never be configured as the web App: `github-actions[bot]` is the
 * pipeline's own identity (its comments carry the trusted markers, `./outcome-marker.ts`), and the
 * others are GitHub's own Apps, which anyone can get to act in a repository. */
const RESERVED_BOT_LOGINS: ReadonlySet<string> = new Set([
  'github-actions[bot]',
  'dependabot[bot]',
  'copilot[bot]',
  'github-copilot[bot]',
]);

/** The configured App login, or null (inert) when unset, empty or not a plausible App login. */
export function parseWebBotLogin(configured: string | undefined | null): string | null {
  const value = (configured ?? '').trim();
  if (value === '') return null;
  if (!APP_BOT_LOGIN_RE.test(value)) return null;
  if (RESERVED_BOT_LOGINS.has(value)) return null;
  return value;
}

export interface IssueAuthorLike {
  login: string;
  /** `user.type` from the REST API: `User`, `Bot` or `Organization`. */
  type: string;
}

/** True only when the web path is configured and `author` is exactly that App's bot account. */
export function isWebAppAuthor(
  author: IssueAuthorLike,
  configured: string | undefined | null,
): boolean {
  const login = parseWebBotLogin(configured);
  if (login === null) return false;
  return author.type === 'Bot' && author.login === login;
}

export interface WebIssueLike {
  user: IssueAuthorLike;
  state: string;
  labels: ReadonlyArray<{ name: string } | string>;
}

/** The full check `submission-process.yml` runs on a freshly fetched issue (REST
 * `GET /repos/{owner}/{repo}/issues/{n}` shape) before it treats an `issues: opened` event as a
 * confirmed submission: App-authored, still open, and labelled both `user-submission` and
 * `web-submission`. */
export function isWebSubmissionIssue(
  issue: WebIssueLike,
  configured: string | undefined | null,
): boolean {
  if (!isWebAppAuthor(issue.user, configured)) return false;
  if (issue.state !== 'open') return false;
  const names = new Set(issue.labels.map((l) => (typeof l === 'string' ? l : l.name)));
  return names.has(SUBMISSION_LABEL) && names.has(WEB_SUBMISSION_LABEL);
}
