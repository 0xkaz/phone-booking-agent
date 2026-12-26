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
