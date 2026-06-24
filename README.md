# Copiera

A multi-broker, multi-platform trade copier with a web dashboard. One **source**
account's fills are normalized and replicated to any number of **follower**
accounts across different brokers, with per-link position sizing, symbol mapping,
and risk caps.

It is built around a single idea: **every broker speaks its own language, so the
engine speaks none of them.** Each integration (adapter) translates its native
fills/orders into a normalized model on the way in, and back out on the way out.
That is what lets a fill on MT5 become an order on Tradovate.

---

## ⚠️ Read this first — scope and honesty

This repository is a **working engine plus a validated test harness**, not a
turnkey product you should point at a live funded account today.

**What is real and validated (run `npm test`):**
- The copier engine: event routing, source→follower fan-out, idempotency,
  open/close correlation, and the per-rule sizing/risk logic.
- A complete `SimulatedBroker` that the test suite drives end-to-end.
- The web dashboard and REST/WebSocket API, running in demo mode out of the box.

**What is a documented skeleton you must complete and test yourself:**
- `TradovateAdapter`, `Mt5Adapter`, `NinjaTraderAdapter`. The endpoints, auth
  flows, and payload shapes follow each platform's real API, but they have **not
  been run against live accounts** from this build. Each file's header explains
  exactly what to wire and which environment (demo/paper) to test on first.

**One correction worth flagging:** *dxFeed is a market-data feed, not an
execution venue.* You cannot place or copy orders through dxFeed — it provides
quotes/ticks that platforms consume. If you were copying "through dxFeed," you
were really executing on the broker behind it. This tool copies **executions**,
so you wire the broker, not the feed.

**Money safety:** a copier multiplies mistakes across accounts. Always run a new
configuration on **demo/paper accounts** until you've watched it behave for a
meaningful sample of trades. Start with tiny size and `maxQuantityPerTrade` caps.

---

## Architecture

```
            ┌────────────── source adapter (e.g. MT5) ──────────────┐
  broker A  │  native fills ──▶ normalize ──▶ TradeEvent            │
            └───────────────────────────────────┬───────────────────┘
                                                 │  (canonical symbols, sides, qty)
                                          ┌───────▼────────┐
                                          │  CopierEngine  │  rules + idempotency + correlation
                                          └───┬────────┬───┘
                       decideSizing() per rule│        │
            ┌──────────────────────────────────▼─┐   ┌─▼──────────────────────────────────┐
  broker B  │ dest adapter: OrderRequest ▶ native │   │ dest adapter: OrderRequest ▶ native │  broker C
            └─────────────────────────────────────┘   └─────────────────────────────────────┘
```

| Layer | File | Responsibility |
|------|------|----------------|
| Domain model | `src/core/types.ts` | Normalized Order / Fill / Position / CopyRule |
| Engine | `src/core/copierEngine.ts` | Routing, fan-out, idempotency, close correlation |
| Risk | `src/core/riskManager.ts` | Pure sizing logic (fixed / multiplier / equity), caps, filters, reverse |
| Symbols | `src/core/symbolMap.ts` | Native ⇄ canonical symbol translation |
| Adapter contract | `src/adapters/brokerAdapter.ts` | Interface every integration implements |
| Simulation | `src/adapters/simulatedBroker.ts` | Fully working broker for tests + demo |
| Integrations | `src/adapters/{tradovate,mt5,ninjatrader}Adapter.ts` | Real-API skeletons |
| Server | `src/server/app.ts` | Express REST + WebSocket + static dashboard |
| Dashboard | `public/index.html` | Live control panel |

## Connections & the leader/follower model

Copiera is account-centric, like the copiers you've used. You **add accounts
(connections)**, pick **one leader**, and every other enabled account becomes a
**follower** that mirrors the leader. Changing the leader or a follower's ratio
instantly re-derives the underlying copy rules — you never hand-write rules.

From the dashboard you can:
- **+ Add** a connection (simulated accounts directly; real brokers via config/env).
- **Set leader** on any account — its fills drive everyone else.
- Toggle **copy** on/off per follower and set each follower's **× ratio**.
- **Send test trade** — fires a fill on a simulated leader so you can watch the
  fan-out without a broker.
- **Flatten all** — the panic button; closes every follower position at once.

**Follower protection** runs while copying is active: every few seconds it checks
each follower and closes any position left open when the leader is already flat
(e.g. a close that didn't propagate due to a reject/latency), keeping followers
aligned to the leader.

Config-file equivalent (for live/hosted use): set `"leader"` and give each
account optional `enabled`, `sizing`, `reverse`, `maxQuantityPerTrade`, and
`copyStops`. See `config/copier.config.example.json`.

## Sizing modes (per copy rule)

- **multiplier** — `destinationQty = sourceQty × multiplier`
- **fixed** — always send a fixed quantity, ignoring source size
- **equity** — scale by `(destEquity / sourceEquity) × multiplier`; **fails safe
  and skips** the trade if equity can't be read rather than guessing

Plus `maxQuantityPerTrade`, `symbolWhitelist` / `symbolBlacklist`, `reverse`
(for hedging), and `copyStops`.

---

## Run it

```bash
npm install
npm test          # 19 tests: risk logic + full engine integration
npm start         # boots in DEMO mode at http://localhost:8080
```

Open the dashboard, hit **Start copying**, and watch simulated trades replicate
from `MASTER` to two followers in real time.

## Going live

1. Copy `config/copier.config.example.json` to `config/copier.config.json`, set
   `"demo": false`, and define your rules.
2. In `src/server/app.ts` (the production branch), construct your real adapters
   from credentials supplied via **environment variables / a secrets manager**
   (never commit keys), register them, and load your rules.
3. Complete the relevant adapter file (each header lists the exact API calls).
4. Point every rule at **demo/paper destination accounts** first.

### Hosting

It's a standard Node web service with a `/healthz` endpoint, so it deploys to
Render, Railway, Fly.io, or any container host. Notes:

- **Tradovate** is cloud-native (REST + WebSocket) and works from any host.
- **MT5** has no official cloud order API — use MetaApi.cloud (hosted) or run an
  MT5 terminal on a VPS and bridge to it. See `mt5Adapter.ts`.
- **NinjaTrader** runs locally; this service talks to a small bridge process on
  the machine hosting NT8 over an authenticated tunnel. See `ninjatraderAdapter.ts`.

### Before real capital — a short checklist

- [ ] Put auth in front of the dashboard and API (this build ships without it).
- [ ] Run on demo destinations for a meaningful number of trades.
- [ ] Set conservative `maxQuantityPerTrade` caps on every rule.
- [ ] Confirm symbol maps for every instrument you trade (the #1 silent failure).
- [ ] Decide your partial-fill and reconnect-gap policy (extension points noted
      in `copierEngine.ts`).

## API

| Method | Path | Purpose |
|--------|------|---------|
| GET | `/api/status` | Engine snapshot (accounts, rules, stats) |
| GET | `/api/logs?limit=` | Recent activity |
| POST | `/api/start` · `/api/stop` | Toggle copying |
| GET/PUT/DELETE | `/api/rules[/:id]` | Manage copy rules |
| WS | `/ws` | Live status + tape feed |

## License

Provided as-is for you to extend. Trading involves substantial risk of loss;
you are responsible for anything this code does with real accounts.
