import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE IF NOT EXISTS bot_hermes_sync_marks (
      thread_id TEXT PRIMARY KEY,
      last_message_id INTEGER NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;
});
