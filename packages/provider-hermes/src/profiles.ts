import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Yaml from "yaml";

/** A Hermes Agent profile: a bot with its own soul, memory and model, run by `hermes -p <name>`. */
export interface HermesProfile {
  readonly name: string;
  readonly title: string;
  readonly avatar: HermesAvatar | null;
}

/** A profile's `assets/avatar.<ext>`; `version` changes whenever the file does. */
export interface HermesAvatar {
  readonly fileName: string;
  readonly mimeType: string;
  readonly version: string;
}

// Hermes tui_gateway methods_profiles _ASSET_EXTS, in its lookup order.
export const HERMES_AVATAR_TYPES: ReadonlyArray<readonly [extension: string, mimeType: string]> = [
  ["png", "image/png"],
  ["jpg", "image/jpeg"],
  ["webp", "image/webp"],
];

/** The avatar for the first `assets/avatar.<ext>` that is a file, as Hermes picks it. */
export const hermesAvatar = (
  extension: string,
  modifiedAtMs: number,
  size: number,
): HermesAvatar | null => {
  const mimeType = HERMES_AVATAR_TYPES.find(([candidate]) => candidate === extension)?.[1];
  return mimeType === undefined
    ? null
    : { fileName: `avatar.${extension}`, mimeType, version: `${Math.trunc(modifiedAtMs)}-${size}` };
};

export const HERMES_DEFAULT_PROFILE = "default";
const DEFAULT_PROFILE_TITLE = "Hermes";

// Hermes 1.0.6 hermes_constants: PROFILE_ID_RE and _PROFILE_IDENTITY_MARKERS.
export const HERMES_PROFILE_NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/;
export const HERMES_PROFILE_IDENTITY_MARKERS = [
  "config.yaml",
  ".env",
  "SOUL.md",
  "profile.yaml",
  "auth.json",
  "state.db",
];

const decodeProfileYaml = Schema.decodeUnknownOption(
  Schema.Struct({
    ui_meta: Schema.optional(
      Schema.Struct({
        "hermes-bots": Schema.optional(Schema.Struct({ title: Schema.optional(Schema.String) })),
      }),
    ),
  }),
);

const profileYamlTitle = (text: string): string | undefined => {
  let parsed: unknown;
  try {
    parsed = Yaml.parse(text);
  } catch {
    return undefined;
  }
  const title = Option.getOrUndefined(decodeProfileYaml(parsed))?.ui_meta?.["hermes-bots"]?.title;
  return title?.trim() || undefined;
};

/** A profile titled by its profile.yaml `ui_meta.hermes-bots.title`, else by its name. */
export const hermesProfileFromYaml = (
  name: string,
  profileYaml: string | null,
  avatar: HermesAvatar | null,
): HermesProfile => ({
  name,
  title:
    (profileYaml === null ? undefined : profileYamlTitle(profileYaml)) ??
    (name === HERMES_DEFAULT_PROFILE ? DEFAULT_PROFILE_TITLE : name),
  avatar,
});

/** The profile's avatar file on this machine, or null. */
export const readHermesAvatar = Effect.fn("readHermesAvatar")(function* (home: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  for (const [extension] of HERMES_AVATAR_TYPES) {
    const info = yield* fs
      .stat(path.join(home, "assets", `avatar.${extension}`))
      .pipe(Effect.orElseSucceed(() => null));
    if (info?.type !== "File") continue;
    return hermesAvatar(
      extension,
      Option.match(info.mtime, { onNone: () => 0, onSome: (date) => date.getTime() }),
      Number(info.size),
    );
  }
  return null;
});

/** Hermes' root: HERMES_HOME (or the root above a profile it names), else `~/.hermes`. */
export const hermesRoot = Effect.fn("hermesRoot")(function* (
  environment: NodeJS.ProcessEnv,
  homeDirectory: string,
) {
  const path = yield* Path.Path;
  const configured = environment.HERMES_HOME?.trim();
  if (!configured) return path.join(homeDirectory, ".hermes");
  const home = expandHomePath(configured, homeDirectory);
  const parent = path.dirname(home);
  return path.basename(parent) === "profiles" ? path.dirname(parent) : home;
});

/**
 * The profiles `hermes profile list` shows: `default` (the root itself), then each named
 * profile folder with an identity file and no delete tombstone, by name.
 */
export const readHermesProfiles = Effect.fn("readHermesProfiles")(function* (root: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const isDirectory = (target: string) =>
    fs.stat(target).pipe(
      Effect.map((info) => info.type === "Directory"),
      Effect.orElseSucceed(() => false),
    );
  const exists = (target: string) => fs.exists(target).pipe(Effect.orElseSucceed(() => false));
  const readProfile = (name: string, home: string) =>
    Effect.all([
      fs.readFileString(path.join(home, "profile.yaml")).pipe(Effect.orElseSucceed(() => null)),
      readHermesAvatar(home),
    ]).pipe(
      Effect.map(([profileYaml, avatar]) => hermesProfileFromYaml(name, profileYaml, avatar)),
    );

  if (!(yield* isDirectory(root))) return [];
  const profiles: Array<HermesProfile> = [yield* readProfile(HERMES_DEFAULT_PROFILE, root)];
  const profilesDir = path.join(root, "profiles");
  const names = yield* fs.readDirectory(profilesDir).pipe(Effect.orElseSucceed(() => []));
  for (const name of names.toSorted()) {
    if (name === HERMES_DEFAULT_PROFILE || !HERMES_PROFILE_NAME.test(name)) continue;
    const home = path.join(profilesDir, name);
    if (!(yield* isDirectory(home))) continue;
    if (yield* exists(path.join(profilesDir, ".deleted", name))) continue;
    const markers = yield* Effect.forEach(HERMES_PROFILE_IDENTITY_MARKERS, (marker) =>
      exists(path.join(home, marker)),
    );
    if (!markers.includes(true)) continue;
    profiles.push(yield* readProfile(name, home));
  }
  return profiles;
});
