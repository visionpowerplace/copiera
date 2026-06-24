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

## Going live with real brokers (later)

Demo mode needs nothing. To trade real accounts:

1. Set `COPIER_CONFIG` to point at your `config/copier.config.json` (or leave the
   env var empty to stay in demo mode).
2. Put broker credentials in the host's **environment variables / secrets**, never
   in the repo. On Render: Service → **Environment** → add each secret.
3. Complete the relevant adapter (`src/adapters/*Adapter.ts` headers say exactly
   what to wire) and point rules at **demo/paper** destination accounts first.
4. **Add authentication in front of the dashboard and API** before any real
   account is connected — this build intentionally ships without a login so the
   demo is friction-free, which is not safe for a live, internet-exposed copier.

A copier multiplies every mistake across accounts. Keep `maxQuantityPerTrade`
caps tight and watch it on paper accounts for a meaningful sample before risking
capital.
