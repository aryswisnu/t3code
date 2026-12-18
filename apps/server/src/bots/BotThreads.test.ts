import { assert, it } from "@effect/vitest";
import { BotId, CommandId, NodeId, ProviderInstanceId, RunId, ThreadId } from "@t3tools/contracts";

import { mentionTask } from "./BotThreads.ts";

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
