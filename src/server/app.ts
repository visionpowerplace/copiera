import express from "express";
import { createServer } from "node:http";
import { WebSocketServer } from "ws";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { CopierEngine } from "../core/copierEngine.js";
import { loadConfig, bootstrapDemo } from "./config.js";
import { logger } from "../core/logger.js";
import type { CopyRule } from "../core/types.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = join(__dirname, "..", "..", "public");

const config = loadConfig();
const engine = new CopierEngine();

if (config.demo) {
  bootstrapDemo(engine);
} else {
  // Production wiring point: construct your real adapters here from config,
  // register them, and call engine.setRules(config.rules).
  engine.setRules(config.rules);
}

const app = express();
app.use(express.json());
app.use(express.static(PUBLIC_DIR));

// --- REST API --------------------------------------------------------------

app.get("/api/status", async (_req, res) => {
  res.json(await engine.snapshot());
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
const wss = new WebSocketServer({ server, path: "/ws" });

wss.on("connection", (socket) => {
  logger.debug("ws", "dashboard connected");
  const push = async () => {
    if (socket.readyState !== socket.OPEN) return;
    socket.send(JSON.stringify({ type: "status", data: await engine.snapshot() }));
    socket.send(JSON.stringify({ type: "logs", data: logger.recent(40) }));
  };
  void push();
  const timer = setInterval(push, 1500);
  socket.on("close", () => clearInterval(timer));
});

server.listen(config.port, () => {
  logger.info("server", `trade-copier listening on http://localhost:${config.port}`);
  logger.info("server", config.demo ? "DEMO MODE — no real broker connections" : "LIVE config loaded");
});

export { app, engine };
