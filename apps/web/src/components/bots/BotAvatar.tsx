import { useState } from "react";

import { cn } from "~/lib/utils";

/** A bot's avatar image, or its letter or emoji on a disc of its color when it has none or it fails to load. */
export function BotAvatar(props: {
  readonly avatar: string;
  readonly color: string;
  readonly imageUrl?: string | undefined;
  readonly className?: string;
}) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const className = cn(
    "inline-flex size-5 shrink-0 items-center justify-center rounded-full font-medium text-white text-xs leading-none",
    props.className,
  );
  if (props.imageUrl !== undefined && props.imageUrl !== failedUrl) {
    const imageUrl = props.imageUrl;
    return (
      <img
        alt=""
        aria-hidden="true"
        src={imageUrl}
        decoding="async"
        draggable={false}
        className={cn(className, "object-cover")}
        style={{ backgroundColor: props.color }}
        onError={() => setFailedUrl(imageUrl)}
      />
    );
  }
  return (
    <span aria-hidden="true" className={className} style={{ backgroundColor: props.color }}>
      {props.avatar}
    </span>
  );
}
