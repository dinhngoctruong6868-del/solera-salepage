// Marathon Solera 3D: chạy chung theo lượt, đồng bộ qua Firebase Realtime Database.
import * as THREE from "./vendor/three.module.min.js";
import { createNet } from "./net.js";
import { unlock, startMusic, stopMusic, setIntensity, sfx, say, LINES, isMuted, setMuted, isRunning } from "./audio.js";

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmt = (t) => { t = Math.max(0, t); const m = Math.floor(t / 60), s = t - m * 60; return m + ":" + (s < 10 ? "0" : "") + s.toFixed(1); };
const LS = localStorage;
const API = "/api/game";
const TEST = location.hash === "#test";

/* ---------- hằng số đường chạy ---------- */
const RACE = 3000, GATES = 30, GATE_GAP = RACE / (GATES + 1);
const LANE_W = 3.4, LANES = [-LANE_W, 0, LANE_W], ROAD_HALF = 6.2;
const BASE = TEST ? 60 : 12;
const COUNTDOWN_MS = 15000;
const DIAMOND = [9, 18, 27]; // trạm Kim Cương (đánh số từ 1)
const OIL_S = 10; // Kim Cương sai: phụt xì dầu, đứng máy 10 giây
const BACK_M = 30; // trả lời sai hoặc hết giờ: bị đẩy lùi 30 m
const SEND_HZ = 6;
const COLORS = ["#c4874c", "#1f6fa3", "#2f8f5b", "#8a4fbf", "#c0473a", "#e0a325", "#3a7d7c", "#d0587e", "#5b6b7d", "#7a8f2e"];
const colorOf = (s) => { let h = 0; for (const c of s) h = (h * 31 + c.charCodeAt(0)) >>> 0; return COLORS[h % COLORS.length]; };
const initials = (n) => n.trim().split(/\s+/).slice(-1)[0].slice(0, 1).toUpperCase();
function rng(seed) { let a = seed >>> 0; return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const shuffleR = (a, r) => { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = (r() * (i + 1)) | 0; [a[i], a[j]] = [a[j], a[i]]; } return a; };

/* ---------- người chơi ---------- */
const me = { id: LS.sg_id || (LS.sg_id = (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2))).slice(0, 36), name: LS.sg_name || "" };
let net, presence = {}, race = null, myRace = null, screen = "login";
const show = (id) => { screen = id; document.querySelectorAll(".scr").forEach((s) => s.classList.toggle("on", s.id === id)); scrollTo(0, 0); };

/* ---------- câu hỏi ---------- */
let BANK = [];
const bankReady = fetch("questions.json", { cache: "no-cache" }).then((r) => r.json()).then((q) => (BANK = q)).catch(() => (BANK = []));
function pickQuestions(seed) {
  const r = rng(seed ^ 0x5bd1e995), byT = {};
  BANK.forEach((q, i) => (byT[q.topic] ||= []).push(i));
  const topics = shuffleR(Object.keys(byT).sort(), r);
  for (const t of topics) byT[t] = shuffleR(byT[t], r);
  // câu Kim Cương: lấy từ nhóm câu khó (mức 3)
  const hard = shuffleR(BANK.map((q, i) => i).filter((i) => BANK[i].level === 3), r).slice(0, DIAMOND.length);
  for (const t of topics) byT[t] = byT[t].filter((i) => !hard.includes(i));
  const out = []; let k = 0;
  while (out.length < GATES - hard.length && topics.some((t) => byT[t].length)) { const t = topics[k++ % topics.length]; if (byT[t].length) out.push(byT[t].shift()); }
  DIAMOND.forEach((g, j) => { if (hard[j] != null) out.splice(g - 1, 0, -1 - hard[j]); });
  return out.map((i) => { const dia = i < 0, q = BANK[dia ? -1 - i : i], ord = shuffleR([0, 1, 2, 3], r); return { ...q, dia, opts: ord.map((j) => q.options[j]), ans: ord.indexOf(q.answer) }; });
}

/* ---------- bảng xếp hạng tổng (Netlify) ---------- */
let board = [];
async function loadBoard(body) {
  try {
    const r = await fetch(API, body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : { cache: "no-store" });
    const d = await r.json();
    if (r.status === 409 && body) { await loadBoard({ action: "join", id: me.id, name: me.name }); return loadBoard(body); }
    if (d.board) board = d.board;
  } catch (e) {}
  renderLobby();
}
setInterval(() => { if (screen === "s-lobby" && document.visibilityState === "visible") loadBoard(); }, 15000);

/* ---------- đăng nhập, phòng chờ ---------- */
$("nm").value = me.name;
$("f-login").addEventListener("submit", (e) => {
  e.preventDefault();
  const n = $("nm").value.replace(/[<>]/g, "").replace(/\s+/g, " ").trim();
  if (n.length < 2) { $("login-err").textContent = "Nhập tên từ 2 ký tự."; return; }
  unlock(); me.name = n; LS.sg_name = n; $("login-err").textContent = "";
  enterLobby(); loadBoard({ action: "join", id: me.id, name: me.name });
});
$("rename").addEventListener("click", (e) => { e.preventDefault(); show("s-login"); $("nm").focus(); });
$("tolobby").addEventListener("click", () => { stopRace(); enterLobby(); });

/* ---------- phòng chờ: người chơi bấm Sẵn sàng, admin bấm Bắt đầu ---------- */
let isReady = false, enteredRace = "";
const ADMIN_HASH = "306ded2c773cf7a3a49c971cf3c4ac9c42547f17bb42f73842ce1f4d1650be0f"; // sha256("solera:" + mã admin)
let isAdmin = LS.sg_admin_ok === ADMIN_HASH;
(async () => {
  const code = new URLSearchParams(location.search).get("admin");
  if (!code || !crypto.subtle) return;
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("solera:" + code.trim()));
  const hex = [...new Uint8Array(buf)].map((x) => x.toString(16).padStart(2, "0")).join("");
  if (hex === ADMIN_HASH) { isAdmin = true; LS.sg_admin_ok = hex; history.replaceState(null, "", location.pathname + location.hash); if (screen === "s-lobby") { pushPresence(); renderLobby(); } }
})();
const START_DELAY = 6000;
function pushPresence(status) { net && net.setPresence({ n: me.name, rd: isReady, ad: isAdmin ? 1 : 0, s: status || (screen === "game" ? "run" : screen === "s-result" ? "done" : "lobby") }); }
function enterLobby() {
  isReady = false; show("s-lobby");
  $("me-nm").textContent = me.name; const a = $("me-av"); a.textContent = initials(me.name); a.style.background = colorOf(me.name);
  pushPresence("lobby"); renderLobby(); loadBoard();
  startMusic("lobby"); syncSnd();
}
setInterval(() => { if (me.name && screen !== "s-login") pushPresence(); }, 20000);

$("ready").addEventListener("click", async () => {
  unlock();
  await bankReady;
  if (BANK.length < GATES) { alert("Chưa tải được bộ câu hỏi, vui lòng tải lại trang."); return; }
  isReady = !isReady; pushPresence("lobby"); renderLobby();
});
let admArm = 0;
$("adm-go").addEventListener("click", async () => {
  unlock();
  const list = lobbyList(), ready = list.filter((p) => p.rd && p.s === "lobby");
  if (!ready.length) return;
  const waiting = list.filter((p) => !p.rd && p.s === "lobby" && p.id !== me.id).length;
  if (waiting && admArm < Date.now()) { admArm = Date.now() + 5000; renderLobby(); return; } // còn người chưa sẵn sàng: bấm lần nữa để xác nhận
  admArm = 0;
  const now = net.now(), ids = {};
  ready.forEach((p) => (ids[p.id] = 1));
  $("adm-go").disabled = true;
  try { await net.setRace({ id: "r" + now.toString(36) + Math.random().toString(36).slice(2, 6), seed: (Math.random() * 2 ** 31) | 0, at: now + START_DELAY, ids, by: me.name }); }
  catch (e) { alert("Không kết nối được máy chủ, thử lại sau."); }
  $("adm-go").disabled = false; renderLobby();
});

