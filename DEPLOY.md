# Hosting & testing — step by step

You have three paths. Do **Path A first** (2 minutes, proves it works on your
machine), then **Path B** to get a public URL you can open from your phone.

This app keeps a **persistent process** and a **WebSocket** open for the live
dashboard. That rules out serverless hosts: **Vercel and Netlify will not work**
for it (no WebSocket / no long-running process). Use a host that runs a real
server — Render (easiest, free), Railway, Fly.io, or any VPS.

---

## Path A — Run locally (fastest test)

Requirements: Node.js 20+ installed (`node --version`).

```bash
cd copiera
npm install
npm test        # optional: 19 tests prove the copy logic
npm start
```

Open **http://localhost:8080**, click **Start copying**, and watch the demo:
- the **Copy flow** panel pulses along each link as trades replicate,
- **Open positions** fill and clear as the master opens/closes,
- the **Live copy tape** logs every copy / skip / close in real time.

Stop with Ctrl-C. That's the whole app — what you see locally is exactly what
gets hosted.

---

## Path B — Deploy free on Render (public URL)

Render runs a persistent Node process, supports WebSockets, and needs no credit
card. Free services sleep after ~15 min idle and take ~1 min to wake — fine for
testing.

### 1. Put the code on GitHub
```bash
cd copiera
git init
git add .
git commit -m "trade copier"
# create an empty repo on github.com, then:
git remote add origin https://github.com/<you>/copiera.git
git push -u origin main
```

### 2. Create the service on Render
1. Sign up at **render.com** (no card needed for the free tier).
2. **New +  →  Web Service  →  Build and deploy from a Git repository.**
3. Connect GitHub and pick your `trade-copier` repo.
4. Render auto-detects Node. Confirm these settings (the repo's `render.yaml`
   already sets them if you use **New + → Blueprint** instead):
   - **Runtime:** Node
   - **Build Command:** `npm install`
   - **Start Command:** `npm start`
   - **Instance Type:** Free
   - **Health Check Path:** `/healthz`
5. Click **Create Web Service**. First build takes a couple of minutes.

### 3. Open it
Render gives you a URL like `https://copiera-xxxx.onrender.com`. Open it,
click **Start copying**, and you'll see the same live dashboard — now on the web.
(The dashboard auto-uses `wss://` over HTTPS, so the live feed works as-is.)

> Tip: the very first load after the service has slept shows Render's "spinning
> up" page for ~1 minute, then your dashboard appears.

---

## Path C — Docker (Railway, Fly.io, Cloud Run, or a VPS)

A `Dockerfile` is included.

```bash
docker build -t trade-copier .
docker run -p 8080:8080 trade-copier
# open http://localhost:8080
```

- **Railway:** New Project → Deploy from GitHub repo → it builds the Dockerfile.
  Railway is always-on but runs on credits (free trial, then usage-based).
- **Fly.io:** `fly launch` (detects the Dockerfile) → `fly deploy`. Set the
  internal port to 8080.
- **Any VPS:** install Docker, `docker run` as above behind nginx/Caddy with TLS.

---

## Switching from demo to live

Demo mode needs nothing. Going live is four moves. **Use broker DEMO/paper
accounts for the first run — never a funded account.**

### 1. Turn on authentication (do this first)
On Render → your service → **Environment**, add:
- `COPIERA_USER` = a username you choose
- `COPIERA_PASS` = a strong password you choose

The dashboard, API, and live feed now require that login. (Without these two
vars the app stays open — fine for demo, unsafe once a real account is attached.)

### 2. Declare your accounts in config
Copy `config/copier.config.example.json` to `config/copier.config.json`, set
`"demo": false`, and list your accounts and rules. **Secrets never go in this
file** — write `"env:NAME"` and set `NAME` in Render → Environment. The example
file is a ready-made two-account Tradovate template on its demo environment
(`"live": false`).

Then add an env var so the app loads it:
- `COPIER_CONFIG` = `config/copier.config.json`

For Tradovate you'd set these secrets in Render (matching the example file):
`TV_APP_ID`, `TV_CID`, `TV_SEC`, `TV_MASTER_NAME`, `TV_MASTER_PASSWORD`,
`TV_MASTER_SPEC`, `TV_FOLLOWER_NAME`, `TV_FOLLOWER_PASSWORD`, `TV_FOLLOWER_SPEC`.

### 3. Finish the broker adapter
The engine, sizing, routing, config, and auth are done and tested. The remaining
broker-specific step is the adapter's **fill capture** (turning the broker's
live order/fill stream into copy events) — each `src/adapters/*Adapter.ts` header
says exactly what to complete. This can only be verified against the broker's own
demo servers with your credentials, so it's the one piece that gets finished on
your deploy, not in advance. Start with **Tradovate** (cloud-native, closest to
done). Want to pair on it? Spin up a Tradovate demo account + API app, and share
the (sanitised) fill payloads/errors you see — that's enough to finish it.

### 4. Prove it on paper, then scale up slowly
- Keep `maxQuantityPerTrade` tiny (1–2 contracts) on every rule.
- Watch a meaningful number of opens/closes replicate correctly on paper accounts.
- Only then consider real capital, and even then start at minimum size.

> Want to test the live code path *without* any broker yet? Set
> `COPIER_CONFIG=config/copier.config.simulated.json` — it runs the real
> factory/auth/config path with simulated brokers, so you can confirm the
> plumbing before credentials are involved.

A copier multiplies every mistake across accounts. There's no undo on a filled
order — that's why paper-first and tight caps aren't optional.

