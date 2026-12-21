import { type ModelSelection, ProviderDriverKind } from "@t3tools/contracts";
import * as AcpSessionRuntime from "@t3tools/provider-acp/server/AcpSessionRuntime";
import {
  AcpProviderCapabilitiesV2,
  makeAcpAdapterV2,
  type AcpAdapterV2Flavor,
} from "@t3tools/provider-acp/server/adapter";
import { makeAcpNativeLoggerFactory } from "@t3tools/provider-acp/server/nativeLogging";
import {
  ProviderAdapterDriverCreateError,
  type ProviderAdapterDriver,
  type ProviderAdapterDriverCreateInput,
} from "@t3tools/provider-core/server/adapterDriver";
import type * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import { mergeProviderInstanceEnvironment } from "@t3tools/provider-core/server/instanceEnvironment";
import type * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ProviderEventLoggers from "@t3tools/provider-core/server/ProviderEventLoggers";
import type * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveSelfInvocation, type SelfInvocation } from "@t3tools/shared/nodeRuntime";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import type * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as EffectAcpErrors from "effect-acp/errors";

import { HERMES_DEFAULT_PROFILE, hermesRoot } from "../profiles.ts";
import { hermesRemoteCommand, hermesSshArgs, readRemoteHermesWorkspace } from "../remote.ts";
import { hermesProfileHome, readHermesSessionCwd } from "../sessions.ts";
import { HermesSettings } from "../settings.ts";

const HERMES_PROVIDER = ProviderDriverKind.make("hermes");
const DEFAULT_HERMES_SETTINGS = Schema.decodeSync(HermesSettings)({});

/** The Hermes profile a selection runs: its model, which the provider lists from the profiles. */
export const hermesProfileFor = (selection: Pick<ModelSelection, "model">): string =>
  selection.model.trim() || HERMES_DEFAULT_PROFILE;

/**
 * `hermes -p <profile> acp`: the profile is fixed for the process, so a session runs one bot.
 * With an SSH host it runs there under `ssh -T`; ending ssh closes Hermes' stdin, so Hermes exits.
 */
export function hermesAcpSpawnInput(
  settings: Pick<HermesSettings, "binaryPath"> & Partial<Pick<HermesSettings, "sshHost">>,
  profile: string,
  cwd: string,
  environment?: NodeJS.ProcessEnv,
): AcpSessionRuntime.AcpSpawnInput {
  const args = ["-p", profile, "acp"];
  return {
    ...(settings.sshHost
      ? {
          command: "ssh",
          args: hermesSshArgs(settings.sshHost, hermesRemoteCommand(settings.binaryPath, args)),
        }
      : { command: settings.binaryPath || "hermes", args }),
    cwd,
    ...(environment === undefined ? {} : { env: environment }),
  };
}

export interface HermesAdapterV2Options {
  readonly instanceId: Parameters<typeof makeAcpAdapterV2>[0]["instanceId"];
  readonly settings: HermesSettings;
  readonly environment: NodeJS.ProcessEnv;
  readonly selfInvocation: SelfInvocation;
  readonly nativeLogging?: Parameters<typeof makeAcpAdapterV2>[0]["nativeLogging"];
}

interface HermesHost {
  readonly fileSystem: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly homeDirectory: string;
}

// Hermes' session/load rewrites the session's cwd, so a resumed session keeps the workspace it has.
const resumeCwd = Effect.fn("HermesAdapterV2.resumeCwd")(
  function* (
    host: HermesHost,
    environment: NodeJS.ProcessEnv,
    profile: string,
    sessionId: string,
    fallback: string,
  ) {
    const home = yield* hermesProfileHome(
      yield* hermesRoot(environment, host.homeDirectory),
      profile,
    );
    const stored = yield* readHermesSessionCwd(host.path.join(home, "state.db"), sessionId);
    if (!stored) return fallback;
    const info = yield* host.fileSystem.stat(stored);
    return info.type === "Directory" ? stored : fallback;
  },
  (effect, host, _environment, _profile, _sessionId, fallback) =>
    effect.pipe(
      Effect.orElseSucceed(() => fallback),
      Effect.provideService(FileSystem.FileSystem, host.fileSystem),
      Effect.provideService(Path.Path, host.path),
    ),
);

