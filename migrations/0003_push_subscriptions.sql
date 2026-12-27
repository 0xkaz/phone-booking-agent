-- Browsers that admins asked to be notified on.
CREATE TABLE push_subscriptions (
  endpoint TEXT PRIMARY KEY,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  email TEXT NOT NULL
);
