-- People who may sign in with Google. An admin manages every shop.
CREATE TABLE admins (
  email TEXT PRIMARY KEY
);
CREATE TABLE sessions (
  -- SHA-256 of the cookie, so that a copy of this table cannot be used to sign in.
  token_hash TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
