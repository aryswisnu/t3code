import { T, useGT } from "gt-react";

import { Toggle, ToggleGroup } from "../ui/toggle-group";

export type SidebarView = "threads" | "bots";

/** Switches the sidebar between the thread list and the bots. */
export function SidebarViewSwitch({
  view,
  onViewChange,
}: {
  readonly view: SidebarView;
  readonly onViewChange: (view: SidebarView) => void;
}) {
  const gt = useGT();
  return (
    <ToggleGroup
      aria-label={gt`Sidebar view`}
      className="w-full *:flex-1"
      value={[view]}
      onValueChange={(values) => {
        const next = values[0];
        if (next === "threads" || next === "bots") onViewChange(next);
      }}
    >
      <Toggle value="threads">
        <T>Threads</T>
      </Toggle>
      <Toggle value="bots">
        <T>Bots</T>
      </Toggle>
    </ToggleGroup>
  );
}