function lobbyList() { return Object.entries(presence).map(([id, p]) => ({ id, ...p })); }
function renderLobby() {
  if (!net) return;
  const now = net.now(), list = lobbyList();
  const live = race && race.ids && now < race.at + 1000 * 60 * 8 && list.some((p) => race.ids[p.id] && p.s === "run");
  $("on-count").textContent = list.length ? list.length + " người" : "";
  $("plist").innerHTML = list.length ? list.sort((a, b) => (b.ad || 0) - (a.ad || 0) || (a.n || "").localeCompare(b.n || "", "vi")).map((p) => {
    const tag = p.s === "run" ? `<span class="tag run">Đang chạy</span>` : p.s === "done" ? `<span class="tag">Về đích</span>` : p.rd ? `<span class="tag done">Sẵn sàng</span>` : `<span class="tag">Đang chờ</span>`;
    return `<li><span class="av" style="width:28px;height:28px;font-size:12px;background:${colorOf(p.n || "?")}">${esc(initials(p.n || "?"))}</span><span class="nm">${esc(p.n || "")}${p.ad ? " 👑" : ""}${p.id === me.id ? " (bạn)" : ""}</span>${tag}</li>`;
  }).join("") : `<li class="empty">Chưa có ai, rủ đồng đội vào nhé.</li>`;
  $("board").innerHTML = board.length ? board.slice(0, 20).map((r, i) => `<tr class="${r.id === me.id ? "mine" : ""}"><td>${i < 3 ? ["🥇", "🥈", "🥉"][i] : i + 1}</td><td>${esc(r.name)}</td><td class="c">${r.correct}/${r.total}</td><td class="t">${fmt(r.time)}</td></tr>`).join("") : `<tr><td class="empty" colspan="4">Chưa có ai về đích.</td></tr>`;
  const inLobby = list.filter((p) => p.s === "lobby"), nReady = inLobby.filter((p) => p.rd).length;
  const btn = $("ready"), cd = $("cd");
  btn.textContent = isReady ? "Đã sẵn sàng ✓ (bấm để huỷ)" : "Sẵn sàng"; btn.classList.toggle("navy", isReady);
  cd.innerHTML = live ? `Cuộc đua đang diễn ra. Bạn sẽ vào lượt sau khi admin bắt đầu.<br><b>${nReady}/${inLobby.length}</b> người trong phòng đã sẵn sàng`
    : `<b>${nReady}/${inLobby.length}</b> người đã sẵn sàng · chờ admin bắt đầu cuộc đua`;
  // bảng điều khiển admin
  $("adm").hidden = !isAdmin;
  if (isAdmin) {
    const go = $("adm-go"), waiting = inLobby.filter((p) => !p.rd && p.id !== me.id).length;
    $("adm-st").innerHTML = `<b>${nReady}</b> sẵn sàng · <b>${waiting}</b> chưa sẵn sàng${live ? " · đang có lượt chạy" : ""}`;
    go.disabled = !nReady;
    go.textContent = !nReady ? "Chờ người chơi bấm Sẵn sàng" : admArm > Date.now() ? `Còn ${waiting} người chưa sẵn sàng. Bấm lần nữa để vẫn bắt đầu` : `🏁 Bắt đầu cuộc đua · ${nReady} người`;
  }
}
setInterval(() => {
  if (screen !== "s-lobby" || !net) return;
  renderLobby();
  // admin mở lượt có tên mình: vào đường chạy, đếm ngược tới giờ xuất phát
  if (race && race.ids && race.ids[me.id] && race.id !== enteredRace && net.now() < race.at + 5000) { enteredRace = race.id; startRace(race); }
}, 250);

/* =================== 3D =================== */
let R = null; // renderer + scene
function initThree() {
  if (R) return R;
  const stage = $("stage");
  const renderer = new THREE.WebGLRenderer({ antialias: (devicePixelRatio || 1) < 2, powerPreference: "high-performance" });
  renderer.setPixelRatio(Math.min(2, devicePixelRatio || 1));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  stage.appendChild(renderer.domElement);
  const scene = new THREE.Scene();
  scene.background = new THREE.Color("#a9d2ee");
  scene.fog = new THREE.Fog("#a9d2ee", 60, 190);
  const camera = new THREE.PerspectiveCamera(62, 1, 0.1, 400);
  scene.add(new THREE.HemisphereLight("#ffffff", "#5d7a4f", 1.6));
  const sun = new THREE.DirectionalLight("#fff4e0", 1.6); sun.position.set(-20, 40, -10); scene.add(sun);
  R = { renderer, scene, camera, world: null };
  const resize = () => { const w = stage.clientWidth, h = stage.clientHeight; renderer.setSize(w, h, false); camera.aspect = w / h; camera.fov = w / h < 0.7 ? 70 : 58; camera.updateProjectionMatrix(); };
  addEventListener("resize", resize); R.resize = resize;
  return R;
}

function canvasTex(w, h, draw, repeat) {
  const c = document.createElement("canvas"); c.width = w; c.height = h; draw(c.getContext("2d"), w, h);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
  if (repeat) { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(repeat[0], repeat[1]); }
  return t;
}
function label(text, bg) {
  // bảng tên luôn đọc được: kích thước cố định trên màn hình, không bị nhỏ đi khi ở xa
  const tex = canvasTex(512, 112, (g, w, h) => {
    g.font = "800 54px 'Be Vietnam Pro',sans-serif"; const tw = Math.min(w - 8, g.measureText(text).width + 52);
    g.fillStyle = bg; g.beginPath(); g.roundRect((w - tw) / 2, 10, tw, 78, 39); g.fill();
    g.lineWidth = 5; g.strokeStyle = "#fff"; g.stroke();
    g.beginPath(); g.moveTo(w / 2 - 14, 86); g.lineTo(w / 2 + 14, 86); g.lineTo(w / 2, 106); g.closePath(); g.fillStyle = bg; g.fill();
    g.fillStyle = "#fff"; g.textAlign = "center"; g.textBaseline = "middle"; g.fillText(text, w / 2, 50, w - 60);
  });
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true, sizeAttenuation: false }));
  sp.scale.set(0.25, 0.055, 1); sp.center.set(0.5, 0); sp.renderOrder = 10; return sp;
}

// bong bóng thoại trên đầu, nằm ngay trên bảng tên
function bubble(text) {
  const words = text.split(" "), lines = [""];
  for (const w of words) { const t = (lines[lines.length - 1] + " " + w).trim(); if (t.length > 22 && lines[lines.length - 1]) lines.push(w); else lines[lines.length - 1] = t; }
  const H = 60 + lines.length * 56;
  const tex = canvasTex(560, H, (g, w, h) => {
    g.fillStyle = "#fff"; g.strokeStyle = "#071d38"; g.lineWidth = 6;
    g.beginPath(); g.roundRect(6, 6, w - 12, h - 34, 30); g.fill(); g.stroke();
    g.beginPath(); g.moveTo(w / 2 - 18, h - 31); g.lineTo(w / 2, h - 6); g.lineTo(w / 2 + 18, h - 31); g.fill(); g.stroke();
    g.fillRect(w / 2 - 15, h - 36, 30, 8);
    g.fillStyle = "#071d38"; g.font = "800 46px 'Be Vietnam Pro',sans-serif"; g.textAlign = "center"; g.textBaseline = "middle";
    lines.forEach((l, i) => g.fillText(l, w / 2, 6 + (h - 34) / 2 + (i - (lines.length - 1) / 2) * 54, w - 40));
  });
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true, sizeAttenuation: false }));
  const sh = 0.28 * H / 560; sp.scale.set(0.28, sh, 1); sp.center.set(0.5, -(0.06 / sh)); sp.renderOrder = 11; return sp;
}
function showBubble(mesh, text, ms = 2800) {
  if (!mesh) return;
  if (mesh.userData.bub) { mesh.remove(mesh.userData.bub); mesh.userData.bub.material.map.dispose(); mesh.userData.bub.material.dispose(); }
  const b = bubble(text); b.position.y = 2.45; mesh.add(b); mesh.userData.bub = b; mesh.userData.bubUntil = performance.now() + ms;
}
function tickBubble(mesh) {
  const u = mesh?.userData; if (u?.bub && performance.now() > u.bubUntil) { mesh.remove(u.bub); u.bub.material.map.dispose(); u.bub.material.dispose(); u.bub = null; }
}
// nói một câu: hiện bong bóng trên đầu mình, đọc to, và gửi cho mọi người cùng thấy
function speak(idx) {
  if (!G) return;
  G.sayIdx = idx; G.sayAt = Math.round(net.now()); G.sayM = (G.sayN = (G.sayN || 0) + 1) % 2; // nam nữ xen kẽ
  showBubble(G.mesh, LINES[idx]); say(LINES[idx], false, G.sayM === 1); sendState();
}

