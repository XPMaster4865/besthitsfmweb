-- BestHitsFM database (Cloudflare D1). Already applied to besthitsfm-db.
CREATE TABLE IF NOT EXISTS live (k TEXT PRIMARY KEY, v TEXT NOT NULL DEFAULT '');
CREATE TABLE IF NOT EXISTS slots (day INTEGER NOT NULL, hour INTEGER NOT NULL, date TEXT NOT NULL DEFAULT '', show TEXT NOT NULL, host TEXT NOT NULL DEFAULT '', booked_at INTEGER NOT NULL, host_id TEXT NOT NULL DEFAULT '', booked_by_id TEXT NOT NULL DEFAULT '', booked_by TEXT NOT NULL DEFAULT '', PRIMARY KEY (day, hour, date));
-- date is '' for a weekly show, or YYYY-MM-DD for a one-off (removed once the date has passed)
-- host_id is the presenter's Discord user id; booked_by_id / booked_by are the Discord id and @username of whoever made the booking ('staff key' if the backup key was used)
CREATE TABLE IF NOT EXISTS presenters (user_id TEXT PRIMARY KEY, username TEXT NOT NULL DEFAULT '', display_name TEXT NOT NULL DEFAULT '', presenter_name TEXT NOT NULL DEFAULT '', updated_at INTEGER NOT NULL DEFAULT 0);
-- presenters: Discord username and display name from their last sign-in; presenter_name is what the schedule shows
CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, name TEXT NOT NULL, avatar TEXT NOT NULL DEFAULT '', role TEXT NOT NULL, expires_at INTEGER NOT NULL);
-- sessions.id is the SHA-256 of the sign-in cookie, so a database leak can't be used to sign in
CREATE TABLE IF NOT EXISTS requests (id INTEGER PRIMARY KEY AUTOINCREMENT, song TEXT NOT NULL, artist TEXT NOT NULL, name TEXT NOT NULL DEFAULT '', msg TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'new', created_at INTEGER NOT NULL, ip TEXT NOT NULL DEFAULT '', type TEXT NOT NULL DEFAULT 'song', track_id TEXT NOT NULL DEFAULT '');
-- type is 'song' (a song request) or 'shoutout' (a message read out on air)
-- track_id is the AzuraCast song id when the listener picked it from the library; status 'queued' means it went into the AzuraCast queue
CREATE INDEX IF NOT EXISTS requests_created ON requests (created_at DESC);
CREATE TABLE IF NOT EXISTS logs (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, action TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '', ip TEXT NOT NULL DEFAULT '', user_id TEXT NOT NULL DEFAULT '', username TEXT NOT NULL DEFAULT '', display_name TEXT NOT NULL DEFAULT '', role TEXT NOT NULL DEFAULT '');
CREATE INDEX IF NOT EXISTS logs_at ON logs (at DESC);
-- logs: the activity log (Ownership and Tech Support only); entries older than 30 days are deleted automatically
