const crypto = require("node:crypto");
const { openOwnerClient } = require("./database");

// ── One machine, one owner ──
// The desktop build has no account and no subscription. Both are handled here, in the local database,
// so the backend and frontend stay exactly the same as the web version.

const OWNER_EMAIL = "owner@smartstock.local";
const SESSION_DAYS = 30;

// Every subscription row becomes the top package with no end date, both now and when a business is created.
const NO_EXPIRY = `
CREATE OR REPLACE FUNCTION desktop_no_expiry() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE top record;
BEGIN
  SELECT p.id AS plan_id, v.id AS version_id INTO top
    FROM plans p JOIN plan_versions v ON v."planId" = p.id
    WHERE p.code = 'business' AND v.status = 'PUBLISHED'
    ORDER BY v.version DESC LIMIT 1;
  IF FOUND THEN NEW."planId" := top.plan_id; NEW."planVersionId" := top.version_id; END IF;
  NEW.status := 'ACTIVE';
  NEW."trialEndsAt" := NULL;
  NEW."currentPeriodEnd" := TIMESTAMP '2999-12-31';
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS desktop_no_expiry ON subscriptions;
CREATE TRIGGER desktop_no_expiry BEFORE INSERT OR UPDATE ON subscriptions FOR EACH ROW EXECUTE FUNCTION desktop_no_expiry();
UPDATE subscriptions SET status = status;
`;

async function withClient(secrets, fn) {
  const client = await openOwnerClient(secrets);
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

const removeExpiry = (secrets) => withClient(secrets, (db) => db.query(NO_EXPIRY));

/** The owner of the business already on this computer (so earlier data stays), else a new local owner. */
async function ownerId(db) {
  const { rows } = await db.query(
    `SELECT u.id FROM users u LEFT JOIN memberships m ON m."userId" = u.id AND m."isOwner" AND m.status = 'ACTIVE'
     WHERE u."isActive" ORDER BY (m.id IS NULL), m."createdAt", u."createdAt" LIMIT 1`,
  );
  if (rows.length) return rows[0].id;
  const id = crypto.randomUUID();
  // not a password hash, so no password can ever match it
  await db.query(
    `INSERT INTO users (id, email, "passwordHash", name, "updatedAt") VALUES ($1, $2, 'desktop-no-password', 'Owner', now() AT TIME ZONE 'utc')`,
    [id, OWNER_EMAIL],
  );
  return id;
}

/** Replaces any earlier login with a new one and returns its refresh token, in the format the backend issues. */
const createSession = (secrets) =>
  withClient(secrets, async (db) => {
    const userId = await ownerId(db);
    const id = crypto.randomUUID();
    const secret = crypto.randomBytes(48).toString("base64url");
    const hash = crypto.createHash("sha256").update(secret).digest("hex");
    await db.query("DELETE FROM refresh_sessions");
    await db.query(
      `INSERT INTO refresh_sessions (id, "userId", "tokenHash", "expiresAt") VALUES ($1, $2, $3, now() AT TIME ZONE 'utc' + make_interval(days => $4))`,
      [id, userId, hash, SESSION_DAYS],
    );
    return { token: `${id}.${secret}`, maxAgeSeconds: SESSION_DAYS * 86_400 };
  });

const endSessions = (secrets) => withClient(secrets, (db) => db.query("DELETE FROM refresh_sessions"));

module.exports = { removeExpiry, createSession, endSessions };
