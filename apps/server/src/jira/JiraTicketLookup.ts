/**
 * The name and status of a Jira ticket for the thread details panel, read with the Jira
 * credential saved in Settings. A ticket that cannot be read still has its key and link.
 *
 * @module jira/JiraTicketLookup
 */
import { IssueTrackerKind, type JiraTicket, type JiraTicketKey } from "@t3tools/contracts";
import * as IssueTrackerHost from "@t3tools/source-control-core/server/IssueTrackerHost";
import * as Cache from "effect/Cache";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

import * as IssueTrackerHostLive from "../issue/IssueTrackerHostLive.ts";

const JIRA = IssueTrackerKind.make("jira");
export const DEFAULT_JIRA_ORIGIN = "https://edgeprop.atlassian.net";
export const JIRA_TICKET_TTL = Duration.minutes(5);
// A failed read is retried sooner, so a ticket recovers once Jira answers again.
const FAILED_READ_TTL = Duration.minutes(1);
const REQUEST_TIMEOUT = "10 seconds";

const IssueFields = Schema.Struct({
  fields: Schema.Struct({
    summary: Schema.String,
    status: Schema.Struct({
      name: Schema.String,
      statusCategory: Schema.optional(Schema.NullOr(Schema.Struct({ key: Schema.String }))),
    }),
  }),
});

/** `acme`, `acme.atlassian.net` or a page of the site, as an https origin; null otherwise. */
export function jiraSiteOrigin(site: string): string | null {
  const trimmed = site.trim();
  const named = /^[a-z0-9-]+$/i.test(trimmed) ? `${trimmed}.atlassian.net` : trimmed;
  const url = URL.parse(/^[a-z][a-z0-9+.-]*:\/\//i.test(named) ? named : `https://${named}`);
  return url === null || url.protocol !== "https:" || !url.hostname.includes(".")
    ? null
    : url.origin;
}

export class JiraTicketLookup extends Context.Service<
  JiraTicketLookup,
  { readonly read: (key: JiraTicketKey) => Effect.Effect<JiraTicket> }
>()("t3/jira/JiraTicketLookup") {}

export const make = Effect.gen(function* () {
  const httpClient = yield* HttpClient.HttpClient;
  const host = yield* IssueTrackerHost.IssueTrackerHost;

  const lookup = Effect.fn("JiraTicketLookup.lookup")(function* (key: JiraTicketKey) {
    const keyOnly = (origin: string, connected: boolean): JiraTicket => ({
      key,
      url: `${origin}/browse/${key}`,
      summary: null,
      status: null,
      connected,
    });
    const credential = yield* host.credentials
      .get(JIRA)
      .pipe(Effect.orElseSucceed(() => Option.none()));
    if (Option.isNone(credential)) return keyOnly(DEFAULT_JIRA_ORIGIN, false);
    const origin = jiraSiteOrigin(credential.value.fields["site"] ?? "");
    const email = credential.value.fields["email"]?.trim() ?? "";
    if (origin === null || email.length === 0) return keyOnly(DEFAULT_JIRA_ORIGIN, false);

    const request = HttpClientRequest.get(`${origin}/rest/api/3/issue/${key}`, {
      urlParams: { fields: "summary,status" },
    }).pipe(
      HttpClientRequest.acceptJson,
      HttpClientRequest.basicAuth(email, credential.value.token),
    );
    const read = httpClient
      .execute(request)
      .pipe(
        Effect.flatMap(HttpClientResponse.filterStatusOk),
        Effect.flatMap(HttpClientResponse.schemaBodyJson(IssueFields)),
        Effect.timeout(REQUEST_TIMEOUT),
      );
    return yield* read.pipe(
      Effect.map(({ fields }): JiraTicket => ({
        ...keyOnly(origin, true),
        summary: fields.summary,
        status: { name: fields.status.name, category: fields.status.statusCategory?.key ?? null },
      })),
      // The cause carries the signed request, so only the key is logged.
      Effect.catchCause(() =>
        Effect.logDebug("Jira ticket could not be read", { key }).pipe(
          Effect.as(keyOnly(origin, true)),
        ),
      ),
    );
  });

  const tickets = yield* Cache.makeWith(lookup, {
    capacity: 500,
    timeToLive: (exit) =>
      Exit.isSuccess(exit) && exit.value.summary !== null
        ? JIRA_TICKET_TTL
        : Exit.isSuccess(exit) && exit.value.connected
          ? FAILED_READ_TTL
          : // A credential saved in Settings applies at the next read.
            Duration.zero,
  });

  return JiraTicketLookup.of({
    read: Effect.fn("JiraTicketLookup.read")((key: JiraTicketKey) => Cache.get(tickets, key)),
  });
});

export const layer = Layer.effect(JiraTicketLookup, make).pipe(
  Layer.provide(IssueTrackerHostLive.layer),
);
