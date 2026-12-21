import { cn } from "~/lib/utils";

/** A bot's letter or emoji on a disc of its color. */
export function BotAvatar(props: {
  readonly avatar: string;
  readonly color: string;
  readonly className?: string;
}) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-flex size-5 shrink-0 items-center justify-center rounded-full font-medium text-white text-xs leading-none",
        props.className,
      )}
      style={{ backgroundColor: props.color }}
    >
      {props.avatar}
    </span>
  );
}
