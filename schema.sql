-- BestHitsFM database (Cloudflare D1). Already applied to besthitsfm-db.
CREATE TABLE IF NOT EXISTS live (k TEXT PRIMARY KEY, v TEXT NOT NULL DEFAULT '');
CREATE TABLE IF NOT EXISTS slots (day INTEGER NOT NULL, hour INTEGER NOT NULL, show TEXT NOT NULL, host TEXT NOT NULL DEFAULT '', booked_at INTEGER NOT NULL, PRIMARY KEY (day, hour));
CREATE TABLE IF NOT EXISTS requests (id INTEGER PRIMARY KEY AUTOINCREMENT, song TEXT NOT NULL, artist TEXT NOT NULL, name TEXT NOT NULL DEFAULT '', msg TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'new', created_at INTEGER NOT NULL, ip TEXT NOT NULL DEFAULT '', type TEXT NOT NULL DEFAULT 'song', track_id TEXT NOT NULL DEFAULT '');
-- type is 'song' (a song request) or 'shoutout' (a message read out on air)
-- track_id is the AzuraCast song id when the listener picked it from the library; status 'queued' means it went into the AzuraCast queue
CREATE INDEX IF NOT EXISTS requests_created ON requests (created_at DESC);
