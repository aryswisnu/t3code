import type { Bot } from "@t3tools/contracts";
import { useGT } from "gt-react";

import { BotAvatar } from "../bots/BotAvatar";
import { ComposerControl, type ComposerControlSize } from "./ComposerControl";

/** The model picker's place in a bot chat: the bot alone, which the chat cannot switch away from. */
export function ComposerBotModelLock(props: {
  readonly bot: Pick<Bot, "name" | "avatar" | "color" | "avatarUrl">;
  readonly size: ComposerControlSize;
}) {
  const gt = useGT();
  return (
    <ComposerControl
      size={props.size}
      disabled
      data-chat-bot-model-lock="true"
      aria-label={gt`Model: ${{ name: props.bot.name }}. A bot chat always runs as its bot.`}
      className="min-w-0 shrink disabled:opacity-100"
    >
      <BotAvatar
        avatar={props.bot.avatar}
        color={props.bot.color}
        imageUrl={props.bot.avatarUrl}
        className="size-4 text-2xs"
      />
      <span data-composer-control-label className="min-w-0 truncate">
        {props.bot.name}
      </span>
    </ComposerControl>
  );
}
