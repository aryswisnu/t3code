import { ProviderDriverKind } from "@t3tools/contracts";
import { defineProviderClient } from "@t3tools/provider-core/client";

import { HermesSettings } from "./settings.ts";

export const hermesClient = defineProviderClient({
  driverKind: ProviderDriverKind.make("hermes"),
  label: "Hermes",
  featured: false,
  settingsSchema: HermesSettings,
  icon: {
    viewBox: "0 0 24 24",
    fill: { light: "#6D28D9", dark: "#A78BFA" },
    paths: [
      {
        d: "M7 4h2.5v6.75h5V4H17v16h-2.5v-6.75h-5V20H7zM1 6.5l4.5 1.5v2L1 8.5zM23 6.5l-4.5 1.5v2L23 8.5z",
      },
    ],
  },
});