/* ---- dựng thế giới theo seed của lượt chạy ---- */
function buildWorld(seed) {
  const { scene } = R;
  if (R.world) { scene.remove(R.world.group); R.world.group.traverse((o) => { o.geometry?.dispose(); }); }
  const group = new THREE.Group(); scene.add(group);
  const r = rng(seed), L = RACE + 260;
  const M = (c, o = {}) => new THREE.MeshLambertMaterial({ color: c, ...o });
  // mặt đất
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(400, L), M("#7fae5f")); ground.rotation.x = -Math.PI / 2; ground.position.set(0, -0.05, L / 2 - 80); group.add(ground);
  // đường Long Vân – Long Mỹ: mặt đường có vạch làn
  const roadTex = canvasTex(256, 256, (g, w, h) => {
    g.fillStyle = "#4a525d"; g.fillRect(0, 0, w, h);
    for (let i = 0; i < 900; i++) { g.fillStyle = `rgba(255,255,255,${Math.random() * 0.05})`; g.fillRect(Math.random() * w, Math.random() * h, 2, 2); }
    g.fillStyle = "#f2f2f2"; const lw = w / 3.65;
    for (const x of [w / 2 - lw / 2, w / 2 + lw / 2]) g.fillRect(x - 3, 0, 6, h * 0.5);
    g.fillStyle = "#e9c39a"; g.fillRect(6, 0, 6, h); g.fillRect(w - 12, 0, 6, h);
  }, [1, L / 8]);
  const road = new THREE.Mesh(new THREE.PlaneGeometry(ROAD_HALF * 2, L), new THREE.MeshLambertMaterial({ map: roadTex })); road.rotation.x = -Math.PI / 2; road.position.set(0, 0, L / 2 - 80); group.add(road);
  // vỉa hè
  for (const s of [-1, 1]) { const w = new THREE.Mesh(new THREE.BoxGeometry(5, 0.25, L), M("#d9ccb4")); w.position.set(s * (ROAD_HALF + 2.5), 0.1, L / 2 - 80); group.add(w); }
  // kênh sinh thái bên trái
  const canal = new THREE.Mesh(new THREE.PlaneGeometry(16, L), M("#3f8fb8", { emissive: "#123a55" })); canal.rotation.x = -Math.PI / 2; canal.position.set(-ROAD_HALF - 18, 0.02, L / 2 - 80); group.add(canal);
  // cây xanh hai bên (instanced)
  const N = Math.floor(L / 11) * 2, trunk = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.18, 0.25, 2.2, 6), M("#7a5432"), N), crown = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1.6, 0), M("#3d7d46", { flatShading: true }), N);
  const m4 = new THREE.Matrix4(); let k = 0;
  for (let z = -60; z < L - 80; z += 11) for (const s of [-1, 1]) { const x = s * (ROAD_HALF + 4 + r() * 1.2), sc = 0.8 + r() * 0.5; m4.makeScale(1, sc, 1).setPosition(x, 1.1 * sc, z); trunk.setMatrixAt(k, m4); m4.makeScale(sc, sc, sc).setPosition(x, 2.8 * sc, z); crown.setMatrixAt(k, m4); k++; }
  trunk.count = crown.count = k; group.add(trunk, crown);
  // dãy shophouse Solera 4 tầng + tum bên phải (đầu đường) và nhà phố rải rác dọc đường
  const facade = canvasTex(128, 256, (g, w, h) => {
    g.fillStyle = "#efe5d4"; g.fillRect(0, 0, w, h);
    for (let f = 0; f < 4; f++) { const y = h - (f + 1) * (h / 4.6); g.fillStyle = f === 0 ? "#2b3c52" : "#45607d"; g.fillRect(14, y + 8, w - 28, h / 4.6 - 18); g.fillStyle = "#c4874c"; g.fillRect(8, y + h / 4.6 - 8, w - 16, 5); }
    g.fillStyle = "#d9c7a8"; g.fillRect(0, 0, w, 14);
  });
  const houseMat = new THREE.MeshLambertMaterial({ map: facade }), roofMat = M("#8b5a3c"), houseGeo = new THREE.BoxGeometry(5, 18, 11), tumGeo = new THREE.BoxGeometry(5, 3, 6);
  const addHouse = (x, z, face) => { const h = new THREE.Mesh(houseGeo, [M("#e5d8c2"), M("#e5d8c2"), roofMat, roofMat, houseMat, houseMat]); h.position.set(x, 9, z); h.rotation.y = face; group.add(h); const t = new THREE.Mesh(tumGeo, M("#efe5d4")); t.position.set(x, 19.5, z); group.add(t); };
  for (let i = 0; i < 16; i++) addHouse(ROAD_HALF + 13, -40 + i * 5.2, -Math.PI / 2);
  for (let z = 140; z < RACE; z += 70 + r() * 90) { const n = 2 + ((r() * 5) | 0); for (let i = 0; i < n; i++) addHouse(ROAD_HALF + 13 + r() * 2, z + i * 5.2, -Math.PI / 2); }
  // núi Suối Tràu xa xa
  for (let i = 0; i < 9; i++) { const m = new THREE.Mesh(new THREE.ConeGeometry(30 + r() * 30, 35 + r() * 30, 7), M("#6f9a7c", { flatShading: true })); m.position.set(-90 - r() * 60, 10, i * 260 + r() * 100); group.add(m); }
  // biển chào xuất phát + cổng trạm + đích
  const arch = (z, text, color) => {
    const g = new THREE.Group();
    for (const s of [-1, 1]) { const p = new THREE.Mesh(new THREE.BoxGeometry(0.5, 8, 0.5), M("#0b2a4f")); p.position.set(s * (ROAD_HALF + 0.3), 4, 0); g.add(p); }
    const tex = canvasTex(512, 80, (c, w, h) => { c.fillStyle = color; c.fillRect(0, 0, w, h); c.fillStyle = "#fff"; c.font = "800 44px 'Be Vietnam Pro',sans-serif"; c.textAlign = "center"; c.textBaseline = "middle"; c.fillText(text, w / 2, h / 2 + 2, w - 20); });
    const b = new THREE.Mesh(new THREE.BoxGeometry(ROAD_HALF * 2 + 1, 1.3, 0.3), [M(color), M(color), M(color), M(color), new THREE.MeshLambertMaterial({ map: tex }), new THREE.MeshLambertMaterial({ map: tex })]);
    b.position.y = 7.6; g.add(b); g.position.z = z; group.add(g);
  };
  arch(0, "XUẤT PHÁT · SOLERA QUY NHƠN", "#0b2a4f");
  for (let i = 1; i <= GATES; i++) DIAMOND.includes(i) ? arch(i * GATE_GAP, "💎 TRẠM " + i + " · KIM CƯƠNG", "#1aa3c9") : arch(i * GATE_GAP, "TRẠM " + i + " · CÂU HỎI", "#c4874c");
  arch(RACE, "VỀ ĐÍCH 🏁", "#2f8f5b");
  // chướng ngại vật xác định theo seed: mọi người thấy giống nhau
  const obs = [];
  const nearGate = (z) => { const g = z / GATE_GAP; return Math.abs(g - Math.round(g)) * GATE_GAP < 14; };
  const carGeo = new THREE.BoxGeometry(1.9, 1.1, 4.2), cabGeo = new THREE.BoxGeometry(1.7, 0.8, 2.2), wheelGeo = new THREE.CylinderGeometry(0.38, 0.38, 0.3, 10);
  const carCols = ["#c0473a", "#1f6fa3", "#e8b33c", "#f4f4f4", "#2f8f5b", "#333a44"];
  const mudGeo = new THREE.CylinderGeometry(1, 1, 0.08, 18), mudMat = M("#6b4a2b"), mudMat2 = M("#7f5a36");
  const boltShape = new THREE.Shape(); [[0.2, 1], [-0.5, -0.1], [-0.05, -0.1], [-0.25, -1], [0.5, 0.2], [0.05, 0.2]].forEach(([x, y], i) => (i ? boltShape.lineTo(x, y) : boltShape.moveTo(x, y)));
  const boltGeo = new THREE.ExtrudeGeometry(boltShape, { depth: 0.18, bevelEnabled: false }), boltMat = new THREE.MeshLambertMaterial({ color: "#ffd54a", emissive: "#d99a00" });
  // mẫu hàng rào trắng đỏ cao khoảng 0,9 m
  const fence = new THREE.Group(), red = M("#c0473a"), white = M("#f4f4f4");
  for (const px of [-1.45, 1.45]) { const p = new THREE.Mesh(new THREE.BoxGeometry(0.14, 1.0, 0.14), white); p.position.set(px, 0.5, 0); fence.add(p); const foot = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.08, 0.7), white); foot.position.set(px, 0.04, 0); fence.add(foot); }
  for (const [py, mat] of [[0.88, red], [0.55, white]]) { const b = new THREE.Mesh(new THREE.BoxGeometry(3.1, 0.2, 0.08), mat); b.position.set(0, py, 0); fence.add(b); }
  for (let z = 45; z < RACE - 20;) {
    z += 13 + r() * 15; if (nearGate(z)) continue;
    const t = r(), lanes = shuffleR([0, 1, 2], r);
    if (t < 0.5) {
      const x = LANES[lanes[0]], g = new THREE.Group(), a = new THREE.Mesh(mudGeo, mudMat); a.scale.set(1.6, 1, 2.3); g.add(a); const b = new THREE.Mesh(mudGeo, mudMat2); b.scale.set(0.8, 1.4, 1); b.position.set(-0.4, 0.02, -0.4); g.add(b);
      g.position.set(x, 0.03, z); group.add(g); obs.push({ type: "mud", z, x, mesh: g });
      if (r() < 0.4) { const x2 = LANES[lanes[1]], g2 = g.clone(); g2.position.x = x2; group.add(g2); obs.push({ type: "mud", z: z + 2, x: x2, mesh: g2 }); }
    } else if (t < 0.88) { // hàng rào: phải nhảy qua
      const n = r() < 0.35 ? 3 : r() < 0.6 ? 2 : 1, cover = lanes.slice(0, n).sort();
      for (const li of cover) { const f = fence.clone(); f.position.set(LANES[li], 0, z); group.add(f); obs.push({ type: "fence", z, x: LANES[li], mesh: f }); }
    }
    if (r() < 0.22) { const x = LANES[lanes[2]], m = new THREE.Mesh(boltGeo, boltMat); m.position.set(x, 1.3, z + 4); m.scale.setScalar(1.1); group.add(m); obs.push({ type: "bolt", z: z + 4, x, mesh: m }); }
  }
  // ô tô chạy dọc theo làn: xe ngược chiều lao tới và xe cùng chiều chạy chậm; vị trí tính theo giờ chung nên ai cũng thấy giống nhau
  const cars = [];
  for (let i = 0; i < 34; i++) {
    const g = new THREE.Group(), col = carCols[(r() * carCols.length) | 0];
    const body = new THREE.Mesh(carGeo, M(col)); body.position.y = 0.75; g.add(body);
    const cab = new THREE.Mesh(cabGeo, M("#1d2733")); cab.position.set(0, 1.55, -0.3); g.add(cab);
    for (const [wx, wz] of [[-0.95, 1.3], [0.95, 1.3], [-0.95, -1.3], [0.95, -1.3]]) { const w = new THREE.Mesh(wheelGeo, M("#111")); w.rotation.z = Math.PI / 2; w.position.set(wx, 0.38, wz); g.add(w); }
    const lamp = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.2, 0.05), new THREE.MeshBasicMaterial({ color: "#fff3b0" })); lamp.position.set(0, 0.8, 2.12); g.add(lamp);
    const on = r() < 0.6, v = on ? -(6 + r() * 5) : 3 + r() * 3;
    g.rotation.y = on ? Math.PI : 0; group.add(g);
    cars.push({ type: "car", mesh: g, x: LANES[(r() * 3) | 0], v, z0: 150 + r() * (RACE + 200), z: 0 });
  }
  R.world = { group, obs, cars };
}

