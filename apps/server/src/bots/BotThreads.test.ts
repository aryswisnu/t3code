import { assert, describe, it } from "@effect/vitest";
import {
  BotId,
  CommandId,
  NodeId,
  ProviderInstanceId,
  RunId,
  type ServerProvider,
  ThreadId,
} from "@t3tools/contracts";

import { hermesSelection, leadingBotMention, mentionTask } from "./BotThreads.ts";

const hermes = { instanceId: ProviderInstanceId.make("hermes"), model: "reviewer" };

it("starts an @bot task under the caller's run on the bot's Hermes profile, in the caller's modes", () => {
  const caller = { runtimeMode: "approval-required", interactionMode: "plan" } as const;
  const command = mentionTask({
    mention: {
      commandId: CommandId.make("command-mention"),
      threadId: ThreadId.make("thread-caller"),
      slug: "reviewer",
      text: "Review the diff.",
    },
    bot: { id: BotId.make("reviewer"), name: "Reviewer" },
    modelSelection: hermes,
    caller,
    run: { id: RunId.make("run-caller"), rootNodeId: NodeId.make("node-caller") },
  });
  assert.deepStrictEqual(command, {
    type: "delegated_task.request",
    createdBy: "user",
    creationSource: "web",
    commandId: CommandId.make("command-mention"),
    parentThreadId: ThreadId.make("thread-caller"),
    parentRunId: RunId.make("run-caller"),
    parentNodeId: NodeId.make("node-caller"),
    task: "Review the diff.",
    title: "Reviewer",
    modelSelection: hermes,
    ...caller,
    completionWake: "always",
    botId: BotId.make("reviewer"),
  });
});

const providerSnapshot = (overrides: Partial<ServerProvider>) =>
  ({
    instanceId: ProviderInstanceId.make("hermes"),
    driver: "hermes",
    enabled: true,
    installed: true,
    status: "ready",
    auth: { status: "unknown" },
    models: [{ slug: "default" }, { slug: "reviewer" }],
    ...overrides,
  }) as unknown as ServerProvider;

describe("hermesSelection", () => {
  const bot = { id: BotId.make("reviewer") };

  it("runs the bot's profile on the ready Hermes provider", () => {
    assert.deepStrictEqual(hermesSelection([providerSnapshot({})], bot), hermes);
  });

  it("finds none when Hermes is missing, disabled, not ready or has no such profile", () => {
    assert.isNull(hermesSelection([], bot));
    assert.isNull(hermesSelection([providerSnapshot({ enabled: false })], bot));
    assert.isNull(hermesSelection([providerSnapshot({ installed: false })], bot));
    assert.isNull(hermesSelection([providerSnapshot({ status: "error" })], bot));
    assert.isNull(hermesSelection([providerSnapshot({ models: [] })], bot));
    assert.isNull(
      hermesSelection([providerSnapshot({ driver: "codex" } as Partial<ServerProvider>)], bot),
    );
  });
});

describe("leadingBotMention", () => {
  it("reads a leading @slug and its task, and nothing else", () => {
    assert.deepStrictEqual(leadingBotMention("  @release-bot ship it\nnow "), {
      slug: "release-bot",
      text: "ship it\nnow",
    });
    assert.strictEqual(leadingBotMention("@release-bot"), null);
    assert.strictEqual(leadingBotMention("@release-bot   "), null);
    assert.strictEqual(leadingBotMention("@release-bot's notes"), null);
    assert.strictEqual(leadingBotMention("ask @release-bot to ship"), null);
    assert.strictEqual(leadingBotMention("@Release ship"), null);
  });
});
