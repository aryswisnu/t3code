import { IssueTrackerKind, type ThreadIssueLink } from "@t3tools/contracts";

const JIRA_TRACKER = IssueTrackerKind.make("jira");
// Matches how the Jira issue tracker names its host, so links read the same everywhere.
const JIRA_LINK_HOST = "atlassian.net";

// The server answers with the saved site's link; this one serves until it does.
const DEFAULT_JIRA_ORIGIN = "https://edgeprop.atlassian.net";
const JIRA_KEY_IN_TEXT = /(?<![A-Za-z0-9])[A-Z][A-Z0-9]+-\d+(?![A-Za-z0-9])/;
const JIRA_KEY = /^[A-Z][A-Z0-9]+-\d+$/;

export function findJiraKey(text: string | null | undefined): string | null {
  return text ? (JIRA_KEY_IN_TEXT.exec(text)?.[0] ?? null) : null;
}

/** What a person typed, as a key: `ai-4935` reads as `AI-4935`. */
export function parseJiraKeyInput(input: string): string | null {
  const key = input.trim().toUpperCase();
  return JIRA_KEY.test(key) ? key : null;
}

export interface ThreadJiraSource {
  readonly branch: string | null;
  readonly worktreePath: string | null;
  readonly title: string;
  readonly issues?: ReadonlyArray<ThreadIssueLink> | undefined;
}

export interface ThreadJiraTicketRef {
  readonly key: string;
  /** `linked` when a person or agent linked the ticket to the thread; it wins over detection. */
  readonly source: "linked" | "detected";
  readonly link: ThreadIssueLink | null;
}

export function linkedJiraIssue(
  issues: ReadonlyArray<ThreadIssueLink> | undefined,
): ThreadIssueLink | null {
  return issues?.find((link) => link.tracker === JIRA_TRACKER) ?? null;
}

/** A linked Jira ticket first, then a key in the branch, the worktree path, or the title. */
export function resolveThreadJiraTicket(thread: ThreadJiraSource): ThreadJiraTicketRef | null {
  const link = linkedJiraIssue(thread.issues);
  if (link !== null) return { key: link.key, source: "linked", link };
  const key =
    findJiraKey(thread.branch) ?? findJiraKey(thread.worktreePath) ?? findJiraKey(thread.title);
  return key === null ? null : { key, source: "detected", link: null };
}

export function jiraIssueLinkKey(key: string) {
  return {
    tracker: JIRA_TRACKER,
    host: JIRA_LINK_HOST,
    scope: key.slice(0, key.indexOf("-")),
    key,
  };
}

export function jiraBrowseUrl(key: string): string {
  return `${DEFAULT_JIRA_ORIGIN}/browse/${key}`;
}
