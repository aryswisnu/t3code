import * as DateTime from "effect/DateTime";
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
  /** The bot's main chat: the session titled exactly "Bot Chat", listed though Hermes hides it. */
  readonly isMain: boolean;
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

// Hermes Bot Mode's canonical chat: UNIQUE(title) makes (profile, "Bot Chat") the bot's one
// main chat (persistence/sqlite/conversation/_store/titles.py `get_session_by_title`).
const BOT_CHAT_TITLE = "Bot Chat";

// persistence/_state/common.py: an archived Bot Chat whose tip ended this way is still resumable.
const RECOVERABLE_END_REASONS = [
  "agent_close",
  "ws_orphan_reap",
  "superseded_by_resume",
  "startup_orphan_reap",
];

// persistence/sqlite/conversation: roots and branch/reset children are listed; a compression
// continuation is folded into its root's lineage, whose tip the row shows. The Bot Chat is stored
// hidden, so it is a head of its own.
const LINEAGES_SQL = `
  WITH RECURSIVE
  main AS (SELECT id FROM sessions WHERE title = ? ORDER BY rowid LIMIT 1),
  heads AS (
    SELECT s.id FROM sessions s
    WHERE s.source NOT IN (${HIDDEN_SOURCES.map(() => "?").join(", ")})
      AND COALESCE(s.created_source, '') <> 'subagent'
      AND s.archived = 0 AND s.hidden = 0
      AND (s.parent_session_id IS NULL
        OR ${jsonField("s.model_config", "_branched_from")} IS NOT NULL
        OR ${jsonField("s.model_config", "_reset_from")} IS NOT NULL)
      AND ${jsonField("s.model_config", "_delegate_from")} IS NULL
    UNION
    SELECT id FROM main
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
    (chain.root_id IN (SELECT id FROM main)) AS is_main, s.archived, s.auto_archived, s.end_reason,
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
  readonly is_main: number;
  readonly archived: number;
  readonly auto_archived: number;
  readonly end_reason: string | null;
  readonly last_active: number;
}

// Each listed segment's first non-blank user message, the title of a lineage that has none. Its
// head is enough for the preview and keeps a remote read small.
const FIRST_USER_MESSAGES_SQL = `
  SELECT m.session_id, SUBSTR(m.content, 1, 1000) AS content, m.timestamp, m.id
  FROM json_each(?) ids
  JOIN messages m ON m.id = (
    SELECT first.id FROM messages first
    WHERE first.session_id = ids.value
      AND first.role = 'user' AND TRIM(COALESCE(first.content, '')) <> ''
    ORDER BY first.timestamp, first.id LIMIT 1
  )