function makeHermesAcpAdapterFlavor(
  options: HermesAdapterV2Options,
  host: HermesHost,
): AcpAdapterV2Flavor {
  const runtimeProfiles = new WeakMap<AcpSessionRuntime.AcpSessionRuntime["Service"], string>();
  return {
    driver: HERMES_PROVIDER,
    runtimeHarness: "Hermes",
    capabilities: AcpProviderCapabilitiesV2,
    makeRuntime: Effect.fn("HermesAdapterV2.makeRuntime")(function* (input) {
      const {
        runtimePolicy: _runtimePolicy,
        processEnvironment,
        modelSelection,
        ...runtimeOptions
      } = input;
      const profile = hermesProfileFor(modelSelection);
      const environment = { ...options.environment, ...processEnvironment };
      const sshHost = options.settings.sshHost;
      // A remote Hermes works in a remote folder; ssh itself starts in the local project folder.
      const cwd = sshHost
        ? yield* readRemoteHermesWorkspace(
            { host: sshHost, binaryPath: options.settings.binaryPath, environment },
            profile,
            input.resumeSessionId,
          ).pipe(
            Effect.mapError(
              (cause) => new EffectAcpErrors.AcpSpawnError({ command: "ssh", cause }),
            ),
          )
        : input.resumeSessionId === undefined
          ? input.cwd
          : yield* resumeCwd(host, environment, profile, input.resumeSessionId, input.cwd);
      const context = yield* Layer.build(
        AcpSessionRuntime.layer({
          ...runtimeOptions,
          cwd,
          spawn: hermesAcpSpawnInput(options.settings, profile, input.cwd, environment),
        }),
      );
      const runtime = yield* Effect.service(AcpSessionRuntime.AcpSessionRuntime).pipe(
        Effect.provide(context),
      );
      runtimeProfiles.set(runtime, profile);
      return runtime;
    }),
    // The profile picks Hermes' model, so T3 writes no model option. Another profile needs a new process.
    applyModelSelection: ({ runtime, modelSelection }) => {
      const running = runtimeProfiles.get(runtime);
      const requested = hermesProfileFor(modelSelection);
      return running === undefined || running === requested
        ? Effect.undefined
        : Effect.fail(
            EffectAcpErrors.AcpRequestError.invalidParams(
              `This chat runs the Hermes profile '${running}'. Start a new chat for '${requested}'.`,
            ),
          );
    },
  };
}

export const makeHermesAdapterV2 = Effect.fn("makeHermesAdapterV2")(function* (
  options: HermesAdapterV2Options,
) {
  const host: HermesHost = {
    fileSystem: yield* FileSystem.FileSystem,
    path: yield* Path.Path,
    homeDirectory: yield* HostProcess.HomeDirectory,
  };
  return yield* makeAcpAdapterV2({
    instanceId: options.instanceId,
    flavor: makeHermesAcpAdapterFlavor(options, host),
    selfInvocation: options.selfInvocation,
    ...(options.nativeLogging === undefined ? {} : { nativeLogging: options.nativeLogging }),
  });
});

export type HermesAdapterV2DriverEnv =
  | ChildProcessSpawner.ChildProcessSpawner
  | SecureRandom.SecureRandom
  | FileSystem.FileSystem
  | IdAllocator.IdAllocatorV2
  | Path.Path
  | McpProviderSessions.McpProviderSessions
  | ProviderEventLoggers.ProviderEventLoggers
  | ProviderHost.ProviderHost;

export const HermesAdapterV2Driver: ProviderAdapterDriver<
  HermesSettings,
  HermesAdapterV2DriverEnv
> = {
  driverKind: HERMES_PROVIDER,
  configSchema: HermesSettings,
  defaultConfig: (): HermesSettings => DEFAULT_HERMES_SETTINGS,
  create: Effect.fn("HermesAdapterV2Driver.create")(
    function* (input: ProviderAdapterDriverCreateInput<HermesSettings>) {
      const hostEnvironment = yield* HostProcess.Environment;
      const selfInvocation = yield* resolveSelfInvocation();
      const providerEventLoggers = yield* ProviderEventLoggers.ProviderEventLoggers;
      const makeNativeLogger = yield* makeAcpNativeLoggerFactory();
      return yield* makeHermesAdapterV2({
        instanceId: input.instanceId,
        settings: { ...input.config, enabled: input.enabled },
        environment: yield* mergeProviderInstanceEnvironment(input.environment, hostEnvironment),
        selfInvocation,
        nativeLogging: (threadId) =>
          makeNativeLogger({
            nativeEventLogger: providerEventLoggers.native,
            provider: HERMES_PROVIDER,
            threadId,
          }),
      });
    },
    (effect, input) =>
      effect.pipe(
        Effect.mapError(
          (cause) =>
            new ProviderAdapterDriverCreateError({
              driver: HERMES_PROVIDER,
              instanceId: input.instanceId,
              detail: "Failed to create the Hermes ACP adapter.",
              cause,
            }),
        ),
      ),
  ),
};
