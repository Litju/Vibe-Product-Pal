-- Better Auth account uniqueness and @better-auth/passkey storage.
-- The migration runner applies this file before the authenticated web app serves traffic.

CREATE UNIQUE INDEX IF NOT EXISTS account_provider_account_unique
  ON account ("providerId", "accountId");

CREATE TABLE IF NOT EXISTS passkey (
  id text PRIMARY KEY,
  name text,
  "publicKey" text NOT NULL,
  "userId" text NOT NULL REFERENCES "user" (id) ON DELETE CASCADE,
  "credentialID" text NOT NULL,
  counter integer NOT NULL,
  "deviceType" text NOT NULL,
  "backedUp" boolean NOT NULL,
  transports text,
  "createdAt" timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  aaguid text
);

CREATE INDEX IF NOT EXISTS passkey_userId_idx ON passkey ("userId");
CREATE UNIQUE INDEX IF NOT EXISTS passkey_credentialID_unique ON passkey ("credentialID");
