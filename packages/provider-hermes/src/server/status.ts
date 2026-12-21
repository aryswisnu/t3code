import {
  ProviderDriverKind,
  type ModelCapabilities,
  type ServerProviderModel,
} from "@t3tools/contracts";
import {
  buildServerProvider,
  isCommandMissingCause,
  parseCliVersionResult,
  providerProbeEnvironment,
  resolveProviderProbeTimeoutMs,
  type ProviderProbeResult,
  type ServerProviderDraft,
  spawnAndCollect,
} from "@t3tools/provider-core/server/snapshotProbe";
import { createModelCapabilities } from "@t3tools/shared/model";
import { resolveSpawnCommand } from "@t3tools/shared/shell";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import { ChildProcess } from "effect/process";

import {
  HERMES_DEFAULT_PROFILE,
  type HermesProfile,
  hermesRoot,
  readHermesProfiles,
} from "../profiles.ts";
import { hermesRemoteCommand, hermesSshArgs, readRemoteHermesProfiles } from "../remote.ts";
import type { HermesSettings } from "../settings.ts";

const HERMES_DRIVER_KIND = ProviderDriverKind.make("hermes");
const HERMES_PRESENTATION = {
  displayName: "Hermes",
  showInteractionModeToggle: false,
  supportsTextGeneration: false,
  // Hermes profiles are bots: a bot chat picks one, model pickers never offer them.
  hiddenFromModelPickers: true,
} as const;
const EMPTY_CAPABILITIES: ModelCapabilities = createModelCapabilities({ optionDescriptors: [] });
// `hermes acp --version` starts Python and loads plugins first: about 2 s.
const VERSION_PROBE_TIMEOUT_MS = 20_000;

/** Each Hermes profile is a model; `default` is the provider default. */
const hermesProfileModels = (profiles: ReadonlyArray<HermesProfile>) =>
  profiles.map((profile): ServerProviderModel => ({
    slug: profile.name,
    name: profile.title,
    isCustom: false,
    ...(profile.name === HERMES_DEFAULT_PROFILE ? { isDefault: true } : {}),
    capabilities: EMPTY_CAPABILITIES,
  }));

const snapshot = (
  settings: HermesSettings,
  checkedAt: string,
  probe: ProviderProbeResult,
  models: ReadonlyArray<ServerProviderModel> = [],
) =>
  buildServerProvider({
    driver: HERMES_DRIVER_KIND,
    presentation: HERMES_PRESENTATION,
    enabled: settings.enabled,
    checkedAt,
    models,
    probe,
  });

export const buildInitialHermesProviderSnapshot = Effect.fn(
  "HermesProvider.buildInitialHermesProviderSnapshot",
)(function* (settings: HermesSettings): Effect.fn.Return<ServerProviderDraft> {
  return snapshot(settings, DateTime.formatIso(yield* DateTime.now), {
    installed: settings.enabled,
    version: null,
    status: "warning",
    auth: { status: "unknown" },
    message: settings.enabled
      ? "Checking Hermes CLI availability..."
      : "Hermes is disabled in T3 Code settings.",
  });
});

/**
 * Ready when `hermes acp --version` runs, on the SSH host when one is set; its models are the
 * profiles on that machine's disk.
 */
export const checkHermesProviderStatus = Effect.fn("checkHermesProviderStatus")(function* (
  settings: HermesSettings,
  environment: NodeJS.ProcessEnv,
  homeDirectory: string,
) {
  const checkedAt = DateTime.formatIso(yield* DateTime.now);
  if (!settings.enabled) {
    return snapshot(settings, checkedAt, {
      installed: false,
      version: null,
      status: "warning",
      auth: { status: "unknown" },
      message: "Hermes is disabled in T3 Code settings.",
    });
  }
  const probeEnvironment = providerProbeEnvironment(environment);
  const sshHost = settings.sshHost;
  const command = sshHost ? "ssh" : settings.binaryPath || "hermes";
  const args = sshHost
    ? hermesSshArgs(sshHost, hermesRemoteCommand(settings.binaryPath, ["acp", "--version"]))
    : ["acp", "--version"];
  const versionResult = yield* Effect.gen(function* () {
    const spawnCommand = yield* resolveSpawnCommand(command, args, {
      env: probeEnvironment,
    });
    return yield* spawnAndCollect(
      command,
      ChildProcess.make(spawnCommand.command, spawnCommand.args, {
        env: probeEnvironment,
        shell: spawnCommand.shell,
      }),
    );
  }).pipe(
    Effect.timeoutOption(
      resolveProviderProbeTimeoutMs("hermes", VERSION_PROBE_TIMEOUT_MS, environment),
    ),
    Effect.result,
  );
  if (Result.isFailure(versionResult) || Option.isNone(versionResult.success)) {
    const missing = Result.isFailure(versionResult) && isCommandMissingCause(versionResult.failure);
    return snapshot(settings, checkedAt, {
      installed: !missing,
      version: null,
      status: "error",
      auth: { status: "unknown" },
      message: missing
        ? sshHost
          ? "`ssh` is not installed or not on PATH."
          : "Hermes CLI (`hermes`) is not installed or not on PATH."
        : "Failed to run `hermes acp --version`.",
    });
  }
  const output = versionResult.success.value;
  if (output.code !== 0) {
    return snapshot(settings, checkedAt, {
      installed: true,
      version: null,
      status: "error",
      auth: { status: "unknown" },
      // ssh exits 255 when it cannot connect or authenticate.
      message:
        sshHost && output.code === 255
          ? `Could not reach ${sshHost} over SSH.`
          : "Hermes CLI is installed but failed to run.",
    });
  }
  const profiles = sshHost
    ? yield* readRemoteHermesProfiles({
        host: sshHost,
        binaryPath: settings.binaryPath,
        environment: probeEnvironment,
      }).pipe(Effect.result)
    : Result.succeed(yield* readHermesProfiles(yield* hermesRoot(environment, homeDirectory)));
  if (Result.isFailure(profiles)) {
    return snapshot(settings, checkedAt, {
      installed: true,
      version: parseCliVersionResult(output),
      status: "error",
      auth: { status: "unknown" },
      message: `Could not list the Hermes profiles on ${sshHost}.`,
    });
  }
  return snapshot(
    settings,
    checkedAt,
    {
      installed: true,
      version: parseCliVersionResult(output),
      status: "ready",
      auth: { status: "unknown" },
    },
    hermesProfileModels(profiles.success),
  );
});