/* ---- nhân vật chạy ---- */
function makeRunner(name, color, mine) {
  const g = new THREE.Group(), M = (c) => new THREE.MeshLambertMaterial({ color: c });
  const shirt = M(color), skin = M("#f1c9a5"), dark = M("#1b2b44");
  const torso = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.8, 0.36), shirt); torso.position.y = 1.35; g.add(torso);
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.26, 14, 10), skin); head.position.y = 2.0; g.add(head);
  const cap = new THREE.Mesh(new THREE.SphereGeometry(0.27, 14, 8, 0, Math.PI * 2, 0, Math.PI / 2), dark); cap.position.y = 2.04; g.add(cap);
  const limb = (w, h, mat, x, y) => { const pivot = new THREE.Group(); pivot.position.set(x, y, 0); const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, w), mat); m.position.y = -h / 2; pivot.add(m); g.add(pivot); return pivot; };
  const legL = limb(0.22, 0.95, dark, -0.17, 0.95), legR = limb(0.22, 0.95, dark, 0.17, 0.95), armL = limb(0.16, 0.7, shirt, -0.42, 1.7), armR = limb(0.16, 0.7, shirt, 0.42, 1.7);
  const shadow = new THREE.Mesh(new THREE.CircleGeometry(0.55, 16), new THREE.MeshBasicMaterial({ color: "#000", transparent: true, opacity: 0.25 })); shadow.rotation.x = -Math.PI / 2; shadow.position.y = 0.02; g.add(shadow);
  const l = label(mine ? "Bạn · " + name : name, color); l.position.y = 2.45; g.add(l);
  if (mine) { const ring = new THREE.Mesh(new THREE.RingGeometry(0.6, 0.75, 24), new THREE.MeshBasicMaterial({ color: "#e9c39a" })); ring.rotation.x = -Math.PI / 2; ring.position.y = 0.03; g.add(ring); }
  // đôi cánh thiên thần (hiện khi trả lời đúng câu Kim Cương)
  const wings = new THREE.Group(); wings.position.set(0, 1.55, -0.2); wings.visible = false; g.add(wings);
  const sh = new THREE.Shape(); sh.moveTo(0, 0); sh.bezierCurveTo(0.5, 0.9, 1.3, 1.1, 1.9, 0.9); sh.bezierCurveTo(1.6, 0.6, 1.7, 0.4, 1.5, 0.2); sh.bezierCurveTo(1.3, 0.05, 1.25, -0.15, 1.0, -0.3); sh.bezierCurveTo(0.7, -0.35, 0.5, -0.5, 0.25, -0.55); sh.lineTo(0, 0);
  const wGeo = new THREE.ShapeGeometry(sh), wMat = new THREE.MeshBasicMaterial({ color: "#ffffff", side: THREE.DoubleSide, transparent: true, opacity: 0.95 });
  const wEdge = new THREE.MeshBasicMaterial({ color: "#ffe6a3", side: THREE.DoubleSide });
  const wingL = new THREE.Group(), wingR = new THREE.Group();
  for (const [w, sx] of [[wingL, -1], [wingR, 1]]) {
    const m = new THREE.Mesh(wGeo, wMat); m.scale.set(sx, 1, 1); w.add(m);
    const glow = new THREE.Mesh(wGeo, wEdge); glow.scale.set(sx * 1.06, 1.06, 1); glow.position.z = 0.01; w.add(glow);
    wings.add(w);
  }
  const halo = new THREE.Mesh(new THREE.TorusGeometry(0.22, 0.04, 8, 24), new THREE.MeshBasicMaterial({ color: "#ffd54a" })); halo.rotation.x = Math.PI / 2; halo.position.set(0, 0.85, 0.2); wings.add(halo);
  g.userData = { legL, legR, armL, armR, torso, phase: 0, wings, wingL, wingR };
  return g;
}
function animateRunner(g, speed, dt, down) {
  const u = g.userData; u.phase += speed * dt * 0.9;
  const s = Math.sin(u.phase) * Math.min(1, speed / 8) * 0.9;
  u.legL.rotation.x = s; u.legR.rotation.x = -s; u.armL.rotation.x = -s * 0.8; u.armR.rotation.x = s * 0.8;
  if (u.wings.visible) { const f = Math.sin(performance.now() / 70) * 0.55; u.wingL.rotation.y = 0.35 + f; u.wingR.rotation.y = -0.35 - f; }
  g.rotation.z = down ? Math.sin(performance.now() / 40) * 0.25 : 0;
  g.position.y = down ? 0 : Math.abs(Math.cos(u.phase)) * 0.08 * Math.min(1, speed / 8);
}

