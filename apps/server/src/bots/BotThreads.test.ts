import { assert, describe, it } from "@effect/vitest";
import {
  BotId,
  CommandId,
  DEFAULT_SERVER_SETTINGS,
  NodeId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  type ServerProvider,
  ThreadId,
} from "@t3tools/contracts";

import { defaultHomeModel, leadingBotMention, mentionTask } from "./BotThreads.ts";

it("starts an @bot task under the caller's run with the caller's model and modes", () => {
  const caller = {
    modelSelection: { instanceId: ProviderInstanceId.make("claude-local"), model: "claude-opus" },
    runtimeMode: "approval-required",
    interactionMode: "plan",
  } as const;
  const command = mentionTask({
    mention: {
      commandId: CommandId.make("command-mention"),
      threadId: ThreadId.make("thread-caller"),
      slug: "reviewer",
      text: "Review the diff.",
    },
    bot: { id: BotId.make("bot-reviewer"), name: "Reviewer", avatar: "🔍" },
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
    title: "🔍 Reviewer",
    ...caller,
    completionWake: "always",
    botId: BotId.make("bot-reviewer"),
  });
});

const providerSnapshot = (
  instanceId: string,
  models: ReadonlyArray<{ slug: string; isDefault?: boolean; isLegacy?: boolean }>,
  overrides: Partial<ServerProvider> = {},
) =>
  ({
    instanceId: ProviderInstanceId.make(instanceId),
    enabled: true,
    installed: true,
    status: "ready",
    auth: { status: "authenticated" },
    models,
    ...overrides,
  }) as unknown as ServerProvider;

describe("defaultHomeModel", () => {
  const project = ProjectId.make("project-home");
  const codex = providerSnapshot("codex", [
    { slug: "gpt-old", isLegacy: true },
    { slug: "gpt-5" },
    { slug: "gpt-5-codex", isDefault: true },
  ]);
  const claude = providerSnapshot("claudeAgent", [{ slug: "claude-opus" }]);

  it("uses the project's default model, then the app's, then the first available model", () => {
    const projectDefault = {
      instanceId: ProviderInstanceId.make("claudeAgent"),
      model: "claude-opus",
    };
    const appDefault = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" };
    assert.deepStrictEqual(
      defaultHomeModel(
        {
          ...DEFAULT_SERVER_SETTINGS,
          defaultModelSelection: appDefault,
          projectSettingsOverrides: { [project]: { defaultModelSelection: projectDefault } },
        },
        { id: project, defaultModelSelection: null },
        [codex, claude],
      ),
      projectDefault,
    );
    assert.deepStrictEqual(
      defaultHomeModel(
        { ...DEFAULT_SERVER_SETTINGS, defaultModelSelection: appDefault },
        { id: project, defaultModelSelection: null },
        [codex, claude],
      ),
      appDefault,
    );
    assert.deepStrictEqual(
      defaultHomeModel(DEFAULT_SERVER_SETTINGS, { id: project, defaultModelSelection: null }, [
        codex,
        claude,
      ]),
      { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5-codex" },
    );
  });

  it("skips a configured model whose provider cannot run, and finds none without a ready provider", () => {
    const signedOut = providerSnapshot("claudeAgent", [{ slug: "claude-opus" }], {
      auth: { status: "unauthenticated" },
    } as Partial<ServerProvider>);
    const appDefault = { instanceId: ProviderInstanceId.make("claudeAgent"), model: "claude-opus" };
    assert.deepStrictEqual(
      defaultHomeModel({ ...DEFAULT_SERVER_SETTINGS, defaultModelSelection: appDefault }, null, [
        signedOut,
        codex,
      ]),
      { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5-codex" },
    );
    assert.strictEqual(defaultHomeModel(DEFAULT_SERVER_SETTINGS, null, [signedOut]), null);
  });

  it("trusts a configured model whose provider has not reported yet, as at server start", () => {
    const appDefault = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" };
    assert.deepStrictEqual(
      defaultHomeModel({ ...DEFAULT_SERVER_SETTINGS, defaultModelSelection: appDefault }, null, []),
      appDefault,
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
