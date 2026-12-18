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

async function keyOk(request, env) {
  const key = request.headers.get('x-staff-key') || '';
  if (!env.STAFF_KEY || !key) return false;
  const [a, b] = await Promise.all([sha256(key), sha256(env.STAFF_KEY)]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// ---------- Discord sign-in ----------
// Staff sign in with Discord. Their roles in the station's Discord server decide what they see:
// DISCORD_MANAGER_ROLE → manager (everything), DISCORD_PRESENTER_ROLE → presenter (their shows, requests, shout-outs).
// The STAFF_KEY still works as a manager backup.
const SESSION_DAYS = 7;
const cookie = (request, name) => {
  const m = (request.headers.get('cookie') || '').match(new RegExp('(?:^|;\\s*)' + name + '=([^;]+)'));
  return m ? decodeURIComponent(m[1]) : '';
};
const setCookie = (name, value, maxAge) =>
  `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
const randomId = () => [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, '0')).join('');
// Discord accounts that always get full manager access, whatever their roles (more can be added in DISCORD_ADMIN_IDS, comma-separated).
const ADMIN_IDS = ['1441881068478267492'];
const isAdmin = (env, id) => !!id && [...ADMIN_IDS, ...String(env.DISCORD_ADMIN_IDS || '').split(',').map((s) => s.trim())].includes(String(id));
const discordReady = (env) => !!(env.DISCORD_CLIENT_ID && env.DISCORD_CLIENT_SECRET && env.DISCORD_GUILD_ID);

async function sessionUser(request, env) {
  const sid = cookie(request, 'bhfm_sess');
  if (!sid || !/^[0-9a-f]{64}$/.test(sid)) return null;
  const row = await env.DB.prepare('SELECT user_id, name, avatar, role, expires_at FROM sessions WHERE id = ?').bind(await sha256(sid)).first();
  if (!row || row.expires_at < Date.now()) return null;
  return { id: row.user_id, name: row.name, avatar: row.avatar, role: row.role };
}

// Who is asking: a signed-in Discord user, or the backup staff key (treated as a manager).
async function whoIs(request, env) {
  const u = await sessionUser(request, env);
  if (u) return u;
  if (await keyOk(request, env)) return { id: '', name: 'Manager (staff key)', avatar: '', role: 'manager' };
  return null;
}

async function discordCallback(request, env, url) {
  const fail = (why) => Response.redirect(`${url.origin}/?signin=${encodeURIComponent(why)}#staff`, 302);
  const code = url.searchParams.get('code') || '', state = url.searchParams.get('state') || '';
  if (!code || !state || state !== cookie(request, 'bhfm_state')) return fail('expired');
  const redirect = `${url.origin}/api/auth/callback`;
  const tok = await fetch('https://discord.com/api/oauth2/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: env.DISCORD_CLIENT_ID, client_secret: env.DISCORD_CLIENT_SECRET,
      grant_type: 'authorization_code', code, redirect_uri: redirect }),
  });
  if (!tok.ok) return fail('discord');
  const { access_token } = await tok.json();
  const mem = await fetch(`https://discord.com/api/users/@me/guilds/${env.DISCORD_GUILD_ID}/member`, {
    headers: { authorization: `Bearer ${access_token}` },
  });
  let m;
  if (mem.ok) m = await mem.json();
  else { // not in the server: only an admin may still sign in
    if (mem.status !== 404) return fail('discord');
    const me = await fetch('https://discord.com/api/users/@me', { headers: { authorization: `Bearer ${access_token}` } });
    if (!me.ok) return fail('discord');
    m = { user: await me.json(), roles: [] };
    if (!isAdmin(env, m.user.id)) return fail('notmember');
  }
  const roles = m.roles || [];
  const role = isAdmin(env, (m.user || {}).id) ? 'manager'
    : env.DISCORD_MANAGER_ROLE && roles.includes(env.DISCORD_MANAGER_ROLE) ? 'manager'
    : env.DISCORD_PRESENTER_ROLE && roles.includes(env.DISCORD_PRESENTER_ROLE) ? 'presenter' : '';
  if (!role) return fail('notpresenter');
  const u = m.user || {};
  const name = clean(m.nick || u.global_name || u.username || 'Presenter', 60);
  const avatar = u.avatar ? `https://cdn.discordapp.com/avatars/${u.id}/${u.avatar}.png?size=64` : '';
  const sid = randomId();
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(now),
    env.DB.prepare('INSERT INTO sessions (id, user_id, name, avatar, role, expires_at) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(await sha256(sid), String(u.id || ''), name, avatar, role, now + SESSION_DAYS * 86400_000),
  ]);
  const h = new Headers({ location: `${url.origin}/#staff` });
  h.append('set-cookie', setCookie('bhfm_sess', sid, SESSION_DAYS * 86400));
  h.append('set-cookie', setCookie('bhfm_state', '', 0));
  return new Response(null, { status: 302, headers: h });
}

