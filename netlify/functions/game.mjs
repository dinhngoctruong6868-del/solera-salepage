// API phòng chờ + bảng xếp hạng cho game Marathon Solera (danangreal.click/game).
// Lưu toàn bộ trạng thái trong một blob, ghi có điều kiện theo etag để không đè dữ liệu của nhau.
import { getStore } from "@netlify/blobs";

const KEY = "room-v2"; // v2: 3 km, 30 câu (bảng cũ 2 km, 10 câu nằm ở room-v1)
const ONLINE_MS = 30_000;      // không ping quá 30 giây thì coi như rời phòng
const TOUCH_MS = 12_000;       // ping thường chỉ ghi lại khi lần ghi trước đã cũ hơn mức này
const MAX_PLAYERS = 2000;

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

const clean = (s, n) => String(s ?? "").replace(/[<>]/g, "").replace(/\s+/g, " ").trim().slice(0, n);

function view(room, now) {
  const players = Object.entries(room.players || {});
  const online = players
    .filter(([, p]) => now - p.seen < ONLINE_MS)
    .map(([id, p]) => ({ id, name: p.name, status: p.status, progress: p.progress || 0 }))
    .sort((a, b) => a.name.localeCompare(b.name, "vi"));
  const board = players
    .filter(([, p]) => p.best)
    .map(([id, p]) => ({ id, name: p.name, ...p.best, runs: p.runs || 0 }))
    .sort((a, b) => a.time - b.time || b.correct - a.correct)
    .slice(0, 50);
  return { now, online, board };
}

export default async (req) => {
  const store = getStore({ name: "solera-game", consistency: "strong" });
  const now = Date.now();

  if (req.method === "GET") {
    const room = (await store.get(KEY, { type: "json" })) || { players: {} };
    return json(view(room, now));
  }
  if (req.method !== "POST") return json({ error: "method" }, 405);

  let body;
  try { body = await req.json(); } catch { return json({ error: "body" }, 400); }
  const id = clean(body.id, 40);
  const action = clean(body.action, 10);
  if (!/^[a-z0-9-]{8,40}$/i.test(id)) return json({ error: "id" }, 400);

  for (let attempt = 0; attempt < 6; attempt++) {
    const cur = await store.getWithMetadata(KEY, { type: "json" });
    const room = cur?.data || { players: {} };
    room.players ||= {};
    const p = room.players[id];
    let dirty = false;

    if (action === "join") {
      const name = clean(body.name, 30);
      if (!name) return json({ error: "name" }, 400);
      if (!p && Object.keys(room.players).length >= MAX_PLAYERS) return json({ error: "full" }, 503);
      room.players[id] = { ...(p || {}), name, status: "lobby", progress: 0, seen: now };
      dirty = true;
    } else if (!p) {
      return json({ error: "join" }, 409);
    } else if (action === "ping") {
      const status = ["lobby", "playing", "done"].includes(body.status) ? body.status : p.status;
      const progress = Math.max(0, Math.min(1, Number(body.progress) || 0));
      if (status !== p.status || now - p.seen > TOUCH_MS || Math.abs(progress - (p.progress || 0)) > 0.2) {
        Object.assign(p, { status, progress, seen: now });
        dirty = true;
      }
    } else if (action === "finish") {
      const r = body.result || {};
      const time = Number(r.time), correct = Number(r.correct), total = Number(r.total);
      if (!(time > 20 && time < 3600 && correct >= 0 && total > 0 && correct <= total)) return json({ error: "result" }, 400);
      const res = { time: Math.round(time * 10) / 10, correct, total, at: now };
      p.runs = (p.runs || 0) + 1;
      if (!p.best || res.time < p.best.time || (res.time === p.best.time && correct > p.best.correct)) p.best = res;
      Object.assign(p, { status: "done", progress: 1, seen: now, last: res });
      dirty = true;
    } else if (action === "leave") {
      p.seen = 0;
      dirty = true;
    } else {
      return json({ error: "action" }, 400);
    }

    if (!dirty) return json(view(room, now));
    const opts = cur ? { onlyIfMatch: cur.etag } : { onlyIfNew: true };
    const w = await store.setJSON(KEY, room, opts);
    if (w.modified) return json(view(room, now));
    await new Promise((r) => setTimeout(r, 40 + Math.random() * 120));
  }
  return json({ error: "busy" }, 503);
};

export const config = { path: "/api/game" };
