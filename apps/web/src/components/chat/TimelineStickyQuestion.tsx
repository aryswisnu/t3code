import { useGT } from "gt-react";
import type { Ref } from "react";

import { resolveTimelineMinimapPreview, type TimelineMinimapItem } from "./timelineMinimapItems";

/**
 * The latest question above the viewport, pinned to the top of the timeline like a section
 * header. One overlay instead of sticky rows: the list is virtualized, so rows above the
 * viewport are unmounted. The timeline moves `frameRef` up as the next question arrives.
 */
export function TimelineStickyQuestion({
  item,
  lane,
  frameRef,
  onSelect,
}: {
  readonly item: TimelineMinimapItem;
  readonly lane: { readonly left: number; readonly width: number };
  readonly frameRef: Ref<HTMLDivElement>;
  readonly onSelect: (item: TimelineMinimapItem) => void;
}) {
  const gt = useGT();
  const text = resolveTimelineMinimapPreview(item)?.userText || gt`User message`;
  return (
    // Clips the header as it is pushed up, so it never covers what sits above the timeline.
    <div
      className="pointer-events-none absolute top-0 z-20 overflow-hidden pb-(--workspace-titlebar-scroll-fade-height)"
      style={{ left: lane.left, width: lane.width }}
    >
      <div ref={frameRef} className="relative bg-background pt-1">
        <button
          type="button"
          aria-label={gt`Jump to message: ${{ text }}`}
          className="pointer-events-auto ms-auto block w-fit max-w-full cursor-pointer rounded-md border border-border bg-message px-3 py-1.5 text-left text-message-foreground text-sm leading-5 shadow-sm hover:border-ring/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
          data-testid="timeline-sticky-question"
          onClick={() => onSelect(item)}
        >
          <span className="line-clamp-2 wrap-anywhere">{text}</span>
        </button>
        {/* Answer text scrolling up under the header fades out instead of meeting its edge. */}
        <div
          aria-hidden
          data-timeline-sticky-question-fade=""
          className="pointer-events-none absolute inset-x-0 top-full h-(--workspace-titlebar-scroll-fade-height) bg-linear-to-b from-background to-transparent"
        />
      </div>
    </div>
  );
}
