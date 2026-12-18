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

## Staff sign-in with Discord

Presenters and managers sign in with Discord. Their role in the BestHitsFM Discord server decides what they see: presenters get the presenter screen, the request and shout-out queues, and can book or release their own shows; managers can also book for anyone, release any show and set the song of the week. Ownership and Tech Support can do everything a manager can, and only they can see the activity log. The `STAFF_KEY` still works as a manager backup.

1. In the [Discord Developer Portal](https://discord.com/developers/applications), open your app (the bot's app is fine) → **OAuth2**. Copy the **Client ID**, reset and copy the **Client Secret**, and under **Redirects** add `https://besthitsfmweb.pages.dev/api/auth/callback`.
2. In Discord, turn on **Developer Mode** (User Settings → Advanced). Right-click your server → **Copy Server ID**. In Server Settings → Roles, right-click the presenter role and the manager role → **Copy Role ID**.
3. In Cloudflare → besthitsfmweb → **Settings → Variables and Secrets**, add:

| Name | Type | Value |
| --- | --- | --- |
| `DISCORD_CLIENT_ID` | Text | the Client ID |
| `DISCORD_CLIENT_SECRET` | Secret | the Client Secret |
| `DISCORD_GUILD_ID` | Text | the Server ID |
| `DISCORD_PRESENTER_ROLE` | Text | the presenter Role ID |
| `DISCORD_MANAGER_ROLE` | Text | the manager Role ID |
| `DISCORD_OWNER_IDS` | Text | Discord user ID(s) for Ownership, comma-separated |
| `DISCORD_OWNER_ROLE` | Text | optional: an Ownership Role ID |
| `DISCORD_TECH_ROLE` | Text | optional: a Tech Support Role ID |

4. Redeploy once (Deployments → Retry deployment).

## Discord bot requests

The Discord bot sends song requests and shout-outs to `POST /api/requests` with the header `X-Bot-Key`. Add a **Secret** named `BOT_KEY` in Cloudflare (any long random value), put the same value in the bot's `.env`, and redeploy. With the key the bot skips the once-a-minute limit, and the activity log records the Discord user who sent it.

## Changing things

- **Time zone:** schedule times use `Europe/London`. To change it, edit `const TZ` near the top of the script in `public/index.html`.
- **Staff key:** change the `STAFF_KEY` secret in Cloudflare and redeploy.
