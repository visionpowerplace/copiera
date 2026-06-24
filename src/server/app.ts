import express from "express";
import { createServer } from "node:http";
import { WebSocketServer } from "ws";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { CopierEngine } from "../core/copierEngine.js";
import { loadConfig, bootstrapDemo } from "./config.js";
import { ConnectionManager } from "./connectionManager.js";
import { BasicAuth } from "./auth.js";
import { logger } from "../core/logger.js";
import type { CopyRule } from "../core/types.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = join(__dirname, "..", "..", "public");

const config = loadConfig();
const engine = new CopierEngine();
const connections = new ConnectionManager(engine);

if (config.demo) {
  bootstrapDemo(connections, engine);
} else {
  if (config.accounts.length === 0) {
    logger.warn("server", "live mode but no accounts declared in config — nothing to copy");
  }
  for (const acc of config.accounts) connections.add(ConnectionManager.fromConfig(acc));
  if (config.leader) connections.setLeader(config.leader);
}

const auth = new BasicAuth();

const app = express();
app.use(express.json());

// Health check stays OPEN so the host's probes work even behind auth.
app.get("/healthz", (_req, res) => res.json({ ok: true, running: engine.isRunning() }));

// Everything else (dashboard + API + WS) sits behind the auth gate.
app.use(auth.middleware);
app.use(express.static(PUBLIC_DIR));

// --- REST API --------------------------------------------------------------

app.get("/api/status", async (_req, res) => {
  const snap = await engine.snapshot();
  res.json({ ...snap, connections: { leader: connections.leaderId, accounts: connections.list() } });
});

app.get("/api/logs", (req, res) => {
  const limit = Number(req.query.limit ?? 100);
  res.json(logger.recent(limit));
});

app.post("/api/start", async (_req, res) => {
  await engine.start();
  res.json({ running: engine.isRunning() });
});

app.post("/api/stop", async (_req, res) => {
  await engine.stop();
  res.json({ running: engine.isRunning() });
});

app.get("/api/rules", (_req, res) => res.json(engine.getRules()));

// --- Connections (account-centric: add accounts, pick leader, configure followers) ---

app.get("/api/connections", (_req, res) => res.json({ leader: connections.leaderId, accounts: connections.list() }));

app.post("/api/connections", (req, res) => {
  try {
    const body = req.body as Parameters<typeof ConnectionManager.fromConfig>[0];
    if (!body?.id || !body?.adapter) return res.status(400).json({ error: "id and adapter are required" });
    connections.add(ConnectionManager.fromConfig(body));
    res.json({ ok: true, leader: connections.leaderId, accounts: connections.list() });
  } catch (err) {
    res.status(400).json({ error: String(err) });
  }
});

app.delete("/api/connections/:id", (req, res) => {
  connections.remove(req.params.id);
  res.json({ ok: true, leader: connections.leaderId, accounts: connections.list() });
});

app.post("/api/connections/:id/leader", (req, res) => {
  try {
    connections.setLeader(req.params.id);
    res.json({ ok: true, leader: connections.leaderId, accounts: connections.list() });
  } catch (err) {
    res.status(400).json({ error: String(err) });
  }
});

app.patch("/api/connections/:id", (req, res) => {
  try {
    connections.updateChild(req.params.id, req.body);
    res.json({ ok: true, accounts: connections.list() });
  } catch (err) {
    res.status(400).json({ error: String(err) });
  }
});

// Panic button — flatten every follower position (Tradesyncer's "Flatten Group").
app.post("/api/flatten", async (_req, res) => {
  const closed = await engine.flattenAllFollowers();
  res.json({ ok: true, closed });
});

// Fire a test trade on the leader (simulated leader only).
app.post("/api/test-fill", (_req, res) => {
  const result = connections.testFill();
  res.status(result.ok ? 200 : 400).json(result);
});

app.put("/api/rules/:id", (req, res) => {
  const rule = { ...(req.body as CopyRule), id: req.params.id };
  engine.upsertRule(rule);
  res.json(rule);
});

app.delete("/api/rules/:id", (req, res) => {
  engine.removeRule(req.params.id);
  res.json({ ok: true });
});

// Health check for hosting platforms (Render, Railway, Fly, etc.)
app.get("/healthz", (_req, res) => res.json({ ok: true, running: engine.isRunning() }));

// --- WebSocket live feed ---------------------------------------------------

const server = createServer(app);
const wss = new WebSocketServer({ server, path: "/ws", verifyClient: auth.verifyWs });

wss.on("connection", (socket) => {
  logger.debug("ws", "dashboard connected");
  const push = async () => {
    if (socket.readyState !== socket.OPEN) return;
    const snap = await engine.snapshot();
    socket.send(JSON.stringify({ type: "status", data: { ...snap, connections: { leader: connections.leaderId, accounts: connections.list() } } }));
    socket.send(JSON.stringify({ type: "logs", data: logger.recent(40) }));
  };
  void push();
  const timer = setInterval(push, 1500);
  socket.on("close", () => clearInterval(timer));
});

server.listen(config.port, () => {
  logger.info("server", `Copiera listening on http://localhost:${config.port}`);
  logger.info("server", config.demo ? "DEMO MODE — no real broker connections" : "LIVE config loaded");
});

export { app, engine };