// ---------- the studio (AzuraCast) ----------
// Song requests picked from the library are queued straight into AzuraCast.
// Needs the AZURACAST_KEY secret in Cloudflare; without it requests still reach the staff desk.
const AZ_URL = (env) => (env.AZURACAST_URL || 'https://radiostaff.madewithcode.dev').replace(/\/$/, '');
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

async function getState(env, meId = '') {
  const [live, slots, reqs] = await env.DB.batch([
    env.DB.prepare('SELECT k, v FROM live'),
    env.DB.prepare('SELECT day, hour, show, host, host_id FROM slots ORDER BY day, hour'),
    env.DB.prepare('SELECT id, type, song, artist, name, msg, status, created_at FROM requests ORDER BY created_at DESC LIMIT 50'),
  ]);
  const l = {};
  for (const r of live.results) l[r.k] = r.v;
  // Discord ids stay private: a signed-in presenter only learns which shows are theirs
  const s = slots.results.map(({ host_id, ...r }) => (meId && host_id === meId ? { ...r, mine: true } : r));
  return { live: l, slots: s, requests: reqs.results };
}

export async function onRequest({ request, env, params }) {
  if (!env.DB) return json({ error: 'Database is not connected. Check the D1 binding named DB.' }, 503);
  const path = (params.path || []).join('/');
  const method = request.method;

  try {
    // ---------- public ----------
    if (path === 'state' && method === 'GET') {
      const u = cookie(request, 'bhfm_sess') ? await sessionUser(request, env) : null;
      return json(await getState(env, u && u.id));
    }

    // ---------- sign-in ----------
    if (path === 'auth/login' && method === 'GET') {
      const url = new URL(request.url);
      if (!discordReady(env)) return Response.redirect(`${url.origin}/?signin=notsetup#staff`, 302);
      const state = randomId();
      const q = new URLSearchParams({ client_id: env.DISCORD_CLIENT_ID, response_type: 'code', scope: 'identify guilds.members.read',
        redirect_uri: `${url.origin}/api/auth/callback`, state, prompt: 'none' });
      return new Response(null, { status: 302, headers: {
        location: `https://discord.com/oauth2/authorize?${q}`, 'set-cookie': setCookie('bhfm_state', state, 600) } });
    }
    if (path === 'auth/callback' && method === 'GET') {
      const url = new URL(request.url);
      if (!discordReady(env)) return Response.redirect(`${url.origin}/?signin=notsetup#staff`, 302);
      if (url.searchParams.get('error')) return Response.redirect(`${url.origin}/?signin=cancelled#staff`, 302);
      return discordCallback(request, env, url);
    }
    if (path === 'auth/me' && method === 'GET') {
      const u = await sessionUser(request, env);
      return json({ user: u, discord: discordReady(env) });
    }
    if (path === 'auth/logout' && method === 'POST') {
      const sid = cookie(request, 'bhfm_sess');
      if (sid) await env.DB.prepare('DELETE FROM sessions WHERE id = ?').bind(await sha256(sid)).run();
      return new Response(JSON.stringify({ ok: true }), { headers: { 'content-type': 'application/json', 'set-cookie': setCookie('bhfm_sess', '', 0) } });
    }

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
      const me = await whoIs(request, env);
      if (!me) return json({ error: request.headers.get('x-staff-key') ? 'Wrong staff key.' : 'Please sign in.' }, 401);
      const isManager = me.role === 'manager';
      const sub = path.slice(6);

      if (sub === 'check' && method === 'POST') return json({ ok: true, user: me });

      if (sub === 'live' && method === 'PUT') {
        if (!isManager) return json({ error: 'Only managers can change that.' }, 403);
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
        const show = clean(b.show, 60);
        // presenters book shows for themselves; managers can book for anyone
        const host = isManager ? clean(b.host, 60) : me.name;
        const hostId = isManager ? '' : me.id;
        if (!(day >= 0 && day <= 6 && hour >= 0 && hour <= 23 && len >= 1 && len <= 4) || !show)
          return json({ error: 'Pick a day, an hour, a length of 1 to 4 hours and a show name.' }, 400);
        if (hour + len > 24) return json({ error: 'That runs past midnight. Book the rest on the next day.' }, 400);
        const now = Date.now();
        const stmts = [];
        for (let h = hour; h < hour + len; h++)
          stmts.push(env.DB.prepare('INSERT INTO slots (day, hour, show, host, booked_at, host_id) VALUES (?, ?, ?, ?, ?, ?)').bind(day, h, show, host, now, hostId));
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
        const { results } = await env.DB.prepare('SELECT hour, show, host, host_id FROM slots WHERE day = ?').bind(day).all();
        const at = results.find((r) => r.hour === hour);
        if (!at) return json({ ok: true });
        if (!isManager && at.host_id !== me.id) return json({ error: 'You can only release your own shows.' }, 403);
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
