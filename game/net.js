// Lớp kết nối thời gian thực: Firebase Realtime Database, hoặc BroadcastChannel khi thử trên một máy.
import { FIREBASE } from "./config.js";

const ROOT = "solera";

export async function createNet() {
  const forceLocal = new URLSearchParams(location.search).has("local");
  if (FIREBASE && !forceLocal) {
    try { return await firebaseNet(); } catch (e) { console.error("Firebase lỗi", e); }
  }
  return localNet();
}

async function firebaseNet() {
  const fb = await import("./vendor/firebase-db.js");
  const app = fb.initializeApp(FIREBASE);
  const db = fb.getDatabase(app);
  let offset = 0, connected = false;
  fb.onValue(fb.ref(db, ".info/serverTimeOffset"), (s) => { offset = s.val() || 0; });
  const connCbs = [];
  fb.onValue(fb.ref(db, ".info/connected"), (s) => { connected = !!s.val(); connCbs.forEach((f) => f(connected)); });
  let myId = null, presRef = null, stRef = null;
  return {
    kind: "firebase",
    now: () => Date.now() + offset,
    isConnected: () => connected,
    onConnection: (f) => connCbs.push(f),
    setId(id) {
      myId = id;
      presRef = fb.ref(db, `${ROOT}/presence/${id}`);
      stRef = fb.ref(db, `${ROOT}/st/${id}`);
      fb.onDisconnect(presRef).remove();
      fb.onDisconnect(stRef).remove();
    },
    setPresence(p) { return fb.set(presRef, { ...p, t: Date.now() + offset }); },
    onPresence(cb) {
      const map = {};
      const emit = () => cb({ ...map });
      const r = fb.ref(db, `${ROOT}/presence`);
      fb.onChildAdded(r, (s) => { map[s.key] = s.val(); emit(); });
      fb.onChildChanged(r, (s) => { map[s.key] = s.val(); emit(); });
      fb.onChildRemoved(r, (s) => { delete map[s.key]; emit(); });
    },
    onRace(cb) { fb.onValue(fb.ref(db, `${ROOT}/race/current`), (s) => cb(s.val())); },
    async joinOrCreateRace(countdownMs) {
      const now = Date.now() + offset;
      const res = await fb.runTransaction(fb.ref(db, `${ROOT}/race/current`), (cur) => {
        if (cur && cur.at > now + 1500) return cur; // lượt đang đếm ngược: vào chung
        return { id: "r" + now.toString(36) + Math.random().toString(36).slice(2, 6), seed: (Math.random() * 2 ** 31) | 0, at: now + countdownMs };
      });
      return res.snapshot.val();
    },
    setRace(race) { return fb.set(fb.ref(db, `${ROOT}/race/current`), race); },
    sendState(st) { return fb.set(stRef, st); },
    onState(cb) {
      const r = fb.ref(db, `${ROOT}/st`);
      fb.onChildAdded(r, (s) => cb(s.key, s.val()));
      fb.onChildChanged(r, (s) => cb(s.key, s.val()));
      fb.onChildRemoved(r, (s) => cb(s.key, null));
    },
    leave() { if (presRef) fb.remove(presRef); if (stRef) fb.remove(stRef); },
  };
}

function localNet() {
  const bc = new BroadcastChannel("solera-marathon");
  const presence = {}, presCbs = [], raceCbs = [], stCbs = [];
  let myId = null, myPres = null;
  const KEY = "sg_local_race";
  const getRace = () => { try { return JSON.parse(localStorage[KEY] || "null"); } catch { return null; } };
  const emitPres = () => presCbs.forEach((f) => f({ ...presence }));
  bc.onmessage = ({ data: m }) => {
    if (m.k === "pres") { if (m.p) presence[m.id] = m.p; else delete presence[m.id]; emitPres(); }
    if (m.k === "race") raceCbs.forEach((f) => f(m.race));
    if (m.k === "st") stCbs.forEach((f) => f(m.id, m.st));
    if (m.k === "hi" && myPres) bc.postMessage({ k: "pres", id: myId, p: myPres });
  };
  setInterval(() => {
    const now = Date.now();
    for (const id in presence) if (id !== myId && now - presence[id].t > 8000) delete presence[id];
    if (myPres) { myPres.t = now; bc.postMessage({ k: "pres", id: myId, p: myPres }); }
    emitPres();
  }, 2500);
  addEventListener("pagehide", () => bc.postMessage({ k: "pres", id: myId, p: null }));
  return {
    kind: "local",
    now: () => Date.now(),
    isConnected: () => true,
    onConnection: () => {},
    setId(id) { myId = id; bc.postMessage({ k: "hi" }); },
    setPresence(p) { myPres = { ...p, t: Date.now() }; presence[myId] = myPres; emitPres(); bc.postMessage({ k: "pres", id: myId, p: myPres }); },
    onPresence(cb) { presCbs.push(cb); cb({ ...presence }); },
    onRace(cb) { raceCbs.push(cb); cb(getRace()); },
    async joinOrCreateRace(countdownMs) {
      const now = Date.now(), cur = getRace();
      if (cur && cur.at > now + 1500) return cur;
      const race = { id: "r" + now.toString(36), seed: (Math.random() * 2 ** 31) | 0, at: now + countdownMs };
      localStorage[KEY] = JSON.stringify(race);
      bc.postMessage({ k: "race", race }); raceCbs.forEach((f) => f(race));
      return race;
    },
    async setRace(race) { localStorage[KEY] = JSON.stringify(race); bc.postMessage({ k: "race", race }); raceCbs.forEach((f) => f(race)); },
    sendState(st) { bc.postMessage({ k: "st", id: myId, st }); },
    onState(cb) { stCbs.push(cb); },
    leave() { bc.postMessage({ k: "pres", id: myId, p: null }); },
  };
}