`;

interface FirstUserMessageRow {
  readonly session_id: string;
  readonly content: string;
  readonly timestamp: number;
  readonly id: number;
}

/** The rows a profile's sessions fold from, read the same way from a local or a remote state.db. */
export interface HermesStateRows {
  readonly segments: ReadonlyArray<SegmentRow>;
  readonly firstUserMessages: ReadonlyArray<FirstUserMessageRow>;
}

/**
 * The queries behind {@link HermesStateRows}: the lineage segments, then the first user
 * messages of the segment ids it returned, passed as one JSON array.
 */
export const HERMES_STATE_QUERIES = {
  segments: { sql: LINEAGES_SQL, params: [BOT_CHAT_TITLE, ...HIDDEN_SOURCES] },
  firstUserMessages: { sql: FIRST_USER_MESSAGES_SQL },
} as const;

const readStateRows = (db: NodeSqlite.DatabaseSync): HermesStateRows => {
  const segments = db
    .prepare(HERMES_STATE_QUERIES.segments.sql)
    .all(...HERMES_STATE_QUERIES.segments.params) as unknown as Array<SegmentRow>;
  const firstUserMessages = db
    .prepare(HERMES_STATE_QUERIES.firstUserMessages.sql)
    .all(
      JSON.stringify(segments.map((segment) => segment.id)),
    ) as unknown as Array<FirstUserMessageRow>;
  return { segments, firstUserMessages };
};

/** The sessions `hermes sessions list` shows, newest first, folded from a state.db's rows. */
export const foldHermesSessions = (
  rows: HermesStateRows,
  options: { readonly limit?: number; readonly id?: string } = {},
): ReadonlyArray<HermesSession> => {
  const lineages = new Map<string, Array<SegmentRow>>();
  for (const row of rows.segments) {
    const segments = lineages.get(row.root_id);
    if (segments === undefined) lineages.set(row.root_id, [row]);
    else segments.push(row);
  }
  const firstUserMessages = new Map(rows.firstUserMessages.map((row) => [row.session_id, row]));
  const firstUserMessage = (ids: ReadonlyArray<string>) => {
    const first = ids
      .flatMap((id) => firstUserMessages.get(id) ?? [])
      .reduce<FirstUserMessageRow | undefined>(
        (earliest, row) =>
          earliest === undefined ||
          row.timestamp < earliest.timestamp ||
          (row.timestamp === earliest.timestamp && row.id < earliest.id)
            ? row
            : earliest,
        undefined,
      );
    return first === undefined
      ? null
      : first.content.replace(/\s+/g, " ").trim().slice(0, TITLE_PREVIEW_LENGTH);
  };
  // titles.py `bot_chat_title_released`: deliberately archived, it no longer holds the name.
  const released = (segments: ReadonlyArray<SegmentRow>) =>
    segments[0]!.archived === 1 &&
    segments[0]!.auto_archived !== 1 &&
    !RECOVERABLE_END_REASONS.includes(segments.at(-1)!.end_reason ?? "");
  const sessions = [...lineages.values()]
    .filter(
      (segments) =>
        segments.some((segment) => (segment.message_count ?? 0) > 0) &&
        !(segments[0]!.is_main === 1 && released(segments)) &&
        (options.id === undefined || segments.some((segment) => segment.id === options.id)),
    )
    .map((segments): HermesSession => {
      const root = segments[0]!;
      const tip = segments.at(-1)!;
      return {
        id: tip.id,
        lineageIds: segments.map((segment) => segment.id),
        title: segments.findLast((segment) => segment.title?.trim())?.title?.trim() ?? null,
        // Gateway rows store `local` and keep the surface that made them.
        source: root.source === "local" ? (root.created_source ?? root.source) : root.source,
        lastActiveAt: tip.last_active,
        messageCount: tip.message_count ?? 0,
        isMain: root.is_main === 1,
      };
    })
    .toSorted((a, b) => Number(b.isMain) - Number(a.isMain) || b.lastActiveAt - a.lastActiveAt)
    .slice(0, options.limit);
  return sessions.map((session) =>
    session.title === null ? { ...session, title: firstUserMessage(session.lineageIds) } : session,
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
        return foldHermesSessions(readStateRows(db), options);
      } finally {
        db.close();
      }
    },
    catch: (cause) => new HermesStateReadError({ stateDb, cause }),
  });
});

/** The cwd of the bound id or a compression continuation Hermes rotated to after it, latest first. */
export const HERMES_SESSION_CWD_SQL = `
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
        const row = db.prepare(HERMES_SESSION_CWD_SQL).get(sessionId);
        return typeof row?.cwd === "string" ? row.cwd.trim() : null;
      } finally {
        db.close();
      }
    },
    catch: (cause) => new HermesStateReadError({ stateDb, cause }),
  });
});

const LINEAGE_CHAIN_SQL = `
  chain(id, depth) AS (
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
`;

/** Where a THOR chat's copy of a Hermes session ends: rows after `afterId`, or after `afterTimestamp` with none. */
export interface HermesMessagesCursor {
  readonly afterId: number | null;
  readonly afterTimestamp: number;
}

// Compaction re-inserts kept messages under new ids: in place with the same display identity or
// uid, or into a compression continuation as a plain copy. Hermes' display read shows them once.
const MESSAGES_SINCE_SQL = `
  WITH RECURSIVE ${LINEAGE_CHAIN_SQL},
  lineage AS (SELECT m.* FROM chain JOIN messages m ON m.session_id = chain.id)
  SELECT m.id, m.role, m.content, m.reasoning_content, m.reasoning, m.timestamp
  FROM lineage m
  WHERE m.id > ? AND m.id <= ? AND m.timestamp > ?
    -- /retry, /undo and /compress can rewrite the whole transcript under new ids: nothing new.
    AND (? = 0 OR EXISTS (SELECT 1 FROM lineage kept WHERE kept.id <= ?))
    AND m.role IN ('user', 'assistant')
    AND (m.active = 1 OR m.compacted = 1)
    AND COALESCE(m._compressed_summary, 0) = 0
    AND COALESCE(m.content, '') NOT LIKE '[CONTEXT COMPACTION%'
    AND NOT EXISTS (
      SELECT 1 FROM lineage earlier
      WHERE earlier.id < m.id AND (
        (m.display_identity IS NOT NULL AND earlier.session_id = m.session_id
          AND earlier.display_identity = m.display_identity)
        OR (m.message_uid IS NOT NULL AND earlier.message_uid = m.message_uid)
        OR (earlier.session_id <> m.session_id AND earlier.role = m.role
          AND earlier.content = m.content)
      )
    )
  ORDER BY m.id
`;

const MAX_MESSAGE_ID_SQL = `
  WITH RECURSIVE ${LINEAGE_CHAIN_SQL}
  SELECT MAX(m.id) AS max_id FROM chain JOIN messages m ON m.session_id = chain.id
`;

