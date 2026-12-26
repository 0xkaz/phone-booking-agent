import { migrate } from "../schema";

export interface CallRecord {
  callId: string;
  line: string;
  callerNumber: string | null;
  startedAt: number;
  endedAt: number | null;
  endReason: string | null;
  interactionId: string | null;
}

export interface CallEntry {
  at: number;
  speaker: "caller" | "agent" | "tool";
  text: string;
}

/** Written record of every call: when, how it ended, and what was said. */
export class CallLog {
  private readonly sql: SqlStorage;

  constructor(
    storage: DurableObjectStorage,
    private readonly now: () => number = Date.now,
  ) {
    this.sql = storage.sql;
    migrate(storage);
  }

  start(callId: string, line: string, callerNumber: string | null): void {
    this.sql.exec(
      "INSERT INTO calls (id, line, caller_number, started_at) VALUES (?, ?, ?, ?)",
      callId,
      line,
      callerNumber,
      this.now(),
    );
  }

  connected(callId: string, interactionId: string): void {
    this.sql.exec("UPDATE calls SET interaction_id = ? WHERE id = ?", interactionId, callId);
  }

  end(callId: string, reason: string): void {
    this.sql.exec("UPDATE calls SET ended_at = ?, end_reason = ? WHERE id = ?", this.now(), reason, callId);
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

  countSince(from: number): number {
    return this.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM calls WHERE started_at >= ?", from).one().n;
  }

  list(limit: number): CallRecord[] {
    return this.sql
      .exec<{ [K in keyof CallRecord]: CallRecord[K] }>(
        `SELECT id AS callId, line, caller_number AS callerNumber, started_at AS startedAt, ended_at AS endedAt,
           end_reason AS endReason, interaction_id AS interactionId
         FROM calls ORDER BY started_at DESC LIMIT ?`,
        limit,
      )
      .toArray();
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
