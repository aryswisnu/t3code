import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProviderInstanceId, ProviderSessionId, ThreadId } from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { makeHermesAdapterV2 } from "@t3tools/provider-hermes/server";
import * as TestProviderHost from "@t3tools/provider-testing/TestProviderHost";
import { resolveSelfInvocation } from "@t3tools/shared/nodeRuntime";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";

import * as DocumentText from "../../provider/DocumentText.ts";
import { makeTurnInput } from "./AcpAdapterV2.testkit.ts";

const layerTest = Layer.mergeAll(
  DocumentText.layer,
  IdAllocator.layer,
  McpProviderSessions.layer,
  TestProviderHost.layer().pipe(
    Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  ),
).pipe(Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));

// A stand-in for `hermes -p <profile> acp`: it logs its argv and every request, and replays a
// Telegram conversation on session/load the way Hermes does.
const FAKE_HERMES_AGENT = `
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";
const log = (entry) => appendFileSync(process.env.FAKE_HERMES_LOG, JSON.stringify(entry) + "\\n");
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\\n");
log({ argv: process.argv.slice(2) });
createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line);
  if (message.method === undefined) return;
  log({ method: message.method, sessionId: message.params?.sessionId });
  if (message.id === undefined) return;
  const reply = (result) => send({ id: message.id, result });
  const update = (sessionId, sessionUpdate, text) =>
    send({ method: "session/update", params: { sessionId, update: { sessionUpdate, content: { type: "text", text } } } });
  switch (message.method) {
    case "initialize":
      return reply({
        protocolVersion: 1,
        agentCapabilities: { loadSession: true, sessionCapabilities: { fork: {}, list: {}, resume: {} } },
        authMethods: [],
      });
    case "session/load": {
      const { sessionId } = message.params;
      update(sessionId, "user_message_chunk", "Plan a trip to Japan");
      update(sessionId, "agent_message_chunk", "Booked ");
      update(sessionId, "agent_message_chunk", "the flights");
      update(sessionId, "user_message_chunk", "And a hotel?");
      update(sessionId, "agent_message_chunk", "Done");
      return reply({ _meta: { hermes: { sessionProvenance: { source: "telegram" } } } });
    }
    case "session/new":
      return reply({ sessionId: "fresh-session" });
    case "session/prompt":
      update(message.params.sessionId, "agent_message_chunk", "Continuing");
      return reply({ stopReason: "end_turn" });
    default:
      return reply({});
  }
});
`;

it.layer(layerTest)("Hermes adapter", (it) => {
  it.effect(
    "a chat bound to a Hermes session loads it, shows its history, and prompts the same session",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-fake-hermes-" });
        const agent = path.join(dir, "agent.mjs");
        const binary = path.join(dir, "hermes");
        const log = path.join(dir, "requests.log");
        yield* fs.writeFileString(agent, FAKE_HERMES_AGENT);
        yield* fs.writeFileString(
          binary,
          `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(agent)} "$@"\n`,
        );
        yield* fs.chmod(binary, 0o755);
        yield* fs.writeFileString(log, "");

        const instanceId = ProviderInstanceId.make("hermes");
        const adapter = yield* makeHermesAdapterV2({
          instanceId,
          settings: { enabled: true, binaryPath: binary },
          environment: { ...process.env, FAKE_HERMES_LOG: log },
          selfInvocation: yield* resolveSelfInvocation(),
        });
        const threadId = ThreadId.make("thread-hermes-session");
        const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: dir,
        });
        const modelSelection = { instanceId, model: "cto-assistant" } as const;
        const hermesSessionId = "20261220_225039_9e4c79";
        const runtime = yield* adapter.openSession({
          threadId,
          providerSessionId: ProviderSessionId.make("provider-session-hermes"),
          modelSelection,
          runtimePolicy,
          initialNativeThreadId: hermesSessionId,
        });
        const providerThread = yield* runtime.ensureThread({
          threadId,
          modelSelection,
          runtimePolicy,
        });
        assert.equal(providerThread.nativeThreadRef?.nativeId, hermesSessionId);

        const snapshot = yield* runtime.readThreadSnapshot({ providerThread });
        assert.deepStrictEqual(
          snapshot.messages.map((message) => `${message.role}:${message.text}`),
          [
            "user:Plan a trip to Japan",
            "assistant:Booked the flights",
            "user:And a hotel?",
            "assistant:Done",
          ],
        );

        yield* runtime.startTurn(
          makeTurnInput({
            threadId,
            providerThread,
            instanceId,
            runtimePolicy,
            modelSelection,
            now: yield* DateTime.now,
            ordinal: 1,
          }),
        );
        yield* runtime.events.pipe(
          Stream.filter((event) => event.type === "turn.terminal"),
          Stream.runHead,
        );

        const entries = (yield* fs.readFileString(log))
          .trim()
          .split("\n")
          .map(
            (line) => JSON.parse(line) as { argv?: string[]; method?: string; sessionId?: string },
          );
        assert.deepStrictEqual(entries[0]?.argv, ["-p", "cto-assistant", "acp"]);
        const methods = entries.flatMap((entry) => (entry.method === undefined ? [] : [entry]));
        assert.notInclude(
          methods.map((entry) => entry.method),
          "session/new",
        );
        assert.deepStrictEqual(
          methods
            .filter((entry) => entry.method === "session/load" || entry.method === "session/prompt")
            .map((entry) => [entry.method, entry.sessionId]),
          [
            ["session/load", hermesSessionId],
            ["session/prompt", hermesSessionId],
          ],
        );
      }).pipe(Effect.scoped),
  );
});
