import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as NodeSqlite from "node:sqlite";

import { HERMES_DEFAULT_PROFILE } from "./profiles.ts";

/** One conversation of `hermes sessions list`: a compressed lineage under its tip's id. */
export interface HermesSession {
  /** The lineage tip, the session Hermes continues. */
  readonly id: string;
  /** Every session of the lineage, root first. */
  readonly lineageIds: ReadonlyArray<string>;
  readonly title: string | null;
  readonly source: string;
  /** Epoch seconds. */
  readonly lastActiveAt: number;
  readonly messageCount: number;
}

export class HermesStateReadError extends Schema.TaggedError<HermesStateReadError>()(
  "HermesStateReadError",
  { stateDb: Schema.String, cause: Schema.Defect() },
) {
  override get message(): string {
    return `Could not read Hermes sessions from ${this.stateDb}.`;
  }
}

/** The folder `hermes -p <profile>` keeps its state.db in. */
export const hermesProfileHome = Effect.fn("hermesProfileHome")(function* (
  root: string,
  profile: string,
) {
  const path = yield* Path.Path;
  return profile === HERMES_DEFAULT_PROFILE ? root : path.join(root, "profiles", profile);
});

const TITLE_PREVIEW_LENGTH = 80;

const jsonField = (column: string, field: string) =>
  `(CASE WHEN json_valid(${column}) THEN json_extract(${column}, '$.${field}') END)`;

// Hermes 1.0.6 hermes_cli/sessions_cmd.py `_AUTOMATED_SOURCES`, plus delegate runs, which its
// default list leaves out unless `sessions.show_subagents` is on.
const HIDDEN_SOURCES = ["cron", "webhook", "push", "kanban", "tool", "oneshot", "subagent"];

// persistence/sqlite/conversation: roots and branch/reset children are listed; a compression
// continuation is folded into its root's lineage, whose tip the row shows.
const LINEAGES_SQL = `
  WITH RECURSIVE
  heads AS (
    SELECT s.id FROM sessions s
    WHERE s.source NOT IN (${HIDDEN_SOURCES.map(() => "?").join(", ")})
      AND COALESCE(s.created_source, '') <> 'subagent'
      AND s.archived = 0 AND s.hidden = 0
      AND (s.parent_session_id IS NULL
        OR ${jsonField("s.model_config", "_branched_from")} IS NOT NULL
        OR ${jsonField("s.model_config", "_reset_from")} IS NOT NULL)
      AND ${jsonField("s.model_config", "_delegate_from")} IS NULL
  ),
  chain(root_id, id, depth) AS (
    SELECT id, id, 0 FROM heads
    UNION ALL
    SELECT chain.root_id, child.id, chain.depth + 1
    FROM chain
    JOIN sessions parent ON parent.id = chain.id AND parent.end_reason = 'compression'
    JOIN sessions child ON child.parent_session_id = parent.id
    WHERE chain.depth < 1000
      AND ${jsonField("child.model_config", "_branched_from")} IS NULL
      AND ${jsonField("child.model_config", "_delegate_from")} IS NULL
      AND ${jsonField("child.model_config", "_reset_from")} IS NULL
      AND COALESCE(child.source, '') <> 'tool'
  )
  SELECT chain.root_id, s.id, s.source, s.created_source, s.title, s.message_count,
    MAX(
      COALESCE(s.last_activity_at, 0),
      COALESCE((SELECT MAX(m.timestamp) FROM messages m WHERE m.session_id = s.id), 0),
      s.started_at
    ) AS last_active
  FROM chain JOIN sessions s ON s.id = chain.id
  ORDER BY chain.root_id, chain.depth, s.started_at
`;

interface SegmentRow {
  readonly root_id: string;
  readonly id: string;
  readonly source: string;
  readonly created_source: string | null;
  readonly title: string | null;
  readonly message_count: number | null;
  readonly last_active: number;
}

const firstUserMessage = (db: NodeSqlite.DatabaseSync, ids: ReadonlyArray<string>) => {
  const row = db
    .prepare(
      `SELECT content FROM messages
       WHERE session_id IN (${ids.map(() => "?").join(", ")})
         AND role = 'user' AND TRIM(COALESCE(content, '')) <> ''
       ORDER BY timestamp, id LIMIT 1`,
    )
    .get(...ids);
  return typeof row?.content === "string"
    ? row.content.replace(/\s+/g, " ").trim().slice(0, TITLE_PREVIEW_LENGTH)
    : null;
};

