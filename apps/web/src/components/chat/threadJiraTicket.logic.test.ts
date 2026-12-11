import { IssueTrackerKind, ProjectId, type ThreadIssueLink } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  findJiraKey,
  jiraIssueLinkKey,
  parseJiraKeyInput,
  resolveThreadJiraTicket,
} from "./threadJiraTicket.logic";

const thread = {
  branch: "arys/AI-100-fix-login",
  worktreePath: "/Users/me/.t3/worktrees/ai-nodejs/AI-200",
  title: "AI-300 Fix the login page",
};

function link(key: string, tracker = "jira"): ThreadIssueLink {
  return {
    tracker: IssueTrackerKind.make(tracker),
    host: tracker === "jira" ? "atlassian.net" : "github.com",
    scope: key.split("-")[0] ?? key,
    key,
    projectId: ProjectId.make("project"),
    url: `https://edgeprop.atlassian.net/browse/${key}`,
    source: "manual",
    linkedAt: "2026-12-11T00:00:00.000Z",
    displayKey: key,
    title: key,
  };
}

describe("resolveThreadJiraTicket", () => {
  it("prefers the branch, then the worktree path, then the title", () => {
    expect(resolveThreadJiraTicket(thread)).toEqual({
      key: "AI-100",
      source: "detected",
      link: null,
    });
    expect(resolveThreadJiraTicket({ ...thread, branch: "main" })?.key).toBe("AI-200");
    expect(resolveThreadJiraTicket({ ...thread, branch: null, worktreePath: null })?.key).toBe(
      "AI-300",
    );
  });

  it("finds nothing when every source lacks an upper-case key", () => {
    expect(
      resolveThreadJiraTicket({
        branch: "ai-100-fix",
        worktreePath: "/w/ai-nodejs",
        title: "Fix x-1 and AI- and -12",
      }),
    ).toBeNull();
  });

  it("lets a linked ticket win over a detected one, and falls back once it is removed", () => {
    const linked = link("OPS-7");
    expect(resolveThreadJiraTicket({ ...thread, issues: [link("12", "github"), linked] })).toEqual({
      key: "OPS-7",
      source: "linked",
      link: linked,
    });
    expect(resolveThreadJiraTicket({ ...thread, issues: [link("12", "github")] })?.key).toBe(
      "AI-100",
    );
  });
});

describe("findJiraKey", () => {
  it("needs the key to stand alone", () => {
    expect(findJiraKey("feature/AI-4935-x")).toBe("AI-4935");
    expect(findJiraKey("XAI-12b")).toBeNull();
    expect(findJiraKey("1AI-12")).toBeNull();
    expect(findJiraKey("A-12")).toBeNull();
  });
});

describe("parseJiraKeyInput", () => {
  it("reads a typed key in any case and refuses anything else", () => {
    expect(parseJiraKeyInput(" ai-4935 ")).toBe("AI-4935");
    expect(parseJiraKeyInput("AI 4935")).toBeNull();
    expect(parseJiraKeyInput("https://edgeprop.atlassian.net/browse/AI-1")).toBeNull();
  });
});

it("links a key under the Jira tracker with its project as the scope", () => {
  expect(jiraIssueLinkKey("AI-4935")).toEqual({
    tracker: "jira",
    host: "atlassian.net",
    scope: "AI",
    key: "AI-4935",
  });
});
