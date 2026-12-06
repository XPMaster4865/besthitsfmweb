# BestHitsFM website

*Your Music • Your Community • Your Station*

The BestHitsFM station website. It runs on Cloudflare Pages, and its data is stored in a Cloudflare D1 database.

- **Public side:** who's on air, the song playing now, song of the week, song requests, latest requests and the weekly schedule.
- **Staff desk** (`/#staff`): update what's playing and the song of the week, book or release weekly show slots, and mark requests played or remove them. It's protected by a staff key.

## How it fits together

| Part | Where |
| --- | --- |
| Web page | `public/index.html` |
| API (`/api/...`) | `functions/api/[[path]].js` (a Cloudflare Pages Function) |
| Database | D1 database `besthitsfm-db`, connected as `DB` in `wrangler.toml` |
| Tables | `schema.sql` (already created in the database) |

## Deploying on Cloudflare (one-time setup)

1. In the Cloudflare dashboard, go to **Workers & Pages → Create → Pages → Connect to Git**.
2. Pick the `besthitsfmweb` GitHub repo.
3. Build settings: **Framework preset: None**, **Build command: blank**, **Build output directory: `public`**.
4. Save and deploy. `wrangler.toml` connects the database automatically.
5. Go to **Settings → Variables and Secrets** and add a **Secret** named `STAFF_KEY`. Its value is the password your staff will type into the staff desk. Pick a long one and share it only with staff. Then redeploy once so the site picks it up.

From then on, every push to the `main` branch updates the site automatically.

## Changing things

- **Time zone:** schedule times use `Europe/London`. To change it, edit `const TZ` near the top of the script in `public/index.html`.
- **Staff key:** change the `STAFF_KEY` secret in Cloudflare and redeploy.
