import { describe, expect, it } from "@effect/vitest";
import { JiraTicketKey } from "@t3tools/contracts";
import type { IssueTrackerCredential } from "@t3tools/source-control-core/server/IssueTracker";
import * as IssueTrackerHost from "@t3tools/source-control-core/server/IssueTrackerHost";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as References from "effect/References";
import * as TestClock from "effect/testing/TestClock";
import { HttpClient, HttpClientResponse } from "effect/http";

import * as JiraTicketLookup from "./JiraTicketLookup.ts";

const TOKEN = "fake-token-never-shown";
const CREDENTIAL: IssueTrackerCredential = {
  token: TOKEN,
  fields: { site: "acme", email: "dev@acme.test" },
};
const KEY = JiraTicketKey.make("AI-4935");

interface Seen {
  readonly url: string;
  readonly fields: string | null;
  readonly authorization: string | undefined;
}

function lookup(answer: () => Response, credential: IssueTrackerCredential | null = CREDENTIAL) {
  const requests: Seen[] = [];
  const logs: unknown[] = [];
  const http = Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request) =>
      Effect.sync(() => {
        const fields = request.urlParams.params.find(([name]) => name === "fields")?.[1];
        requests.push({
          url: request.url,
          fields: typeof fields === "string" ? fields : null,
          authorization: request.headers.authorization,
        });
        return HttpClientResponse.fromWeb(request, answer());
      }),
    ),
  );
  const host = Layer.succeed(
    IssueTrackerHost.IssueTrackerHost,
    IssueTrackerHost.IssueTrackerHost.of({
      credentials: { get: () => Effect.succeed(Option.fromNullishOr(credential)) },
    }),
  );
  const service = JiraTicketLookup.make.pipe(Effect.provide(Layer.merge(http, host)));
  const captureLogs = Logger.layer([
    Logger.make((entry) => {
      logs.push(entry.message);
    }),
  ]);
  return { service, requests, logs, captureLogs };
}

const issue = (summary: string, status: string, category: string) =>
  Response.json({
    fields: { summary, status: { name: status, statusCategory: { key: category } } },
  });

describe("JiraTicketLookup", () => {
  it.effect("maps the summary and status, signed with the saved credential", () =>
    Effect.gen(function* () {
      const { service, requests } = lookup(() =>
        issue("Show the Jira ticket", "In Progress", "indeterminate"),
      );
      const tickets = yield* service;
      expect(yield* tickets.read(KEY)).toEqual({
        key: "AI-4935",
        url: "https://acme.atlassian.net/browse/AI-4935",
        summary: "Show the Jira ticket",
        status: { name: "In Progress", category: "indeterminate" },
        connected: true,
      });
      expect(requests).toEqual([
        {
          url: "https://acme.atlassian.net/rest/api/3/issue/AI-4935",
          fields: "summary,status",
          authorization: `Basic ${btoa(`dev@acme.test:${TOKEN}`)}`,
        },
      ]);
    }),
  );

  it.effect("serves a read ticket from memory until it goes stale", () =>
    Effect.gen(function* () {
      let status = "To Do";
      const { service, requests } = lookup(() => issue("Cached", status, "new"));
      const tickets = yield* service;
      yield* tickets.read(KEY);
      status = "Done";
      expect((yield* tickets.read(KEY)).status?.name).toBe("To Do");
      expect(requests).toHaveLength(1);
      yield* TestClock.adjust(JiraTicketLookup.JIRA_TICKET_TTL);
      expect((yield* tickets.read(KEY)).status?.name).toBe("Done");
      expect(requests).toHaveLength(2);
    }),
  );

  it.effect("gives the key and default site link without a credential, and asks nothing", () =>
    Effect.gen(function* () {
      const { service, requests } = lookup(() => issue("x", "y", "new"), null);
      const tickets = yield* service;
      expect(yield* tickets.read(KEY)).toEqual({
        key: "AI-4935",
        url: `${JiraTicketLookup.DEFAULT_JIRA_ORIGIN}/browse/AI-4935`,
        summary: null,
        status: null,
        connected: false,
      });
      expect(requests).toHaveLength(0);
    }),
  );

  it.effect("gives the key alone when Jira refuses, and never shows the token", () =>
    Effect.gen(function* () {
      const { service, logs, captureLogs } = lookup(() =>
        Response.json({ errorMessages: [`bad token ${TOKEN}`] }, { status: 401 }),
      );
      const tickets = yield* service;
      const ticket = yield* tickets
        .read(KEY)
        .pipe(
          Effect.provideService(References.MinimumLogLevel, "All"),
          Effect.provide(captureLogs),
        );
      expect(ticket).toEqual({
        key: "AI-4935",
        url: "https://acme.atlassian.net/browse/AI-4935",
        summary: null,
        status: null,
        connected: true,
      });
      expect(logs).toHaveLength(1);
      expect(JSON.stringify([ticket, logs])).not.toContain(TOKEN);
    }),
  );

  it.effect("gives the key alone when the body is not an issue", () =>
    Effect.gen(function* () {
      const { service } = lookup(() => Response.json({ unexpected: true }));
      const tickets = yield* service;
      expect((yield* tickets.read(KEY)).summary).toBeNull();
    }),
  );

  it("reads the site as Settings saves it", () => {
    expect(JiraTicketLookup.jiraSiteOrigin("acme")).toBe("https://acme.atlassian.net");
    expect(JiraTicketLookup.jiraSiteOrigin("https://acme.atlassian.net/browse/X-1")).toBe(
      "https://acme.atlassian.net",
    );
    expect(JiraTicketLookup.jiraSiteOrigin("http://acme.atlassian.net")).toBeNull();
  });
});
