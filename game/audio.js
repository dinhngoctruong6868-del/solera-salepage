// Âm thanh tự tổng hợp bằng Web Audio: nhạc nền hồi hộp (tự soạn), hiệu ứng, và giọng đọc tiếng Việt cho câu thoại.
let ctx = null, master = null, musicGain = null, sfxGain = null, timer = 0, step = 0, nextT = 0;
let tempo = 138, mode = "race", muted = localStorage.sg_mute === "1", playing = false;

export const isMuted = () => muted;
export const isRunning = () => !!ctx && ctx.state === "running";
export function setMuted(m) {
  muted = m; localStorage.sg_mute = m ? "1" : "0";
  if (master) master.gain.setTargetAtTime(m ? 0 : 0.9, ctx.currentTime, 0.05);
  if (m && "speechSynthesis" in window) speechSynthesis.cancel();
}
export function unlock() {
  if (!ctx) {
    const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return;
    ctx = new AC();
    master = ctx.createGain(); master.gain.value = muted ? 0 : 0.9; master.connect(ctx.destination);
    const comp = ctx.createDynamicsCompressor(); comp.connect(master);
    musicGain = ctx.createGain(); musicGain.gain.value = 0.42; musicGain.connect(comp);
    sfxGain = ctx.createGain(); sfxGain.gain.value = 0.7; sfxGain.connect(comp);
  }
  if (ctx.state === "suspended") ctx.resume();
  if ("speechSynthesis" in window && !unlock.sp) {
    // iPhone chỉ cho đọc giọng nếu lần đầu được gọi trong một cú chạm
    unlock.sp = true; speechSynthesis.getVoices();
    try { const u = new SpeechSynthesisUtterance(" "); u.volume = 0; speechSynthesis.speak(u); } catch (e) {}
  }
}

/* ---------- nhạc nền: Rê thứ, bass móc, trống dồn, giai điệu căng ---------- */
const NOTE = (n) => 440 * Math.pow(2, (n - 69) / 12);
// 4 ô nhịp, mỗi ô 16 nốt móc kép; vòng hòa âm Dm – Bb – Gm – A
const ROOTS = [38, 34, 31, 33];
const BASS = [0, 0, 12, 0, 0, 12, 0, 10, 0, 0, 12, 0, 7, 0, 10, 12];
const LEAD = [
  [74, null, 77, null, 76, null, 74, null, 72, null, 74, null, 69, null, null, null],
  [70, null, 74, null, 72, null, 70, null, 69, null, 70, null, 65, null, null, null],
  [67, null, 70, null, 74, null, 72, null, 70, null, 67, null, 70, null, 72, null],
  [73, null, null, 76, null, null, 73, null, 69, null, 73, null, 76, 79, 81, null],
];
function osc(type, f, t, dur, vol, dest, glide) {
  const o = ctx.createOscillator(), g = ctx.createGain();
  o.type = type; o.frequency.setValueAtTime(f, t); if (glide) o.frequency.exponentialRampToValueAtTime(glide, t + dur);
  g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + 0.008); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g); g.connect(dest); o.start(t); o.stop(t + dur + 0.02);
}
let noiseBuf = null;
function noise(t, dur, vol, hp, dest) {
  if (!noiseBuf) { noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 0.5, ctx.sampleRate); const d = noiseBuf.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1; }
  const s = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain();
  s.buffer = noiseBuf; f.type = "highpass"; f.frequency.value = hp;
  g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  s.connect(f); f.connect(g); g.connect(dest); s.start(t); s.stop(t + dur + 0.02);
}
/* nhạc phòng chờ: Đô trưởng, vòng C – G – Am – F, nhịp nhảy vui tươi */
const L_ROOTS = [48, 43, 45, 41];
const L_CHORD = [[0, 4, 7], [0, 4, 7], [0, 3, 7], [0, 4, 7]];
const L_LEAD = [
  [76, null, 79, null, 84, null, 79, null, 76, null, 77, 79, null, null, 72, null],
  [74, null, 79, null, 83, null, 79, null, 74, null, 76, 77, null, null, 71, null],
  [72, null, 76, null, 81, null, 76, null, 72, null, 74, 76, null, 79, null, null],
  [77, null, 76, null, 74, null, 72, null, 74, null, 76, null, 79, null, 81, null],
];
function scheduleLobby(i, t) {
  const bar = Math.floor(i / 16) % 4, s = i % 16, root = L_ROOTS[bar];
  if (s % 8 === 0) osc("sine", 120, t, 0.18, 0.55, musicGain, 50);
  if (s % 8 === 4) noise(t, 0.08, 0.22, 3000, musicGain);
  if (s % 4 === 2) noise(t, 0.03, 0.08, 8000, musicGain);
  // bass nảy
  if (s % 4 === 0) osc("triangle", NOTE(root - 12 + (s % 8 ? 7 : 0)), t, 0.2, 0.35, musicGain);
  // hợp âm chặt nhẹ ở phách lẻ
  if (s % 4 === 2) L_CHORD[bar].forEach((n) => osc("triangle", NOTE(root + 12 + n), t, 0.12, 0.05, musicGain));
  // giai điệu kiểu đàn chuông
  const n = L_LEAD[bar][s]; if (n) { osc("sine", NOTE(n), t, 0.3, 0.12, musicGain); osc("sine", NOTE(n + 12), t, 0.12, 0.03, musicGain); }
}
function scheduleStep(i, t) {
  if (mode === "lobby") return scheduleLobby(i, t);
  const bar = Math.floor(i / 16) % 4, s = i % 16, root = ROOTS[bar];
  // trống: kick nhịp 1-3, snare 2-4, hi-hat móc kép, dồn trống cuối vòng
  if (s % 4 === 0) osc("sine", 150, t, 0.22, 0.9, musicGain, 40);
  if (s === 4 || s === 12) noise(t, 0.16, 0.5, 1200, musicGain);
  if (bar === 3 && s >= 12) noise(t, 0.08, 0.35, 900, musicGain);
  noise(t, 0.03, s % 2 ? 0.08 : 0.16, 7000, musicGain);
  // bass móc
  osc("sawtooth", NOTE(root + BASS[s]), t, 0.11, 0.22, musicGain);
  // giai điệu
  const n = LEAD[bar][s]; if (n) { osc("square", NOTE(n), t, 0.16, 0.07, musicGain); osc("triangle", NOTE(n - 12), t, 0.2, 0.08, musicGain); }
  // tiếng tích tắc căng thẳng
  if (s % 8 === 6) osc("square", 1760, t, 0.03, 0.03, musicGain);
}
function tick() {
  if (!playing) return;
  const sp = 60 / tempo / 4;
  while (nextT < ctx.currentTime + 0.15) { scheduleStep(step++, nextT); nextT += sp; }
  timer = setTimeout(tick, 40);
}
export function startMusic(m = "race") {
  unlock(); if (!ctx) return;
  if (playing && mode === m) return;
  mode = m; tempo = m === "lobby" ? 112 : 138;
  if (playing) { step = 0; return; } // đổi bài ngay ở nốt kế tiếp
  playing = true; step = 0; nextT = ctx.currentTime + 0.08; tick();
}
export function stopMusic() { playing = false; clearTimeout(timer); }
export function setIntensity(k) { if (mode === "race") tempo = 138 + Math.round(k * 26); } // về gần đích thì nhạc dồn nhanh hơn