/* ---- khói xì dầu ---- */
const puffs = [];
let puffGeo, puffMat;
function puff(x, y, z) {
  if (!R) return;
  puffGeo ||= new THREE.SphereGeometry(0.35, 8, 6);
  let p = puffs.find((q) => !q.alive);
  if (!p) { if (puffs.length > 90) return; p = { mesh: new THREE.Mesh(puffGeo, new THREE.MeshBasicMaterial({ color: "#2b2b2b", transparent: true, opacity: 0.7, depthWrite: false })) }; puffs.push(p); R.scene.add(p.mesh); }
  p.alive = true; p.age = 0; const side = Math.random() < 0.5 ? -1 : 1; p.vx = side * (0.8 + Math.random() * 0.8); p.vy = 1.6 + Math.random(); p.vz = -0.4 - Math.random() * 0.5;
  p.mesh.position.set(x + side * 0.35, y, z - 0.3); p.mesh.visible = true;
}
function tickPuffs(dt) {
  for (const p of puffs) {
    if (!p.alive) continue;
    p.age += dt; if (p.age > 1.6) { p.alive = false; p.mesh.visible = false; continue; }
    p.mesh.position.x += p.vx * dt; p.mesh.position.y += p.vy * dt; p.mesh.position.z += p.vz * dt;
    p.mesh.scale.setScalar(0.45 + p.age * 0.9); p.mesh.material.opacity = 0.55 * (1 - p.age / 1.6);
  }
}

/* =================== LƯỢT CHẠY =================== */
let G = null, raf = 0;
const others = {}; // id -> {name, buf:[{t,x,z,s}], mesh, last}
function stopRace() { stopMusic(); for (const p of puffs) { p.alive = false; p.mesh.visible = false; } cancelAnimationFrame(raf); raf = 0; if (G) { clearInterval(G.sendIv); clearInterval(G.qIv); } G = null; myRace = null; $("qm").classList.remove("on"); for (const id in others) removeOther(id); }
function removeOther(id) { const o = others[id]; if (o?.mesh) R.scene.remove(o.mesh); delete others[id]; }

function onState(id, st) {
  if (id === me.id) return;
  if (!st) { if (others[id]) removeOther(id); return; }
  if (!G || st.r !== G.race.id) { if (others[id]) removeOther(id); others[id] = { name: st.n, buf: [], mesh: null, fin: st.ft, stat: st.s, race: st.r }; others[id].buf.push({ t: st.t, x: st.x, z: st.z, s: st.s, v: st.v }); return; }
  let o = others[id];
  if (!o || o.race !== st.r) { if (o) removeOther(id); o = others[id] = { name: st.n, buf: [], mesh: null, race: st.r }; }
  o.name = st.n; o.fin = st.ft; o.stat = st.s; o.ok = st.ok;
  if (!o.mesh && R) { o.mesh = makeRunner(st.n, colorOf(st.n), false); R.scene.add(o.mesh); }
  if (st.sa && st.sa !== o.sayAt) {
    const fresh = net.now() - st.sa < 3000; o.sayAt = st.sa;
    if (fresh && o.mesh && LINES[st.sy]) { showBubble(o.mesh, LINES[st.sy]); if (G && Math.abs((o.buf[o.buf.length - 1]?.z ?? -1e9) - G.z) < 30) say(LINES[st.sy], true, st.sm === 1); }
  }
  o.wg = st.wg; o.ol = st.ol;
  o.buf.push({ t: st.t, x: st.x, z: st.z, s: st.s, v: st.v, y: st.y || 0, fl: st.fl || 0 }); if (o.buf.length > 8) o.buf.shift();
  if (screen === "s-result") renderRaceTable();
}
function sampleOther(o, t) {
  const b = o.buf; if (!b.length) return null;
  if (t <= b[0].t) return b[0];
  for (let i = b.length - 1; i > 0; i--) if (b[i - 1].t <= t) {
    const a = b[i - 1], c = b[i]; if (t >= c.t) { const e = Math.min(0.5, (t - c.t) / 1000); return { ...c, z: c.s === "run" ? c.z + (c.v || 0) * e : c.z }; }
    const k = (t - a.t) / (c.t - a.t || 1); return { t, x: a.x + (c.x - a.x) * k, z: a.z + (c.z - a.z) * k, y: (a.y || 0) + ((c.y || 0) - (a.y || 0)) * k, s: c.s, v: c.v, fl: c.fl };
  }
  return b[b.length - 1];
}

