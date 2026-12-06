// BestHitsFM API — Cloudflare Pages Function backed by D1 (binding: DB).
// Staff routes need the header X-Staff-Key to match the STAFF_KEY secret.

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });

const LIVE_KEYS = ['songTitle', 'songArtist', 'songAt', 'sotwTitle', 'sotwArtist', 'sotwNote'];
const clean = (v, max) => String(v ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max);

async function sha256(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function isStaff(request, env) {
  const key = request.headers.get('x-staff-key') || '';
  if (!env.STAFF_KEY || !key) return false;
  const [a, b] = await Promise.all([sha256(key), sha256(env.STAFF_KEY)]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// ---------- the studio (AzuraCast) ----------
// Song requests picked from the library are queued straight into AzuraCast.
// Needs the AZURACAST_KEY secret in Cloudflare; without it requests still reach the staff desk.
const AZ_URL = (env) => (env.AZURACAST_URL || 'https://84-8-147-242.sslip.io').replace(/\/$/, '');
const AZ_STATION = (env) => env.AZURACAST_STATION || 'besthitsfm';

async function azLibrary(env) {
  // AzuraCast's public list of requestable songs; cached at the edge for a minute
  const r = await fetch(`${AZ_URL(env)}/api/station/${AZ_STATION(env)}/requests`, { cf: { cacheTtl: 60, cacheEverything: true } });
  if (!r.ok) throw new Error('library ' + r.status);
  return (await r.json()).map((x) => ({ id: x.request_id, title: x.song.title || x.song.text, artist: x.song.artist || '' }));
}

async function azQueue(env, trackId) {
  const h = { 'x-api-key': env.AZURACAST_KEY, 'content-type': 'application/json', accept: 'application/json' };
  const st = AZ_STATION(env);
  const files = await fetch(`${AZ_URL(env)}/api/station/${st}/files`, { headers: h });
  if (!files.ok) throw new Error('files ' + files.status);
  const f = (await files.json()).find((x) => x.unique_id === trackId);
  if (!f) return null;
  const q = await fetch(`${AZ_URL(env)}/api/station/${st}/files/batch`, {
    method: 'PUT', headers: h, body: JSON.stringify({ do: 'queue', currentDirectory: '', files: [f.path], dirs: [] }),
  });
  if (!q.ok) throw new Error('queue ' + q.status);
  const res = await q.json().catch(() => ({}));
  if (res && res.success === false) throw new Error('queue refused');
  return { title: f.title || f.text, artist: f.artist || '' };
}

async function readBody(request) {
  try { return await request.json(); } catch { return {}; }
}

async function getState(env) {
  const [live, slots, reqs] = await env.DB.batch([
    env.DB.prepare('SELECT k, v FROM live'),
    env.DB.prepare('SELECT day, hour, show, host FROM slots ORDER BY day, hour'),
    env.DB.prepare('SELECT id, type, song, artist, name, msg, status, created_at FROM requests ORDER BY created_at DESC LIMIT 50'),
  ]);
  const l = {};
  for (const r of live.results) l[r.k] = r.v;
  return { live: l, slots: slots.results, requests: reqs.results };
}

export async function onRequest({ request, env, params }) {
  if (!env.DB) return json({ error: 'Database is not connected. Check the D1 binding named DB.' }, 503);
  const path = (params.path || []).join('/');
  const method = request.method;

  try {
    // ---------- public ----------
    if (path === 'state' && method === 'GET') return json(await getState(env));

    if (path === 'library' && method === 'GET') {
      const words = clean(new URL(request.url).searchParams.get('q'), 80).toLowerCase().split(/\s+/).filter(Boolean);
      if (!words.length) return json({ tracks: [] });
      let lib;
      try { lib = await azLibrary(env); } catch { return json({ tracks: [], offline: true }); }
      const tracks = lib.filter((t) => { const s = (t.title + ' ' + t.artist).toLowerCase(); return words.every((w) => s.includes(w)); }).slice(0, 8);
      return json({ tracks });
    }

    if (path === 'requests' && method === 'POST') {
      const b = await readBody(request);
      const type = b.type === 'shoutout' ? 'shoutout' : 'song';
      const name = clean(b.name, 40), msg = clean(b.msg, 240);
      let song = type === 'song' ? clean(b.song, 100) : '';
      let artist = type === 'song' ? clean(b.artist, 100) : '';
      const trackId = type === 'song' ? clean(b.trackId, 40).replace(/[^a-zA-Z0-9]/g, '') : '';
      if (!name) return json({ error: 'Add your name.' }, 400);
      if (type === 'song' && (!song || !artist)) return json({ error: 'Add the song and the artist.' }, 400);
      if (type === 'shoutout' && !msg) return json({ error: 'Write your shout-out.' }, 400);
      const ip = await sha256((request.headers.get('cf-connecting-ip') || 'unknown') + ':bhfm');
      const recent = await env.DB.prepare('SELECT COUNT(*) AS n FROM requests WHERE ip = ? AND created_at > ?')
        .bind(ip, Date.now() - 60_000).first();
      if (recent && recent.n > 0) return json({ error: 'Thanks! Please wait a minute before sending another.' }, 429);

      // A song picked from our library goes straight into the studio queue.
      let status = 'new', queued = false, already = false;
      if (trackId && b.queued === true) {
        // the listener's browser already sent it to AzuraCast's own request system
        status = 'queued'; queued = true;
        try {
          const t = (await azLibrary(env)).find((x) => x.id === trackId);
          if (t) { song = clean(t.title, 100) || song; artist = clean(t.artist, 100) || artist; }
        } catch { /* keep what the listener sent */ }
      } else if (trackId && env.AZURACAST_KEY) {
        const dup = await env.DB.prepare("SELECT COUNT(*) AS n FROM requests WHERE track_id = ? AND status = 'queued' AND created_at > ?")
          .bind(trackId, Date.now() - 30 * 60_000).first();
        if (dup && dup.n > 0) { already = true; status = 'queued'; }
        else {
          try {
            const t = await azQueue(env, trackId);
            if (t) { song = clean(t.title, 100) || song; artist = clean(t.artist, 100) || artist; status = 'queued'; queued = true; }
          } catch { /* studio unreachable: the request still reaches the staff desk */ }
        }
      }

      await env.DB.prepare('INSERT INTO requests (type, song, artist, name, msg, status, created_at, ip, track_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .bind(type, song, artist, name, msg, status, Date.now(), ip, trackId).run();
      // keep the table small: only the newest 500 requests
      await env.DB.prepare('DELETE FROM requests WHERE id NOT IN (SELECT id FROM requests ORDER BY created_at DESC LIMIT 500)').run();
      return json({ ok: true, queued, already }, 201);
    }

    // ---------- staff ----------
    if (path.startsWith('staff/')) {
      if (!env.STAFF_KEY) return json({ error: 'The staff key has not been set up yet. Add STAFF_KEY in Cloudflare.' }, 503);
      if (!(await isStaff(request, env))) return json({ error: 'Wrong staff key.' }, 401);
      const sub = path.slice(6);

      if (sub === 'check' && method === 'POST') return json({ ok: true });

      if (sub === 'live' && method === 'PUT') {
        const b = await readBody(request);
        const stmts = [];
        for (const k of LIVE_KEYS) {
          if (k in b) {
            const v = k === 'songAt' ? String(Number(b[k]) || 0) : clean(b[k], k === 'sotwNote' ? 400 : 100);
            stmts.push(env.DB.prepare('INSERT INTO live (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').bind(k, v));
          }
        }
        if (stmts.length) await env.DB.batch(stmts);
        return json({ ok: true });
      }

      if (sub === 'slots' && method === 'POST') {
        const b = await readBody(request);
        const day = Number(b.day), hour = Number(b.hour), len = Number(b.len);
        const show = clean(b.show, 60), host = clean(b.host, 60);
        if (!(day >= 0 && day <= 6 && hour >= 0 && hour <= 23 && len >= 1 && len <= 4) || !show)
          return json({ error: 'Pick a day, an hour, a length of 1 to 4 hours and a show name.' }, 400);
        if (hour + len > 24) return json({ error: 'That runs past midnight. Book the rest on the next day.' }, 400);
        const now = Date.now();
        const stmts = [];
        for (let h = hour; h < hour + len; h++)
          stmts.push(env.DB.prepare('INSERT INTO slots (day, hour, show, host, booked_at) VALUES (?, ?, ?, ?, ?)').bind(day, h, show, host, now));
        try {
          await env.DB.batch(stmts); // one transaction: all hours or none
        } catch {
          return json({ error: 'Part of that time is already booked.' }, 409);
        }
        return json({ ok: true }, 201);
      }

      if (sub === 'slots' && method === 'DELETE') {
        const b = await readBody(request);
        const day = Number(b.day), hour = Number(b.hour);
        const { results } = await env.DB.prepare('SELECT hour, show, host FROM slots WHERE day = ?').bind(day).all();
        const at = results.find((r) => r.hour === hour);
        if (!at) return json({ ok: true });
        const same = (r) => r && r.show === at.show && r.host === at.host;
        const byHour = Object.fromEntries(results.map((r) => [r.hour, r]));
        let lo = hour, hi = hour;
        while (same(byHour[lo - 1])) lo--;
        while (same(byHour[hi + 1])) hi++;
        await env.DB.prepare('DELETE FROM slots WHERE day = ? AND hour BETWEEN ? AND ?').bind(day, lo, hi).run();
        return json({ ok: true });
      }

      const m = sub.match(/^requests\/(\d+)$/);
      if (m && method === 'PATCH') {
        await env.DB.prepare("UPDATE requests SET status = 'played' WHERE id = ?").bind(Number(m[1])).run();
        return json({ ok: true });
      }
      if (m && method === 'DELETE') {
        await env.DB.prepare('DELETE FROM requests WHERE id = ?').bind(Number(m[1])).run();
        return json({ ok: true });
      }
    }

    return json({ error: 'Not found' }, 404);
  } catch (err) {
    return json({ error: 'Something went wrong on the server.' }, 500);
  }
}
