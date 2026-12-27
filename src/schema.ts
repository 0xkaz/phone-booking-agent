/** Applied in order, once each. Append only: shops already hold data. */
const MIGRATIONS = [
  `
  CREATE TABLE config (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    json TEXT NOT NULL
  );
  CREATE TABLE bookings (
    id TEXT PRIMARY KEY,
    status TEXT NOT NULL CHECK (status IN ('held', 'confirmed', 'cancelled')),
    call_id TEXT NOT NULL,
    menu_id TEXT NOT NULL,
    menu_name TEXT NOT NULL,
    phases TEXT NOT NULL,
    staff_id TEXT NOT NULL,
    staff_name TEXT NOT NULL,
    staff_requested INTEGER NOT NULL,
    starts_at INTEGER NOT NULL,
    ends_at INTEGER NOT NULL,
    expires_at INTEGER,
    name TEXT,
    phone TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX bookings_by_start ON bookings (starts_at);
  CREATE INDEX bookings_held ON bookings (expires_at) WHERE status = 'held';
  CREATE TABLE claims (
    booking_id TEXT NOT NULL,
    staff_id TEXT NOT NULL,
    slot_at INTEGER NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('active', 'wait')),
    PRIMARY KEY (booking_id, slot_at)
  );
  CREATE INDEX claims_by_slot ON claims (slot_at);
  -- Last line of defence: nobody can serve two customers in the same slot.
  CREATE UNIQUE INDEX one_active_claim ON claims (staff_id, slot_at) WHERE kind = 'active';
  CREATE TABLE blocks (
    id TEXT PRIMARY KEY,
    staff_id TEXT,
    starts_at INTEGER NOT NULL,
    ends_at INTEGER NOT NULL
  );
  CREATE INDEX blocks_by_end ON blocks (ends_at);
  CREATE TABLE lookup_failures (
    call_id TEXT PRIMARY KEY,
    count INTEGER NOT NULL
  );
  `,
  `
  CREATE TABLE calls (
    id TEXT PRIMARY KEY,
    line TEXT NOT NULL,
    caller_number TEXT,
    started_at INTEGER NOT NULL,
    ended_at INTEGER,
    end_reason TEXT,
    interaction_id TEXT
  );
  CREATE INDEX calls_by_start ON calls (started_at);
  CREATE TABLE call_entries (
    call_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    at INTEGER NOT NULL,
    speaker TEXT NOT NULL CHECK (speaker IN ('caller', 'agent', 'tool')),
    text TEXT NOT NULL,
    PRIMARY KEY (call_id, seq)
  );
  `,
  `
  CREATE TABLE messages (
    id TEXT PRIMARY KEY,
    call_id TEXT NOT NULL,
    name TEXT,
    phone TEXT NOT NULL,
    summary TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    done_at INTEGER
  );
  CREATE INDEX messages_by_time ON messages (created_at);
  CREATE INDEX bookings_by_call ON bookings (call_id);
  `,
  `
  -- The Google account a browser call was placed with.
  ALTER TABLE calls ADD COLUMN account TEXT;
  CREATE INDEX calls_by_account ON calls (account, started_at);
  `,
  `
  CREATE TABLE calendar_connection (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    email TEXT NOT NULL,
    refresh_token TEXT NOT NULL,
    synced_at INTEGER,
    problem TEXT
  );
  CREATE TABLE calendar_links (
    staff_id TEXT PRIMARY KEY,
    calendar_id TEXT NOT NULL
  );
  -- The calendar a booking was written to, and its updated_at at that time.
  ALTER TABLE bookings ADD COLUMN calendar_id TEXT;
  ALTER TABLE bookings ADD COLUMN synced_version INTEGER;
  -- Blocks read from a calendar are replaced as a whole; the others belong to the shop.
  ALTER TABLE blocks ADD COLUMN from_calendar INTEGER NOT NULL DEFAULT 0;
  `,
];

export function migrate(storage: DurableObjectStorage): void {
  storage.transactionSync(() => {
    const { sql } = storage;
    sql.exec("CREATE TABLE IF NOT EXISTS migrations (version INTEGER PRIMARY KEY)");
    const { done } = sql
      .exec<{ done: number }>("SELECT COALESCE(MAX(version), 0) AS done FROM migrations")
      .one();
    for (let version = done + 1; version <= MIGRATIONS.length; version++) {
      sql.exec(MIGRATIONS[version - 1]!);
      sql.exec("INSERT INTO migrations (version) VALUES (?)", version);
    }
  });
}