async function startRace(r) {
  if (G && G.race.id === r.id) return;
  stopRace(); myRace = r;
  initThree(); show("game"); R.resize(); buildWorld(r.seed);
  const mesh = makeRunner(me.name, colorOf(me.name), true); R.scene.add(mesh);
  const startLane = (me.id.charCodeAt(0) + me.id.charCodeAt(1)) % 3;
  G = { race: r, z: 0, x: LANES[startLane], lane: startLane, t: 0, mesh, effects: [], stumble: 0, push: 0, gate: 0, qs: pickQuestions(r.seed), answers: [], state: "count", finishT: 0, jy: 0, jv: 0, flip: 0, bumpCd: {}, hitSet: new Set(), lastFrame: performance.now() };
  for (const id in others) if (others[id].race === r.id && !others[id].mesh) { others[id].mesh = makeRunner(others[id].name, colorOf(others[id].name), false); R.scene.add(others[id].mesh); }
  isReady = false; pushPresence("run"); G.beep = 0; startMusic("race"); setIntensity(0); syncSnd();
  G.sendIv = setInterval(sendState, 1000 / SEND_HZ); sendState();
  $("qm").classList.remove("on"); $("wait").classList.remove("on"); hud();
  raf = requestAnimationFrame(loop);
}
function sendState() {
  if (!G || !net) return;
  const s = G.state === "count" ? "run" : G.state;
  net.sendState({ r: G.race.id, n: me.name, x: +G.x.toFixed(2), z: +G.z.toFixed(1), y: +G.jy.toFixed(2), fl: G.flip > 0 ? 1 : 0, v: +curSpeed().toFixed(1), s: G.stumble > 0 ? "fall" : s, t: Math.round(net.now()), ft: G.finishT ? +G.finishT.toFixed(1) : 0, wg: G.fly ? 1 : 0, ol: G.oilUntil > G.t ? 1 : 0, sy: G.sayIdx || 0, sa: G.sayAt || 0, sm: G.sayM || 0, ok: G.answers.filter((a) => a.ok).length });
}
function toast(msg) { const t = $("toast"); t.textContent = msg; t.classList.add("on"); clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.remove("on"), 1500); }
function flash(a = 0.7) { const f = $("flash"); f.style.transition = "none"; f.style.opacity = a; requestAnimationFrame(() => { f.style.transition = "opacity .45s"; f.style.opacity = 0; }); }
function buzz(ms) { try { navigator.vibrate && navigator.vibrate(ms); } catch (e) {} }
function addEffect(kind, mul, dur) { G.effects = G.effects.filter((e) => e.kind !== kind); G.effects.push({ kind, mul, until: G.t + dur }); }
function curSpeed() { if (!G || G.state !== "run") return 0; let m = 1; for (const e of G.effects) m *= e.mul; if (G.stumble > 0) m *= 0.2; if (G.oilUntil > G.t) m = 0; return BASE * m; }
function jump() { if (!G || G.state !== "run" || G.jy > 0 || G.stumble > 0) return; G.jv = 8.2; G.jy = 0.001; sfx("jump"); }
function move(d) { if (!G || G.state !== "run") return; G.lane = Math.max(0, Math.min(2, G.lane + d)); }
addEventListener("keydown", (e) => { if (screen !== "game") return; if (e.key === "ArrowUp" || e.key === " " || e.key === "w") { jump(); e.preventDefault(); } if (e.key === "ArrowLeft" || e.key === "a") { move(-1); e.preventDefault(); } if (e.key === "ArrowRight" || e.key === "d") { move(1); e.preventDefault(); } });
$("bl").addEventListener("pointerdown", (e) => { e.preventDefault(); move(-1); });
$("br").addEventListener("pointerdown", (e) => { e.preventDefault(); move(1); });
$("bj").addEventListener("pointerdown", (e) => { e.preventDefault(); jump(); });
function syncSnd() {
  const m = isMuted(), on = isRunning();
  $("snd").textContent = m ? "🔇" : "🔊"; $("snd").setAttribute("aria-label", m ? "Bật tiếng" : "Tắt tiếng");
  const b = $("snd2"); b.textContent = m ? "🔇 Đang tắt tiếng" : on ? "🔊 Nhạc: bật" : "🔈 Chạm để bật nhạc"; b.classList.toggle("pulse", !m && !on);
}
function toggleSnd(e) {
  e.preventDefault(); e.stopPropagation();
  const wasOn = isRunning(); unlock();
  if (!wasOn && isMuted()) setMuted(false); else if (wasOn) setMuted(!isMuted());
  startMusic(screen === "game" ? "race" : "lobby");
  setTimeout(syncSnd, 120); syncSnd();
}
$("snd").addEventListener("pointerdown", toggleSnd);
$("snd2").addEventListener("pointerdown", toggleSnd);
syncSnd();
// trình duyệt chỉ cho phát tiếng sau cú chạm đầu tiên: chạm bất kỳ đâu là nhạc chạy
const wake = () => { unlock(); startMusic(screen === "game" ? "race" : "lobby"); setTimeout(syncSnd, 120); };
addEventListener("pointerdown", wake, { capture: true });
addEventListener("keydown", wake, { capture: true });
let sx = null;
let sy = 0;
$("stage").addEventListener("pointerdown", (e) => { sx = e.clientX; sy = e.clientY; });
$("stage").addEventListener("pointerup", (e) => { if (sx == null) return; const dx = e.clientX - sx, dy = e.clientY - sy; if (dy < -30 && Math.abs(dy) > Math.abs(dx)) jump(); else if (Math.abs(dx) > 30) move(dx > 0 ? 1 : -1); else move(e.clientX < innerWidth / 2 ? -1 : 1); sx = null; });

function loop(now) {
  raf = requestAnimationFrame(loop);
  const dt = Math.min(0.25, (now - G.lastFrame) / 1000); G.lastFrame = now;
  const srv = net.now();
  if (G.state !== "count") G.t = Math.max(0, (srv - G.race.at) / 1000); // đồng hồ chung theo giờ máy chủ
  if (G.state === "count") {
    const left = (G.race.at - srv) / 1000;
    $("count").textContent = left > 0 ? Math.ceil(left) : "";
    if (left > 0 && Math.ceil(left) !== G.beep) { G.beep = Math.ceil(left); sfx("beep"); }
    if (left <= 0) { G.state = "run"; sfx("go"); $("count").textContent = "CHẠY!"; setTimeout(() => { if ($("count").textContent === "CHẠY!") $("count").textContent = ""; }, 700); }
  } else if (G.state === "run") { for (let left = dt; left > 0; left -= 0.04) update(Math.min(0.04, left)); hud(); }
  render(dt, srv);
}
function update(dt) {
  if (G.state !== "run") return;
  G.effects = G.effects.filter((e) => e.until > G.t);
  if (G.stumble > 0) G.stumble -= dt;
  if (G.fly) { // bay bằng cánh thiên thần, vượt qua trạm kế tiếp
    const f = G.fly; f.t += dt; const k = Math.min(1, f.t / f.dur), e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
    G.z = f.from + (f.to - f.from) * e; G.jy = Math.sin(Math.PI * k) * 7; G.x += (0 - G.x) * Math.min(1, dt * 2);
    if (k >= 1) { G.fly = null; G.jy = 0; G.jv = 0; G.safe = G.t + 1.2; G.mesh.userData.wings.visible = false; sendState(); }
    return;
  }
  if (G.oilUntil > G.t && (G.puffT = (G.puffT || 0) - dt) <= 0) { G.puffT = 0.12; puff(G.x, 1.0, G.z); }
  const v = curSpeed(); if (!(G.back > 0)) G.z += v * dt;
  if (G.back > 0) { const d = Math.min(G.back, 40 * dt); G.back -= d; G.z = Math.max(0, G.z - d); }
  if (G.jy > 0 || G.jv > 0) { G.jv -= 24 * dt; G.jy = Math.max(0, G.jy + G.jv * dt); if (G.jy === 0) G.jv = 0; }
  if (G.flip > 0) G.flip = Math.max(0, G.flip - dt);
  // đổi làn mượt; bị đẩy thì dạt ngang
  G.x += (LANES[G.lane] - G.x) * Math.min(1, dt * 9) + G.push * dt; G.push *= Math.pow(0.02, dt);
  G.x = Math.max(-ROAD_HALF + 0.6, Math.min(ROAD_HALF - 0.6, G.x));
  const raceT = (net.now() - G.race.at) / 1000;
  for (const o of (G.back > 0 ? [] : R.world.obs)) { // đang bị đẩy lùi thì không vấp lại chướng ngại cũ
    if (Math.abs(o.z - G.z) > 3) continue;
    if (o.type === "fence") {
      if (!G.hitSet.has(o) && Math.abs(o.x - G.x) < 1.6 && Math.abs(o.z - G.z) < 0.5) {
        G.hitSet.add(o);
        if (G.jy > 0.85) { if (!G.cleared || G.cleared < G.t - 0.5) { toast("🦘 Nhảy qua rào!"); G.cleared = G.t; } }
        else { G.stumble = 1.6; G.flip = 0.75; G.jy = 0; G.jv = 0; toast("🤸 Vấp rào, té lộn nhào!"); buzz(200); sfx("hit"); speak(3); }
      }
    } else if (!G.hitSet.has(o) && !(o.type === "mud" && G.jy > 0.3) && Math.abs(o.x - G.x) < (o.type === "mud" ? 1.7 : 1.1) && Math.abs(o.z - G.z) < (o.type === "mud" ? 2.2 : 1.2)) {
      G.hitSet.add(o);
      if (o.type === "mud") { addEffect("mud", 0.42, 2.2); toast("🟤 Sa lầy!"); buzz(60); sfx("mud"); }
      else { addEffect("boost", 1.8, 3); flash(0.8); toast("⚡ Sét tăng tốc!"); o.mesh.visible = false; sfx("zap"); }
    }
  }
  if (!(G.safe > G.t)) for (const c of R.world.cars) {
    const cz = carZ(c, raceT);
    if (Math.abs(cz - G.z) < 2.6 && Math.abs(c.x - G.x) < 1.45 && !G.hitSet.has(c)) {
      G.hitSet.add(c); G.stumble = 1.3; G.push = (G.x >= c.x ? 1 : -1) * 7; G.safe = G.t + 1.5;
      toast(c.v < 0 ? "🚗 Bị xe ngược chiều tông! Ngã nhào" : "🚙 Đâm vào đuôi xe! Ngã nhào"); buzz(150); flash(0.3); sfx("hit"); speak(3);
      setTimeout(() => G && G.hitSet.delete(c), 3000);
    }
  }
  // va chạm giữa người chơi
  const srv = net.now() - 180;
  for (const id in others) {
    const o = others[id]; if (o.race !== G.race.id || !o.mesh) continue;
    const p = sampleOther(o, srv); if (!p || p.s === "f" || p.s === "q") continue;
    const dz = p.z - G.z, dx = p.x - G.x;
    if (Math.abs(dz) < 0.9 && Math.abs(dx) < 0.85 && (G.bumpCd[id] || 0) < G.t) {
      G.bumpCd[id] = G.t + 1.5;
      if (dz > 0 && v > (p.v || 0) * 0.9) { G.stumble = 0.7; G.push = -Math.sign(dx || 1) * 4; toast("💥 Tông vào " + o.name + "!"); buzz(90); sfx("hit"); speak(1 + Math.floor(Math.random() * 2)); }
      else { addEffect("mud", 0.7, 0.6); G.push = -Math.sign(dx || 1) * 7; toast("💥 " + o.name + " tông bạn!"); buzz(60); sfx("hit"); speak(0); }
    }
  }
  // trạm câu hỏi
  if (G.gate < GATES && G.z >= (G.gate + 1) * GATE_GAP) { G.z = (G.gate + 1) * GATE_GAP; G.gate++; ask(); }
  if (G.z >= RACE && G.state === "run") finish();
}
function carZ(c, t) { const span = RACE + 450; return ((((c.z0 + c.v * Math.max(0, t)) + 150) % span) + span) % span - 150; }