/** The queries behind {@link HermesMessageRows}: the lineage's highest id, then its rows up to it. */
export const HERMES_MESSAGES_QUERIES = {
  maxId: MAX_MESSAGE_ID_SQL,
  messages: MESSAGES_SINCE_SQL,
} as const;

/** The parameters of {@link HERMES_MESSAGES_QUERIES}' message query; the remote helper fills in `$maxId`. */
export const hermesMessagesParams = (
  sessionId: string,
  cursor: HermesMessagesCursor,
  maxId: number | "$maxId",
) => {
  const afterId = cursor.afterId ?? 0;
  return [
    sessionId,
    afterId,
    maxId,
    cursor.afterId === null ? cursor.afterTimestamp : 0,
    afterId,
    afterId,
  ];
};

interface MessageRow {
  readonly id: number;
  readonly role: string;
  readonly content: string | null;
  readonly reasoning_content: string | null;
  readonly reasoning: string | null;
  readonly timestamp: number;
}

export interface HermesMessageRows {
  readonly maxId: number | null;
  readonly rows: ReadonlyArray<MessageRow>;
}

/** One message Hermes stored, as a chat shows it. */
export interface HermesMessage {
  /** Unique within the session lineage. */
  readonly key: string;
  readonly role: "user" | "assistant" | "reasoning";
  readonly text: string;
  /** ISO time. */
  readonly createdAt: string;
}

export interface HermesMessagesSince {
  /** The lineage's highest message id, read before its rows; null when it has none. */
  readonly maxId: number | null;
  readonly messages: ReadonlyArray<HermesMessage>;
}

// acp_adapter/server.py `_flatten_history_text`: a string, or a JSON list of text parts.
const flattenText = (value: string | null): string => {
  if (value === null) return "";
  const trimmed = value.trim();
  if (!trimmed.startsWith("[")) return trimmed;
  let parts: unknown;
  try {
    parts = JSON.parse(trimmed);
  } catch {
    return trimmed;
  }
  if (!Array.isArray(parts)) return trimmed;
  return parts
    .flatMap((part): Array<string> => {
      if (typeof part === "string") return [part];
      if (typeof part !== "object" || part === null) return [];
      const { text, type, content } = part as Record<string, unknown>;
      if (typeof text === "string") return [text];
      return type === "text" && typeof content === "string" ? [content] : [];
    })
    .map((part) => part.trim())
    .filter((part) => part !== "")
    .join("\n")
    .trim();
};

/** The rows as `session/load` replays them: user text, else assistant reasoning then text. */
export const foldHermesMessages = (rows: HermesMessageRows): HermesMessagesSince => ({
  maxId: rows.maxId,
  messages: rows.rows.flatMap((row): Array<HermesMessage> => {
    const createdAt = DateTime.formatIso(DateTime.makeUnsafe(row.timestamp * 1000));
    const text = flattenText(row.content);
    const message = (role: HermesMessage["role"], value: string, key: string) =>
      value === "" ? [] : [{ key, role, text: value, createdAt }];
    if (row.role === "user") return message("user", text, String(row.id));
    const reasoning = flattenText(row.reasoning_content) || flattenText(row.reasoning);
    return [
      ...message("reasoning", reasoning, `${row.id}-reasoning`),
      ...message("assistant", text, String(row.id)),
    ];
  }),
});

/**
 * The messages of a session's lineage after the cursor, and its highest message id. The
 * database is opened read-only.
 */
export const readHermesMessagesSince = Effect.fn("readHermesMessagesSince")(function* (
  stateDb: string,
  sessionId: string,
  cursor: HermesMessagesCursor,
) {
  const fs = yield* FileSystem.FileSystem;
  if (!(yield* fs.exists(stateDb).pipe(Effect.orElseSucceed(() => false)))) {
    return { maxId: null, messages: [] } satisfies HermesMessagesSince;
  }
  return yield* Effect.try({
    try: () => {
      const db = new NodeSqlite.DatabaseSync(stateDb, { readOnly: true });
      try {
        db.exec("PRAGMA busy_timeout = 1000");
        const maxId = db.prepare(HERMES_MESSAGES_QUERIES.maxId).get(sessionId)?.max_id;
        if (typeof maxId !== "number") return { maxId: null, messages: [] };
        const rows = db
          .prepare(HERMES_MESSAGES_QUERIES.messages)
          .all(...hermesMessagesParams(sessionId, cursor, maxId)) as unknown as Array<MessageRow>;
        return foldHermesMessages({ maxId, rows });
      } finally {
        db.close();
      }
    },
    catch: (cause) => new HermesStateReadError({ stateDb, cause }),
  });
});