const readLineages = (
  db: NodeSqlite.DatabaseSync,
  options: { readonly limit?: number; readonly id?: string },
): ReadonlyArray<HermesSession> => {
  const rows = db.prepare(LINEAGES_SQL).all(...HIDDEN_SOURCES) as unknown as Array<SegmentRow>;
  const lineages = new Map<string, Array<SegmentRow>>();
  for (const row of rows) {
    const segments = lineages.get(row.root_id);
    if (segments === undefined) lineages.set(row.root_id, [row]);
    else segments.push(row);
  }
  const sessions = [...lineages.values()]
    .filter(
      (segments) =>
        segments.some((segment) => (segment.message_count ?? 0) > 0) &&
        (options.id === undefined || segments.some((segment) => segment.id === options.id)),
    )
    .map((segments) => {
      const root = segments[0]!;
      const tip = segments.at(-1)!;
      return {
        segments,
        session: {
          id: tip.id,
          lineageIds: segments.map((segment) => segment.id),
          title: segments.findLast((segment) => segment.title?.trim())?.title?.trim() ?? null,
          // Gateway rows store `local` and keep the surface that made them.
          source: root.source === "local" ? (root.created_source ?? root.source) : root.source,
          lastActiveAt: tip.last_active,
          messageCount: tip.message_count ?? 0,
        } satisfies HermesSession,
      };
    })
    .toSorted((a, b) => b.session.lastActiveAt - a.session.lastActiveAt)
    .slice(0, options.limit);
  return sessions.map(({ session }) =>
    session.title === null
      ? { ...session, title: firstUserMessage(db, session.lineageIds) }
      : session,
  );
};

/**
 * The profile's sessions as `hermes sessions list` shows them, newest first. The database is
 * opened read-only, so Hermes' writers and its WAL are never touched.
 */
export const readHermesSessions = Effect.fn("readHermesSessions")(function* (
  stateDb: string,
  options: { readonly limit?: number; readonly id?: string } = {},
) {
  const fs = yield* FileSystem.FileSystem;
  if (!(yield* fs.exists(stateDb).pipe(Effect.orElseSucceed(() => false)))) return [];
  return yield* Effect.try({
    try: () => {
      const db = new NodeSqlite.DatabaseSync(stateDb, { readOnly: true });
      try {
        db.exec("PRAGMA busy_timeout = 1000");
        return readLineages(db, options);
      } finally {
        db.close();
      }
    },
    catch: (cause) => new HermesStateReadError({ stateDb, cause }),
  });
});

// The bound id and the compression continuations Hermes rotated to after it.
const SESSION_CWD_SQL = `
  WITH RECURSIVE chain(id, depth) AS (
    SELECT ?, 0
    UNION ALL
    SELECT child.id, chain.depth + 1
    FROM chain
    JOIN sessions parent ON parent.id = chain.id AND parent.end_reason = 'compression'
    JOIN sessions child ON child.parent_session_id = parent.id
    WHERE chain.depth < 1000
      AND ${jsonField("child.model_config", "_branched_from")} IS NULL
      AND ${jsonField("child.model_config", "_delegate_from")} IS NULL
      AND ${jsonField("child.model_config", "_reset_from")} IS NULL
  )
  SELECT s.cwd FROM chain JOIN sessions s ON s.id = chain.id
  WHERE TRIM(COALESCE(s.cwd, '')) <> ''
  ORDER BY chain.depth DESC LIMIT 1
`;

/** The workspace a Hermes session last ran in: its latest lineage segment's `cwd`, if any. */
export const readHermesSessionCwd = Effect.fn("readHermesSessionCwd")(function* (
  stateDb: string,
  sessionId: string,
) {
  const fs = yield* FileSystem.FileSystem;
  if (!(yield* fs.exists(stateDb).pipe(Effect.orElseSucceed(() => false)))) return null;
  return yield* Effect.try({
    try: () => {
      const db = new NodeSqlite.DatabaseSync(stateDb, { readOnly: true });
      try {
        db.exec("PRAGMA busy_timeout = 1000");
        const row = db.prepare(SESSION_CWD_SQL).get(sessionId);
        return typeof row?.cwd === "string" ? row.cwd.trim() : null;
      } finally {
        db.close();
      }
    },
    catch: (cause) => new HermesStateReadError({ stateDb, cause }),
  });
});