const camPos = new THREE.Vector3(), camLook = new THREE.Vector3();
function render(dt, srv) {
  const { renderer, scene, camera } = R, raceT = (srv - G.race.at) / 1000;
  for (const o of R.world.obs) {
    if (Math.abs(o.z - G.z) > 200) { o.mesh.visible = false; continue; }
    o.mesh.visible = o.type !== "bolt" || !G.hitSet.has(o);
    if (o.type === "bolt") { o.mesh.rotation.y += dt * 3; o.mesh.position.y = 1.3 + Math.sin(srv / 300 + o.z) * 0.2; }
  }
  for (const c of R.world.cars) { const z = carZ(c, raceT); c.mesh.visible = Math.abs(z - G.z) < 200; c.mesh.position.set(c.x, 0, z); }
  // sấm sét ngẫu nhiên trên trời khi gần tia sét
  if (G.state === "run" && Math.random() < dt * 0.06) flash(0.35);
  const sp = curSpeed();
  G.mesh.position.x = G.x; G.mesh.position.z = G.z; animateRunner(G.mesh, G.jy > 0 ? 3 : sp, dt, G.stumble > 0 && !G.flip); G.mesh.position.y += G.jy; G.mesh.rotation.x = G.flip > 0 ? (1 - G.flip / 0.75) * Math.PI * 2 : 0; if (G.flip > 0) G.mesh.position.y += Math.sin((1 - G.flip / 0.75) * Math.PI) * 1.2;
  tickBubble(G.mesh); tickPuffs(dt);
  const t = srv - 180;
  for (const id in others) {
    const o = others[id]; if (!o.mesh) continue; tickBubble(o.mesh);
    o.mesh.userData.wings.visible = !!o.wg;
    if (o.ol && o.mesh.visible && (o.puffT = (o.puffT || 0) - dt) <= 0) { o.puffT = 0.1; puff(o.mesh.position.x, 1.2, o.mesh.position.z); }
    if (o.race !== G.race.id) { o.mesh.visible = false; continue; }
    const p = sampleOther(o, t); if (!p) continue;
    o.mesh.visible = Math.abs(p.z - G.z) < 160;
    o.mesh.position.x += (p.x - o.mesh.position.x) * Math.min(1, dt * 10); o.mesh.position.z = p.z;
    animateRunner(o.mesh, p.s === "run" ? p.v || BASE : 0, dt, p.s === "fall" && !p.fl); o.mesh.position.y += p.y || 0;
    if (p.fl) { o.flipT = (o.flipT || 0) + dt; o.mesh.rotation.x = Math.min(1, o.flipT / 0.75) * Math.PI * 2; } else { o.flipT = 0; o.mesh.rotation.x = 0; }
  }
  // camera bám sau lưng
  camPos.set(G.x * 0.7, 5.2, G.z - 8.5); camLook.set(G.x * 0.85, 1.2, G.z + 14);
  camera.position.lerp(camPos, Math.min(1, dt * 6)); if (camera.position.z < G.z - 20 || camera.position.z > G.z) camera.position.copy(camPos);
  camera.lookAt(camLook);
  renderer.render(scene, camera);
  if (G.state !== "count") liveBoard();
}
function hud() {
  $("h-time").textContent = "⏱ " + fmt(G.t);
  $("h-dist").textContent = Math.min(RACE, Math.round(G.z)) + "/" + RACE + " m";
  $("h-ok").textContent = "✔ " + G.answers.filter((a) => a.ok).length + "/" + GATES;
  $("prog-i").style.width = Math.min(100, (G.z / RACE) * 100) + "%";
  setIntensity(Math.min(1, G.z / RACE));
}
let liveT = 0;
function raceRows() {
  const rows = [{ id: me.id, name: me.name, z: G ? G.z : 0, ft: G?.finishT || 0, ok: G ? G.answers.filter((a) => a.ok).length : 0 }];
  const raceId = (G || {}).race?.id || lastRaceId;
  for (const id in others) { const o = others[id]; if (o.race !== raceId) continue; const b = o.buf[o.buf.length - 1]; if (b) rows.push({ id, name: o.name, z: b.z, ft: o.fin || 0, ok: o.ok || 0, s: b.s }); }
  return rows.sort((a, b) => (a.ft && b.ft ? a.ft - b.ft : a.ft ? -1 : b.ft ? 1 : b.z - a.z));
}
// bản đồ phụ: dải đường 3 km, chấm tròn là vị trí từng người
(function () { const tr = document.querySelector(".mm-track"); for (let i = 1; i <= GATES; i++) { const b = document.createElement("b"); b.style.bottom = (i * GATE_GAP / RACE) * 100 + "%"; tr.appendChild(b); } })();
function miniMap(rows) {
  const box = $("mm-dots"), seen = new Set();
  for (const r of rows) {
    seen.add(r.id); let d = box.querySelector(`[data-id="${CSS.escape(r.id)}"]`);
    if (!d) { d = document.createElement("span"); d.dataset.id = r.id; d.textContent = initials(r.name); d.style.background = colorOf(r.name); d.title = r.name; if (r.id === me.id) d.className = "me"; box.appendChild(d); }
    d.style.bottom = Math.min(100, (r.ft ? RACE : r.z) / RACE * 100) + "%";
  }
  for (const d of [...box.children]) if (!seen.has(d.dataset.id)) d.remove();
}
function liveBoard() {
  if (performance.now() - liveT < 250) return; liveT = performance.now();
  const rows = raceRows(), idx = rows.findIndex((r) => r.id === me.id);
  miniMap(rows);
  $("h-rank").textContent = rows.length > 1 ? `#${idx + 1}/${rows.length}` : "Chạy 1 mình";
  $("live").style.display = rows.length > 1 ? "" : "none";
  $("live").innerHTML = rows.slice(0, 6).map((r, i) => `<div class="${r.id === me.id ? "me" : ""}"><span>${i + 1}. ${esc(r.name)}</span><span>${r.ft ? "🏁" : Math.round(r.z) + "m"}</span></div>`).join("");
}

