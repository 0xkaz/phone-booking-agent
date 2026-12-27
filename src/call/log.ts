import { migrate } from "../schema";
import { REFUSALS, type CallEntry, type CallRecord, type Message, type Refusal } from "./records";

const CALL_COLUMNS = `id AS callId, line, caller_number AS callerNumber, account, started_at AS startedAt,
  ended_at AS endedAt, end_reason AS endReason, interaction_id AS interactionId`;
const MESSAGE_COLUMNS =
  "id AS messageId, call_id AS callId, name, phone, summary, created_at AS createdAt, done_at AS doneAt";

/** Written record of every call: when, how it ended, what was said and what is left to do. */
export class CallLog {
  private readonly sql: SqlStorage;

  constructor(
    storage: DurableObjectStorage,
    private readonly now: () => number = Date.now,
  ) {
    this.sql = storage.sql;
    migrate(storage);
  }

  start(callId: string, line: string, callerNumber: string | null, account: string | null = null): void {
    this.sql.exec(
      "INSERT INTO calls (id, line, caller_number, account, started_at) VALUES (?, ?, ?, ?, ?)",
      callId,
      line,
      callerNumber,
      account,
      this.now(),
    );
  }

  connected(callId: string, interactionId: string): void {
    this.sql.exec("UPDATE calls SET interaction_id = ? WHERE id = ?", interactionId, callId);
  }

  end(callId: string, reason: string): void {
    this.sql.exec("UPDATE calls SET ended_at = ?, end_reason = ? WHERE id = ?", this.now(), reason, callId);
  }

  /** A call that was turned away at a limit, for the usage log. */
  refuse(line: string, account: string | null, reason: Refusal): void {
    const callId = crypto.randomUUID();
    this.start(callId, line, null, account);
    this.end(callId, reason);
  }

  /** Returns the entry's number, for `correct`. */
  add(callId: string, speaker: CallEntry["speaker"], text: string): number {
    const { seq } = this.sql
      .exec<{ seq: number }>("SELECT COALESCE(MAX(seq), 0) + 1 AS seq FROM call_entries WHERE call_id = ?", callId)
      .one();
    this.sql.exec(
      "INSERT INTO call_entries (call_id, seq, at, speaker, text) VALUES (?, ?, ?, ?, ?)",
      callId,
      seq,
      this.now(),
      speaker,
      text,
    );
    return seq;
  }

  /** Speech that was cut off is kept only as far as it was heard. */
  correct(callId: string, seq: number, text: string): void {
    if (text) this.sql.exec("UPDATE call_entries SET text = ? WHERE call_id = ? AND seq = ?", text, callId, seq);
    else this.sql.exec("DELETE FROM call_entries WHERE call_id = ? AND seq = ?", callId, seq);
  }

  /** Leaves out refused calls, which cost nothing. */
  countSince(from: number): number {
    return this.sql
      .exec<{ n: number }>(
        `SELECT COUNT(*) AS n FROM calls
         WHERE started_at >= ? AND (end_reason IS NULL OR end_reason NOT IN (${REFUSALS.map(() => "?").join()}))`,
        from,
        ...REFUSALS,
      )
      .one().n;
  }

  /** Leaves out calls that never reached Omnio, because those were not served. */
  countOfAccountSince(account: string, from: number): number {
    return this.sql
      .exec<{ n: number }>(
        `SELECT COUNT(*) AS n FROM calls
         WHERE account = ? AND started_at >= ? AND (interaction_id IS NOT NULL OR ended_at IS NULL)`,
        account,
        from,
      )
      .one().n;
  }

  list(limit: number): CallRecord[] {
    return this.sql
      .exec<{ [K in keyof CallRecord]: CallRecord[K] }>(
        `SELECT ${CALL_COLUMNS} FROM calls ORDER BY started_at DESC LIMIT ?`,
        limit,
      )
      .toArray();
  }

  get(callId: string): CallRecord | undefined {
    return this.sql
      .exec<{ [K in keyof CallRecord]: CallRecord[K] }>(`SELECT ${CALL_COLUMNS} FROM calls WHERE id = ?`, callId)
      .toArray()[0];
  }

  leaveMessage(callId: string, name: string | null, phone: string, summary: string): void {
    this.sql.exec(
      "INSERT INTO messages (id, call_id, name, phone, summary, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      crypto.randomUUID(),
      callId,
      name,
      phone,
      summary,
      this.now(),
    );
  }

  /** Open messages first, then the most recent ones. */
  messages(limit: number): Message[] {
    return this.sql
      .exec<{ [K in keyof Message]: Message[K] }>(
        `SELECT ${MESSAGE_COLUMNS} FROM messages ORDER BY done_at IS NOT NULL, created_at DESC LIMIT ?`,
        limit,
      )
      .toArray();
  }

  messagesOfCall(callId: string): Message[] {
    return this.sql
      .exec<{ [K in keyof Message]: Message[K] }>(
        `SELECT ${MESSAGE_COLUMNS} FROM messages WHERE call_id = ? ORDER BY created_at`,
        callId,
      )
      .toArray();
  }

  setMessageDone(messageId: string, done: boolean): void {
    this.sql.exec("UPDATE messages SET done_at = ? WHERE id = ?", done ? this.now() : null, messageId);
  }

  entries(callId: string): CallEntry[] {
    return this.sql
      .exec<{ [K in keyof CallEntry]: CallEntry[K] }>(
        "SELECT at, speaker, text FROM call_entries WHERE call_id = ? ORDER BY seq",
        callId,
      )
      .toArray();
  }
}