/* ---------- hiệu ứng ---------- */
export function sfx(kind) {
  if (!ctx || muted) return; const t = ctx.currentTime;
  if (kind === "jump") osc("triangle", 300, t, 0.22, 0.4, sfxGain, 760);
  else if (kind === "hit") { osc("sine", 120, t, 0.35, 0.9, sfxGain, 40); noise(t, 0.25, 0.6, 300, sfxGain); }
  else if (kind === "mud") osc("sawtooth", 140, t, 0.4, 0.25, sfxGain, 70);
  else if (kind === "zap") { noise(t, 0.35, 0.5, 2500, sfxGain); osc("square", 880, t, 0.3, 0.12, sfxGain, 1800); }
  else if (kind === "ok") { osc("sine", 880, t, 0.15, 0.4, sfxGain); osc("sine", 1320, t + 0.12, 0.25, 0.4, sfxGain); }
  else if (kind === "bad") osc("sawtooth", 220, t, 0.35, 0.25, sfxGain, 110);
  else if (kind === "go") { osc("square", 660, t, 0.12, 0.25, sfxGain); osc("square", 990, t + 0.14, 0.3, 0.25, sfxGain); }
  else if (kind === "beep") osc("square", 520, t, 0.1, 0.2, sfxGain);
  else if (kind === "fly") { [0, 4, 7, 11, 14, 19].forEach((n, i) => osc("sine", NOTE(79 + n), t + i * 0.07, 0.6, 0.18, sfxGain)); noise(t, 0.8, 0.2, 5000, sfxGain); }
  else if (kind === "oil") { for (let i = 0; i < 6; i++) { noise(t + i * 0.16, 0.12, 0.5, 200 + i * 40, sfxGain); osc("sawtooth", 90 - i * 8, t + i * 0.16, 0.12, 0.25, sfxGain, 50); } }
  else if (kind === "win") [0, 4, 7, 12].forEach((n, i) => osc("triangle", NOTE(74 + n), t + i * 0.12, 0.4, 0.35, sfxGain));
}

/* ---------- câu thoại khi tông nhau ---------- */
export const LINES = ["Gì vậy fen!", "Cố lên fen, sắp đi công tác Quy Nhơn rồi!", "Vì cái Tết có nhưng có thịt fen ơi!", "Đau quá Giám đốc ơi!"];
let viVoices = null;
function pickVoices() {
  if (viVoices && viVoices.length) return viVoices;
  viVoices = speechSynthesis.getVoices().filter((v) => /^vi/i.test(v.lang));
  return viVoices;
}
// male = true: giọng nam. Máy có 2 giọng tiếng Việt trở lên thì dùng giọng khác nhau;
// chỉ có 1 giọng (thường là giọng nữ) thì hạ cao độ để ra giọng nam.
export function say(text, polite, male) {
  if (muted || !("speechSynthesis" in window)) return;
  if (polite && speechSynthesis.speaking) return; // câu của người khác: không cắt câu đang đọc
  const vs = pickVoices(); if (!vs.length) return; // máy không có giọng tiếng Việt thì chỉ hiện bong bóng chữ
  const maleV = vs.find((v) => /namminh|\bnam\b|\bmale\b|\ban\b|hoang/i.test(v.name));
  const femaleV = vs.find((v) => v !== maleV) || vs[0];
  const v = male ? (maleV || femaleV) : femaleV;
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text); u.voice = v; u.lang = v.lang; u.rate = 1.12; u.volume = 1;
  u.pitch = male ? (maleV ? 0.9 : 0.35) : 1.15;
  speechSynthesis.speak(u);
}
