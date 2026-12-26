-- What spans shops. Bookings and calls live in each shop's Durable Object.
CREATE TABLE shops (
  id TEXT PRIMARY KEY,
  -- The unguessable part of the shop's call page link.
  call_token TEXT NOT NULL UNIQUE,
  -- ShopConfig as JSON, applied once when the shop is first opened.
  initial_config TEXT NOT NULL
);