/* ---- câu hỏi tại trạm ---- */
function takeOff() {
  // vượt qua trạm kế tiếp: câu đó tính là đúng
  const nextGate = G.gate + 1;
  if (nextGate <= GATES) { G.answers.push({ q: G.qs[nextGate - 1], pick: G.qs[nextGate - 1].ans, ok: true, skip: true }); G.gate = nextGate; }
  const to = Math.min(RACE - 5, (Math.min(nextGate, GATES) * GATE_GAP) + 12);
  G.fly = { from: G.z, to, t: 0, dur: 3.2 }; G.mesh.userData.wings.visible = true;
  sfx("fly"); flash(0.6); toast("👼 Mọc cánh thiên thần! Bay qua trạm " + nextGate); hud(); sendState();
}
function ask() {
  G.state = "q"; sendState();
  const q = G.qs[G.gate - 1];
  $("q-tp").textContent = (q.dia ? "💎 Kim Cương · " : "") + q.topic; $("q-no").textContent = "Trạm " + G.gate + "/" + GATES;
  $("qm").classList.toggle("dia", !!q.dia);
  $("q-t").textContent = q.q; $("q-ex").className = "ex"; $("q-go").className = "btn navy";
  $("q-o").innerHTML = q.opts.map((o, i) => `<button type="button" data-i="${i}"><b>${"ABCD"[i]}</b><span>${esc(o)}</span></button>`).join("");
  $("qm").classList.add("on");
  const T = 20, start = performance.now(); let answered = false;
  const choose = (i) => {
    if (answered) return; answered = true; clearInterval(G.qIv);
    const ok = i === q.ans; G.answers.push({ q, pick: i, ok });
    $("q-o").querySelectorAll("button").forEach((b, j) => { b.disabled = true; if (j === q.ans) b.classList.add("ok"); else if (j === i) b.classList.add("no"); });
    $("q-ex").innerHTML = `<div class="v ${ok ? "ok" : "no"}">${q.dia ? (ok ? "Chính xác! 👼 Mọc cánh thiên thần, bay vượt qua trạm kế tiếp" : (i < 0 ? "Hết giờ! " : "Chưa đúng. ") + "💨 Phụt xì dầu, đứng máy " + OIL_S + " giây") : ok ? "Chính xác! ⚡ Sét tăng tốc 4 giây" : (i < 0 ? "Hết giờ! " : "Chưa đúng. ") + "⏪ Bị đẩy lùi " + BACK_M + " m"}</div>${esc(q.explain)}<small>Nguồn: ${esc(q.source)}</small>`;
    $("q-ex").classList.add("on"); $("q-go").classList.add("on");
    G.pending = q.dia ? (ok ? "fly" : "oil") : ok ? ["boost", 1.7, 4] : null; sfx(ok ? "ok" : "bad");
    hud();
  };
  const tick = () => { const left = T - (performance.now() - start) / 1000; $("q-tm").style.width = Math.max(0, (left / T) * 100) + "%"; if (left <= 0 && !answered) choose(-1); };
  clearInterval(G.qIv); G.qIv = setInterval(tick, 100); tick();
  $("q-o").onclick = (e) => { const b = e.target.closest("button"); if (b) choose(+b.dataset.i); };
  $("q-go").onclick = () => { if (!answered) return; $("qm").classList.remove("on"); G.state = "run"; G.safe = G.t + 1.5; if (G.pending === "fly") takeOff(); else if (G.pending === "oil") { G.oilUntil = G.t + OIL_S; sfx("oil"); toast("💨 Phụt xì dầu! Đứng máy " + OIL_S + " giây"); } else if (G.pending) { addEffect(...G.pending); flash(0.8); sfx("zap"); } else { G.back = BACK_M; toast("⏪ Trả lời sai, lùi " + BACK_M + " m!"); } sendState(); };
}

/* ---- về đích ---- */
let lastRaceId = "";
async function finish() {
  G.state = "f"; G.finishT = G.t; G.z = RACE; sendState(); stopMusic(); sfx("win");
  lastRaceId = G.race.id;
  const correct = G.answers.filter((a) => a.ok).length, res = { time: +G.t.toFixed(1), correct, total: GATES };
  $("r-time").textContent = fmt(res.time); $("r-ok").textContent = correct + "/" + GATES;
  $("r-title").textContent = correct >= GATES * 0.8 ? "Xuất sắc! 🏆" : correct >= GATES * 0.5 ? "Về đích! 🏁" : "Cần ôn thêm 📚";
  $("r-sub").textContent = `${me.name} chạy ${RACE / 1000} km hết ${fmt(res.time)}, đúng ${correct}/${GATES} câu.`;
  $("rev").innerHTML = G.answers.map((a) => `<li class="${a.ok ? "ok" : ""}"><b>${esc(a.q.q)}</b><br>${a.ok ? "" : `<span class="y">Bạn chọn: ${a.pick < 0 ? "(hết giờ)" : esc(a.q.opts[a.pick])}</span><br>`}<span class="a">Đáp án: ${esc(a.q.opts[a.q.ans])}</span><br><span style="color:var(--mute)">${esc(a.q.explain)}</span></li>`).join("");
  cancelAnimationFrame(raf); raf = 0;
  // vẫn gửi trạng thái về đích thêm vài lần để người khác nhận được
  setTimeout(() => G && clearInterval(G.sendIv), 3000);
  show("s-result"); pushPresence("done"); renderRaceTable();
  if (!TEST) loadBoard({ action: "finish", id: me.id, result: res });
}
function renderRaceTable() {
  if (screen !== "s-result") return;
  const rows = raceRows(), idx = rows.findIndex((r) => r.id === me.id);
  $("r-rank").textContent = "#" + (idx + 1) + (rows.length > 1 ? "/" + rows.length : "");
  const running = rows.filter((r) => !r.ft).length;
  $("r-live").textContent = running ? running + " người còn đang chạy" : "";
  $("r-table").innerHTML = rows.map((r, i) => `<tr class="${r.id === me.id ? "mine" : ""}"><td>${i < 3 && r.ft ? ["🥇", "🥈", "🥉"][i] : i + 1}</td><td>${esc(r.name)}</td><td class="t">${r.ft ? fmt(r.ft) + " · " + r.ok + "/" + GATES : "đang chạy " + Math.round(r.z) + " m"}</td></tr>`).join("");
}
setInterval(renderRaceTable, 1000);

/* ---------- khởi động ---------- */
(async () => {
  net = await createNet();
  net.setId(me.id);
  if (net.kind === "local") { const m = $("mode"); m.hidden = false; m.textContent = "Chế độ thử: chưa kết nối máy chủ chạy chung, chỉ chạy cùng được giữa các tab trên máy này."; }
  net.onPresence((p) => { presence = p; if (screen === "s-lobby") renderLobby(); });
  net.onRace((r) => { race = r; if (screen === "s-lobby") renderLobby(); });
  net.onState(onState);
  addEventListener("pagehide", () => net.leave());
  if (me.name) { enterLobby(); loadBoard({ action: "join", id: me.id, name: me.name }); } else loadBoard();
})();
