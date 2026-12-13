/* Kamera-Zentrale – Panel v0.15.1 (iOS/macOS Design)
 * Daten: WebSocket kamera_zentrale/cameras/list + clips/list + detection/get|set + links/*, Werte live aus hass.states,
 * Schreiben über normale HA-Dienste (hass.callService); Erkennungs-Matrix über detection/set (Admin).
 */
const DOMAIN = "kamera_zentrale";
const TABS = [
  ["live", "Live"], ["aufnahmen", "Aufnahmen"], ["licht", "Licht"], ["erkennung", "Erkennung"],
  ["aufnahme", "Aufnahme"], ["ptz", "PTZ"], ["audio", "Audio"], ["system", "System"], ["sonstiges", "Sonstiges"],
];
const REFRESH_MS = 2000;
const DET_TYPES = { people: ["Person", "account"], vehicle: ["Fahrzeug", "car"], dog_cat: ["Tier", "paw"], md: ["Bewegung", "motion-sensor"] };
const DET_ACTIONS = { push: "Push", rec: "Aufnahme", ftp: "FTP", email: "E-Mail" };
const DET_TRACK_ICON = "target";
const DETECTION_TYPES = ["motion", "person", "vehicle", "animal", "pet", "visitor"];

const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmtTime = (iso) => new Date(iso).toLocaleString("de-DE", { dateStyle: "medium", timeStyle: "medium" });
const fmtDate = (iso) => { const d = new Date(iso); const t = new Date(); const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime(); const diff = Math.round((day(t) - day(d)) / 86400000); if (diff === 0) return "Heute"; if (diff === 1) return "Gestern"; return d.toLocaleDateString("de-DE", { weekday: "short", day: "2-digit", month: "2-digit", year: "numeric" }); };

/** PTZ-Entitäten einer Kamera erkennen (reine Funktion). `entities` = flache Liste {entity_id, domain, translation_key}.
 *  Gibt null zurück, wenn nichts Steuerbares da ist. */
const PTZ_DIRS = ["left", "right", "up", "down", "zoom_in", "zoom_out"];
function detectPtz(entities) {
  const key = (e) => String(e.translation_key || (e.entity_id || "").split(".").slice(1).join(".")).toLowerCase();
  const find = (dom, name) => {
    const e = (entities || []).find((x) => x.domain === dom && (key(x) === name || key(x).endsWith("_" + name)));
    return e ? e.entity_id : null;
  };
  const btn = {};
  [...PTZ_DIRS, "stop"].forEach((n) => { btn[n] = find("button", "ptz_" + n); });
  const p = {
    btn, guard: find("button", "guard_go_to"), calibrate: find("button", "ptz_calibrate"),
    zoom: find("number", "zoom"), focus: find("number", "focus"), speed: find("number", "ptz_speed"),
    preset: find("select", "ptz_preset"), tracking: find("switch", "auto_tracking"),
  };
  const any = PTZ_DIRS.some((n) => btn[n]) || p.zoom || p.focus || p.preset || p.tracking;
  return any ? p : null;
}

/** Objektive einer Kamera ermitteln (reine Funktion). `entities` = flache Liste {entity_id, domain, translation_key}.
 *  Gruppiert nach translation_key `main|sub_lens_<N>`; pro N gewinnt main_lens_N. Ohne Objektiv-Entitäten: eine Ansicht
 *  (erste camera-Entität, Label ""). Ergebnis: [{index, label, entity_id}] nach index sortiert. */
const LENS_NAMES = ["Weitwinkel", "Tele"];
function lensesOf(entities) {
  const cams = (entities || []).filter((e) => e.domain === "camera");
  const by = new Map();
  cams.forEach((e) => {
    const m = /^(main|sub)_lens_(\d+)$/.exec(e.translation_key || "");
    if (!m) return;
    const i = Number(m[2]);
    const cur = by.get(i);
    if (!cur || (m[1] === "main" && cur.kind !== "main")) by.set(i, { index: i, kind: m[1], entity_id: e.entity_id });
  });
  if (!by.size) return cams.length ? [{ index: 0, label: "", entity_id: cams[0].entity_id }] : [];
  return [...by.values()].sort((a, b) => a.index - b.index)
    .map(({ index, entity_id }) => ({ index, label: LENS_NAMES[index] || `Objektiv ${index}`, entity_id }));
}

/** Passenden Clip zu einer Bewegung wählen (reine Funktion). `at` = "YYYYMMDDHHMMSS" (lokale Zeit), `clips` = [{filename, time(ISO lokal)}].
 *  play: Start in [at-90s, at+30s], zeitlich nächster. wait: kein Kandidat und neuester Clip (oder keiner) vor at-90s.
 *  fallback: neuester Clip nach at+30s -> nächster Clip mit Start <= at (clip fehlt, wenn es keinen gibt). */
const AT_BEFORE_MS = 90000, AT_AFTER_MS = 30000;
function parseAt(at) {
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(String(at || ""));
  if (!m) return NaN;
  const d = new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
  return d.getMonth() === m[2] - 1 ? d.getTime() : NaN; // 13. Monat etc. ablehnen
}
function pickClip(clips, at) {
  const t = typeof at === "number" ? at : parseAt(at);
  const list = (clips || []).filter((c) => c.source !== "verbund").map((c) => ({ c, t: new Date(c.time).getTime() })).filter((x) => !isNaN(x.t));
  const cands = list.filter((x) => x.t >= t - AT_BEFORE_MS && x.t <= t + AT_AFTER_MS);
  if (cands.length) return { state: "play", clip: cands.reduce((a, b) => (Math.abs(b.t - t) < Math.abs(a.t - t) ? b : a)).c };
  const newest = Math.max(-Infinity, ...list.map((x) => x.t));
  if (newest < t - AT_BEFORE_MS) return { state: "wait" };
  const before = list.filter((x) => x.t <= t);
  return before.length ? { state: "fallback", clip: before.reduce((a, b) => (b.t > a.t ? b : a)).c } : { state: "fallback" };
}

const AT_TIMEOUT_MS = 6 * 60000, AT_POLL_MS = 5000;

/** Push-Link-Ansicht (reine Funktion): "play" Clip schon da (direkt Player), "ready" Clip erst während des Wartens eingetroffen (`waiting`),
 *  "live_wait" Live zeigen + weiter warten, "none" Frist abgelaufen / kein passender Clip. */
function pushViewState(clips, at, now, deadline, waiting = false) {
  const r = pickClip(clips, at);
  if (r.state === "play") return waiting ? "ready" : "play";
  return r.state === "wait" && now < deadline ? "live_wait" : "none";
}
/** URL-Parameter des Push-Links: {camera, at (gültig oder ""), live (live=1 ohne at)}. */
function parsePushParams(search) {
  const p = new URLSearchParams(search);
  const at = parseAt(p.get("at")) > 0 ? p.get("at") : "";
  return { camera: p.get("camera"), at, live: p.get("live") === "1" && !at };
}

const LINK_TRIGGER_DOMAINS = ["light", "switch", "binary_sensor", "event", "input_boolean"];
const LINK_TARGET_DOMAINS = ["light", "switch", "siren"];
const LINK_SUGGESTION = {
  name: "Ring Garten-Licht → TrackMix-Scheinwerfer", trigger_entity: "light.garten_light",
  target_entities: ["light.garten_scheinwerfer"], mode: "follow", hold_seconds: 0, only_dark: false, enabled: true,
};

const GROUP_SUGGESTION = {
  kind: "group", name: "Garten-Licht-Verbund", members: ["light.garten_light", "light.garten_scheinwerfer"],
  followers: [], triggers: [], hold_seconds: 0, only_dark: false, enabled: true,
};
const RECORD_SUGGESTION = { kind: "record", name: "Alle Kameras nehmen gemeinsam auf", duration_seconds: 40, lookback_seconds: 0, enabled: true };
const OLD_LINK_NAME = "Ring Garten-Licht → TrackMix-Scheinwerfer";
const GROUP_KEYS = { members: ["light", "switch"], followers: ["light", "switch", "siren"], triggers: ["binary_sensor", "event"] };
const GROUP_TITLES = { members: "Mitglieder (schalten sich gegenseitig)", followers: "Zusatzgeräte (laufen nur mit)", triggers: "Zusätzliche Auslöser (optional)" };
// Vorschläge für Auslöser: Clip-Auslöser/Person-Sensoren der Kameras, Ring-Bewegung
const TRIG_HINT = /clip_ausloser|clip_trigger|person|ring.*(motion|bewegung)|(motion|bewegung).*ring/;

const CAM_COLORS = ["#0a84ff", "#30d158", "#ff9f0a", "#bf5af2", "#ff375f", "#64d2ff", "#ffd60a", "#ac8e68"];
const THUMB_MAX = 60; // so viele Vorschaubilder je Durchgang signieren
const THUMB_TTL_MS = 50 * 60 * 1000; // Signatur gilt 1 h
/** Clips nach Tag gruppieren (reine Funktion): {Tag: [clip]}; neueste zuerst, oldest = umgekehrt. */
function groupByDay(clips, oldest) {
  const sorted = [...clips].sort((x, y) => (x.time < y.time ? 1 : x.time > y.time ? -1 : 0));
  if (oldest) sorted.reverse();
  const grouped = {};
  sorted.forEach((x) => { (grouped[fmtDate(x.time)] ||= []).push(x); });
  return grouped;
}
/** Platzhalter „Aufnahme läuft“ (reine Funktion). triggers = [{camera_id, camera_name, on, changed, since, type}] (ms);
 *  clips = Clips mit time (lokales ISO) und optional camera_id (ohne: gilt für jede Kamera).
 *  Sichtbar, wenn Auslöser an ODER vor < 10 min gewechselt, und noch kein Clip mit Start ≥ since − 60 s existiert.
 *  state: recording (an) | processing (aus) | stale (Auslöser seit > 5 min ohne Clip). */
const PEND_SHOW_MS = 10 * 60000, PEND_STALE_MS = 5 * 60000, PEND_LEAD_MS = 60000;
function pendingClips(triggers, clips, now) {
  const out = [];
  (triggers || []).forEach((t) => {
    const since = t.since ?? t.changed;
    if (!(t.on || now - t.changed < PEND_SHOW_MS)) return;
    const has = (clips || []).some((c) => (c.camera_id == null || c.camera_id === t.camera_id) && Date.parse(c.time) >= since - PEND_LEAD_MS);
    if (has) return;
    out.push({ camera_id: t.camera_id, camera_name: t.camera_name, since, type: t.type, on: !!t.on,
      state: now - since > PEND_STALE_MS ? "stale" : t.on ? "recording" : "processing" });
  });
  return out.sort((a, b) => b.since - a.since);
}
/** Nachlade-Intervall in ms: sichtbar + Platzhalter 10 s, sichtbar sonst 60 s, unsichtbar nie (null). */
function refreshInterval(pending, visible) {
  if (!visible) return null;
  return (Array.isArray(pending) ? pending.length : pending) ? 10000 : 60000;
}
/** Nächster scrollbarer Vorfahre (auch über Shadow-Grenzen). */
function scrollParent(el) {
  for (let n = el; n; n = n.parentElement || (n.getRootNode && n.getRootNode().host)) {
    if (n.nodeType !== 1) continue;
    const o = getComputedStyle(n).overflowY;
    if ((o === "auto" || o === "scroll") && n.scrollHeight > n.clientHeight) return n;
  }
  return document.scrollingElement;
}
/** Übersicht: nur nicht ausgeblendete Kameras. */
function visibleCameras(cams) { return (cams || []).filter((c) => !c.hidden); }
/** Auswahl (Verbund): von Hand Ausgeblendete bleiben wählbar, Geräte ohne Kamerabild nicht. */
function pickableCameras(cams) { return (cams || []).filter((c) => c.has_camera !== false); }

// ---------- Zoom/Pan (v0.10.0): reine Funktionen ----------
const ZOOM_MIN = 1, ZOOM_MAX = 6, ZOOM_DOUBLE = 2.5, ZOOM_WHEEL = 1.15;
/** Sichtbares Videorechteck {x,y,w,h} bei object-fit: contain in cw×ch; ohne Videogröße (vw/vh ≤ 0) 16:9. */
/** Live-Modus: 'stream' sobald Bilder laufen, sonst 'snapshot' (erste 4 s), danach 'fallback' (Standbild 1/s). */
const LIVE_WAIT_MS = 4000;
function liveMode(elapsedMs, streamPlaying) {
  if (streamPlaying) return "stream";
  return elapsedMs < LIVE_WAIT_MS ? "snapshot" : "fallback";
}
/** Autoplay-Entscheidung. playResult: 'ok' | 'blocked' (NotAllowedError) | 'failed'. -> 'sound' | 'muted' (stumm neu versuchen) | 'manual' (großer Play-Knopf). */
function autoplayPlan(gesture, playResult) {
  if (playResult === "ok") return "sound";
  return playResult === "blocked" && !gesture ? "muted" : "manual";
}
const SLOW_MS = 8000;
/** Erstes <video> unterhalb von n, Shadow-DOM rekursiv (ha-camera-stream -> ha-hls-player/ha-web-rtc-player). */
function findVideo(n) {
  if (!n) return null;
  if (n.localName === "video") return n;
  const r = n.shadowRoot;
  for (const c of [...(r ? r.children : []), ...(n.children || [])]) { const v = findVideo(c); if (v) return v; }
  return null;
}

function contentRect(cw, ch, vw, vh) {
  if (!(vw > 0) || !(vh > 0)) { vw = 16; vh = 9; }
  if (!(cw > 0) || !(ch > 0)) return { x: 0, y: 0, w: Math.max(0, cw || 0), h: Math.max(0, ch || 0) };
  const k = Math.min(cw / vw, ch / vh), w = vw * k, h = vh * k;
  return { x: (cw - w) / 2, y: (ch - h) / 2, w, h };
}
/** Eine Achse: Rechteck [o, o+l] wird zu [x+s·o, x+s·(o+l)]; größer als Container c -> keine Lücke am Rand, sonst zentriert. */
function clampAxis(x, s, o, l, c) {
  if (s * l <= c) return (c - s * l) / 2 - s * o;
  return Math.min(-s * o, Math.max(c - s * (o + l), x));
}
/** Zustand {s,x,y} begrenzen: Skala 1–6; das Videorechteck `rect` (Default: ganzer Container w×h; transform-origin 0 0) darf nicht in die Ränder geschoben werden, ist es gezoomt kleiner als der Container, wird zentriert; bei s==1 immer x=y=0. */
function clampPan(state, w, h, rect) {
  const s = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, state.s));
  if (s <= 1) return { s: 1, x: 0, y: 0 };
  const r = rect || { x: 0, y: 0, w, h };
  return { s, x: clampAxis(state.x, s, r.x, r.w, w), y: clampAxis(state.y, s, r.y, r.h, h) };
}
/** Skala um `factor` ändern, sodass der Punkt (px,py) (Container-Koordinaten) unter dem Finger bleibt; Punkt im schwarzen Rand wird erst auf das aktuell sichtbare Videorechteck gezogen; Ergebnis geklemmt. */
function zoomAt(state, factor, px, py, w, h, rect) {
  const s = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, state.s * factor));
  const k = s / state.s;
  if (rect) {
    const c = (p, o, l, x, st) => Math.min(x + st * (o + l), Math.max(x + st * o, p));
    px = c(px, rect.x, rect.w, state.x, state.s); py = c(py, rect.y, rect.h, state.y, state.s);
  }
  return clampPan({ s, x: px - (px - state.x) * k, y: py - (py - state.y) * k }, w, h, rect);
}
/** Zwei-Finger-Schritt: prev/curr = [{x,y},{x,y}] -> {k: Abstandsfaktor, cx,cy: neuer Mittelpunkt, dx,dy: Mittelpunkt-Verschiebung}. */
function pinchStep(prev, curr) {
  const dist = (p) => Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y);
  const mid = (p) => ({ x: (p[0].x + p[1].x) / 2, y: (p[0].y + p[1].y) / 2 });
  const d0 = dist(prev), m0 = mid(prev), m1 = mid(curr);
  return { k: d0 > 0 ? dist(curr) / d0 : 1, cx: m1.x, cy: m1.y, dx: m1.x - m0.x, dy: m1.y - m0.y };
}
/** Pinch-Fokus aus zwei Touch-Punkten (Container-Koordinaten): Mittelpunkt {x,y} + relativ zum Videorechteck {u,v} (0..1 = im Bild). */
function pinchFocus(a, b, rect) {
  const x = (a.x + b.x) / 2, y = (a.y + b.y) / 2;
  return { x, y, u: rect && rect.w > 0 ? (x - rect.x) / rect.w : 0.5, v: rect && rect.h > 0 ? (y - rect.y) / rect.h : 0.5 };
}
const fmtClock = (t) => { t = Math.max(0, Math.floor(t || 0)); return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`; };
// ---------- Player (v0.11.1): reine Funktionen ----------
const SWIPE_CLOSE = 120, SWIPE_NAV = 80, PLAYER_RATES = [1, 1.5, 2];
const lsGet = (k) => { try { return localStorage.getItem(k); } catch (e) { return null; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch (e) { /* egal */ } };
/** Restzeit "-1:07". */
const fmtRemaining = (cur, dur) => `-${fmtClock(Math.max(0, (dur || 0) - (cur || 0)))}`;
/** Zeit aus Pointer-x auf der Spur (left/width = Spur im Viewport), geklemmt auf 0..dur. */
function seekTime(x, left, width, dur) {
  if (!(width > 0) || !(dur > 0)) return 0;
  return Math.min(1, Math.max(0, (x - left) / width)) * dur;
}
/** Wischgeste -> "close" (nach unten, >=120 px) | "next" (links, >=80 px) | "prev" (rechts) | null; nie bei Zoom. */
function swipeAction(dx, dy, zoomed) {
  if (zoomed) return null;
  const ax = Math.abs(dx), ay = Math.abs(dy);
  if (dy >= SWIPE_CLOSE && ay > ax) return "close";
  if (ax >= SWIPE_NAV && ax > ay) return dx < 0 ? "next" : "prev";
  return null;
}
/** Nachbar-Clip in der Liste (step +1/-1); cur = {filename, source, folder}; null am Rand/unbekannt. */
function neighborClip(list, cur, step) {
  const i = (list || []).findIndex((x) => x.filename === cur.filename && (x.source || "ftp") === (cur.source || "ftp") && x.folder === cur.folder);
  return i < 0 ? null : list[i + step] || null;
}
/** Auslöser-Typen eines Clips -> Symbole (Reihenfolge = Wichtigkeit); "md" nur, wenn nichts Besseres da ist. */
const TYPE_ICONS = { visitor: ["doorbell", "Klingel"], people: ["account", "Person"], vehicle: ["car", "Fahrzeug"], dog_cat: ["paw", "Tier"], md: ["motion-sensor", "Nur Bewegung"] };
const TYPE_FILTERS = [["people", "Personen"], ["vehicle", "Fahrzeuge"], ["dog_cat", "Tiere"], ["visitor", "Klingeln"], ["md", "Nur Bewegung"]];
function iconTypes(types) {
  const t = (types || []).filter((x) => TYPE_ICONS[x]);
  const main = t.filter((x) => x !== "md");
  return main.length ? main : t;
}
/** Filter: filter = aktive Kategorien (null = alle); Clips ohne types sind „unbekannt“ und bleiben immer sichtbar.
 *  Nur-Bewegung-Clips (nur "md") hängen an "md" und verschwinden bei hideMotionOnly. */
function filterByTypes(clips, filter, hideMotionOnly) {
  const on = (k) => !filter || filter.includes(k);
  return (clips || []).filter((c) => {
    const t = iconTypes(c.types);
    if (!t.length) return true;
    if (t.length === 1 && t[0] === "md") return on("md") && !hideMotionOnly;
    return t.some((x) => on(x));
  });
}
const fmtRate = (r) => `${String(r).replace(".", ",")}×`;
const fmtZoom = (s) => `${(Math.round(s * 10) / 10).toString().replace(".", ",")}×`;

/** Zoom/Pan auf `wrap` (Container, overflow:hidden) für `inner` (transformiert). `st` = {s,x,y} (wird in-place geführt, überlebt Neu-Rendern).
 *  opts: onChange(zoomed), onBusy(bool), onTap() (Antippen bei 1×), scrollY (1-Finger-Scrollen bei 1× erlauben), gestureTarget (iOS-Seitenzoom sperren).
 *  opts.layer: transparente Gestenebene über dem Medium (fängt die Events statt Video/ha-camera-stream).
 *  Zoom-Pille `.zpill` im wrap zeigt die Skala kurz an. */
function attachZoom(wrap, inner, st, opts = {}) {
  const pts = new Map(); // pointerId -> {x,y}
  let prev = null, tap = null, lastTap = null, tapTimer = null, zoomed = null, pillTimer = null, animTimer = null, lastS = st.s;
  const pill = wrap.querySelector(".zpill");
  const rel = (e) => { const r = wrap.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  // Sichtbares Videorechteck (object-fit: contain) aus Medien-Größe; ha-camera-stream: Video im Shadow-DOM, sonst 16:9
  const rect = () => {
    const v = findVideo(inner), m = v && v.videoWidth ? v : inner.querySelector("img") || v;
    return contentRect(wrap.clientWidth, wrap.clientHeight, m && (m.videoWidth || m.naturalWidth), m && (m.videoHeight || m.naturalHeight));
  };
  const apply = (anim) => {
    Object.assign(st, clampPan(st, wrap.clientWidth, wrap.clientHeight, rect()));
    if (anim) { inner.style.transition = "transform .2s"; clearTimeout(animTimer); animTimer = setTimeout(() => { inner.style.transition = ""; }, 220); }
    else if (!animTimer) inner.style.transition = "";
    inner.style.transform = st.s > 1 ? `translate(${st.x}px,${st.y}px) scale(${st.s})` : "";
    const z = st.s > 1;
    wrap.classList.toggle("zoomed", z);
    wrap.style.touchAction = (opts.layer || wrap).style.touchAction = opts.scrollY && !z ? "pan-y" : "none";
    if (pill && st.s !== lastS) {
      pill.textContent = fmtZoom(st.s); pill.classList.add("show");
      clearTimeout(pillTimer); pillTimer = setTimeout(() => pill.classList.remove("show"), 1500);
    }
    lastS = st.s;
    if (z !== zoomed) { zoomed = z; if (opts.onChange) opts.onChange(z); }
  };
  const set = (n, anim) => { Object.assign(st, n); apply(anim); };
  const zoomBy = (f, px, py, anim) => set(zoomAt(st, f, px, py, wrap.clientWidth, wrap.clientHeight, rect()), anim);
  const busy = (b) => { if (opts.onBusy) opts.onBusy(b); };
  const ctl = (e) => e.target.closest && e.target.closest(".zctl");
  wrap.addEventListener("pointerdown", (e) => {
    if (ctl(e)) return;
    pts.set(e.pointerId, rel(e));
    busy(true);
    if (pts.size === 2) { prev = [...pts.values()].slice(0, 2); tap = null; }
    else if (pts.size === 1) tap = { t: Date.now(), ...rel(e), moved: 0 };
    if (pts.size === 2 || st.s > 1) { try { wrap.setPointerCapture(e.pointerId); } catch (x) { /* egal */ } }
  });
  wrap.addEventListener("pointermove", (e) => {
    const o = pts.get(e.pointerId);
    if (!o) return;
    const n = rel(e);
    pts.set(e.pointerId, n);
    if (pts.size >= 2) {
      const cur = [...pts.values()].slice(0, 2);
      const p = pinchStep(prev, cur);
      // Fokus = vorheriger Mittelpunkt, danach Mittelpunkt-Verschiebung: Inhalt bleibt unter den Fingern
      const f = pinchFocus(prev[0], prev[1], rect());
      const z = zoomAt(st, p.k, f.x, f.y, wrap.clientWidth, wrap.clientHeight, rect());
      set({ s: z.s, x: z.x + p.dx, y: z.y + p.dy });
      prev = cur; e.preventDefault();
    } else if (st.s > 1) {
      set({ x: st.x + n.x - o.x, y: st.y + n.y - o.y }); e.preventDefault();
    }
    if (tap) tap.moved = Math.max(tap.moved, Math.hypot(n.x - tap.x, n.y - tap.y));
  });
  const end = (e) => {
    if (!pts.has(e.pointerId)) return;
    pts.delete(e.pointerId);
    if (pts.size === 0) {
      if (e.type === "pointerup" && tap && tap.moved < 20 && Date.now() - tap.t < 300) {
        if (lastTap && tap.t - lastTap.t < 300 && Math.hypot(tap.x - lastTap.x, tap.y - lastTap.y) < 20) {
          clearTimeout(tapTimer); lastTap = null;
          if (st.s > 1) set({ s: 1, x: 0, y: 0 }, true); else zoomBy(ZOOM_DOUBLE, tap.x, tap.y, true);
        } else {
          lastTap = tap;
          if (opts.onTap && st.s <= 1) { clearTimeout(tapTimer); tapTimer = setTimeout(opts.onTap, 300); } // erst nach Ablauf des Doppeltipp-Fensters
        }
      }
      tap = null; busy(false);
    } else if (pts.size === 1) prev = null;
  };
  wrap.addEventListener("pointerup", end);
  wrap.addEventListener("pointercancel", end);
  wrap.addEventListener("wheel", (e) => {
    // Bei 1× scrollt das Mausrad die Seite; Zoom nur per Strg/Trackpad-Pinch (ctrlKey) oder wenn schon gezoomt
    if (st.s <= 1 && !e.ctrlKey) return;
    e.preventDefault();
    const r = wrap.getBoundingClientRect();
    zoomBy(e.ctrlKey ? Math.exp(-e.deltaY * 0.01) : e.deltaY < 0 ? ZOOM_WHEEL : 1 / ZOOM_WHEEL, e.clientX - r.left, e.clientY - r.top);
  }, { passive: false });
  const noGesture = (e) => e.preventDefault();
  [opts.gestureTarget || wrap].forEach((t) => ["gesturestart", "gesturechange", "gestureend"].forEach((n) => t.addEventListener(n, noGesture)));
  const reset = () => set({ s: 1, x: 0, y: 0 }, true);
  apply();
  return { reset, apply };
}

class KameraZentralePanel extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._cameras = null;
    this._error = "";
    this._cam = null; // device_id der Detailansicht
    this._tab = "live";
    this._clips = null; // {folder, clips} | {error}
    this._clipSrc = "";
    this._det = null; // {cam, data}|{cam, error}
    this._timer = null;
    this._params = new URLSearchParams(location.search);
    this._ptzMove = null; // aktive PTZ-Bewegung {stop, t0}
    this._ptzSpeed = 25;
    this._page = null; // "links" = Verbund-Seite
    this._links = null; // Regelliste | {error}
    this._sheet = null; // Entwurf der Kopplung im Bottom-Sheet
    this._at = null; // Push-Link: {at, deadline, state: "wait"|"none"}
    this._atTimer = null;
    this._clipNote = "";
    this._thumbs = new Map(); // "ordner|datei|quelle" -> {url, t}
    this._all = null; // "Alle Aufnahmen": {clips, errors} | {error}
    this._onset = {}; // Auslöser-Entität -> Zeitpunkt des letzten „on“ (ms)
    this._trigSig = null; // Signatur der Clip-Auslöser (Änderung -> sofort nachladen)
    this._lastLoad = 0;
    this._hot = new Map(); // neue Clips: Dateiname -> Ablauf der Hervorhebung (ms)
    this._refreshing = false;
    this._onVis = () => {
      if (document.hidden) { this._ptzEnd(true); clearTimeout(this._atTimer); this._liveStop(); }
      else {
        this._autoReload(true);
        if (this._at && this._at.state === "wait") this._atPoll();
        if (this._cam && this._tab === "live") this._mountStream();
      }
    };
  }

  set hass(hass) {
    const first = !this._hass;
    this._hass = hass;
    if (first) this._load();
    else {
      this._updateValues();
      const sig = this._trigSignature();
      if (this._trigSig !== null && sig !== this._trigSig) this._autoReload(true);
      this._trigSig = sig;
    }
  }

  // ---------- Live-Aktualisierung der Aufnahmen (v0.15.0) ----------

  _clipView() { return this._page === "all" || (this._cam && this._tab === "aufnahmen" && !this._page); }

  /** Clip-Auslöser je Kamera aus hass.states -> Eingabe für pendingClips. */
  _triggers() {
    const out = [];
    (this._cameras || []).forEach((cam) => {
      const ent = cam.groups.flatMap((g) => g.entities).find((e) => e.translation_key === "clip_trigger");
      const st = ent && this._hass && this._hass.states[ent.entity_id];
      if (!st || st.state === "unavailable" || st.state === "unknown") return;
      const changed = Date.parse(st.last_changed);
      if (!(changed > 0)) return;
      const on = st.state === "on";
      if (on) this._onset[ent.entity_id] = changed;
      const o = this._onset[ent.entity_id];
      // „aus“ ohne selbst beobachtetes „an“ (z. B. HA-Neustart setzt last_changed neu) ist kein Auslöser
      if (!on && !o) return;
      out.push({ camera_id: cam.id, camera_name: cam.name, on, changed, since: o && o <= changed ? o : changed, type: st.attributes.type });
    });
    return out;
  }

  _trigSignature() { return this._triggers().map((t) => `${t.camera_id}:${t.on}:${t.changed}`).join("|"); }

  /** Platzhalter für die gerade angezeigte Ansicht (Kamera-Reiter: nur diese Kamera; „Alle“: Auswahl). */
  _pending() {
    if (!this._clipView()) return [];
    let trig = this._triggers(), clips;
    if (this._page === "all") {
      const sel = this._allSel();
      trig = this._allVerbund() ? [] : trig.filter((t) => !sel.length || sel.includes(t.camera_id));
      clips = (this._all && this._all.clips) || [];
    } else {
      trig = trig.filter((t) => t.camera_id === this._cam);
      clips = (this._clips && this._clips.clips) || [];
    }
    if (!trig.length || (this._page === "all" ? !this._all || this._all.error : !this._clips || this._clips.error)) return [];
    return pendingClips(trig, clips, Date.now());
  }

  /** Timer-Tick (alle 2 s): nachladen, wenn das Intervall abgelaufen ist; force = sofort (aber nur bei Sichtbarkeit). */
  _autoReload(force = false) {
    if (!this._hass || !this._clipView()) return;
    const iv = refreshInterval(this._pending(), !document.hidden);
    if (iv === null) return;
    if (force || Date.now() - this._lastLoad >= iv) this._reload();
  }

  /** Stilles Nachladen ohne Lade-Zustand; Scrollposition bleibt, neue Clips werden kurz hervorgehoben. */
  async _reload() {
    if (this._reloading || !this._clipView()) return;
    this._reloading = true;
    this._setSpin(true);
    const all = this._page === "all", cam = this._cam;
    try {
      const res = all ? await this._hass.callWS({ type: `${DOMAIN}/clips/all` })
        : await this._hass.callWS({ type: `${DOMAIN}/clips/list`, camera_id: cam });
      if (all !== (this._page === "all") || (!all && cam !== this._cam)) return; // Ansicht gewechselt
      const old = all ? this._all : this._clips;
      const names = (r) => ((r && r.clips) || []).map((x) => x.filename).join("|");
      const oldSet = new Set(((old && old.clips) || []).map((x) => x.filename));
      const fresh = ((res && res.clips) || []).filter((x) => !oldSet.has(x.filename));
      const changed = names(old) !== names(res);
      const sig = this._pendSig();
      if (all) this._all = res; else this._clips = res;
      if (old && !old.error) fresh.forEach((x) => this._hot.set(x.filename, Date.now() + 2000));
      if (changed || sig !== this._pendSig()) this._renderKeepScroll();
      setTimeout(() => this.shadowRoot.querySelectorAll("li.new").forEach((li) => {
        if (!(this._hot.get(li.dataset.clip) > Date.now())) li.classList.remove("new");
      }), 2100);
    } catch (e) { /* nächster Versuch beim nächsten Tick */ }
    finally { this._lastLoad = Date.now(); this._reloading = false; this._setSpin(false); }
  }

  _pendSig() { return this._pending().map((p) => `${p.camera_id}:${p.state}:${p.since}`).join("|"); }

  _setSpin(on) {
    this._refreshing = on;
    this.shadowRoot.querySelectorAll("[data-refresh]").forEach((b) => b.classList.toggle("spin", on));
  }

  /** Pull-to-Refresh (Touch): am Listenanfang > 70 px herunterziehen. Passive Listener, scrollt HA weiter normal. */
  _ptrInit() {
    let y0 = null;
    const root = this.shadowRoot;
    const start = (e) => {
      const sc = scrollParent(this);
      y0 = this._clipView() && e.touches.length === 1 && (!sc || sc.scrollTop <= 0) ? e.touches[0].clientY : null;
    };
    const move = (e) => {
      if (y0 === null || !e.touches.length) return;
      if (e.touches[0].clientY - y0 > 70) { y0 = null; this._reload(); }
    };
    const end = () => { y0 = null; };
    root.addEventListener("touchstart", start, { passive: true });
    root.addEventListener("touchmove", move, { passive: true });
    root.addEventListener("touchend", end, { passive: true });
    return () => { root.removeEventListener("touchstart", start); root.removeEventListener("touchmove", move); root.removeEventListener("touchend", end); };
  }

  /** Neu rendern, ohne dass sichtbare Zeilen springen (neue Clips schieben Inhalt nach unten). */
  _renderKeepScroll() {
    const root = this.shadowRoot, sc = scrollParent(this);
    const rows = [...root.querySelectorAll("li[data-clip]")];
    const ref = sc && rows.find((li) => li.getBoundingClientRect().top >= 0);
    const key = ref && `${ref.dataset.folder}|${ref.dataset.clip}|${ref.dataset.src}`, top = ref && ref.getBoundingClientRect().top;
    this._render();
    if (!key) return;
    const li = [...root.querySelectorAll("li[data-clip]")].find((x) => `${x.dataset.folder}|${x.dataset.clip}|${x.dataset.src}` === key);
    if (li) sc.scrollTop += li.getBoundingClientRect().top - top;
  }

  connectedCallback() {
    this._timer = setInterval(() => { this._refreshImages(); this._autoReload(); }, REFRESH_MS);
    this._ptr = this._ptrInit();
    document.addEventListener("visibilitychange", this._onVis);
  }

  disconnectedCallback() {
    clearInterval(this._timer);
    this._ptr && this._ptr();
    document.removeEventListener("visibilitychange", this._onVis);
    this._ptzEnd(true);
    clearTimeout(this._atTimer);
    this._liveStop();
  }

  async _load() {
    try {
      const res = await this._hass.callWS({ type: `${DOMAIN}/cameras/list` });
      this._cameras = res.cameras;
      const pp = parsePushParams(location.search);
      const want = pp.camera;
      if (want && this._cameras.some((c) => c.id === want)) {
        this._cam = want;
        if (pp.at) {
          this._tab = "live";
          this._at = { at: pp.at, deadline: Date.now() + AT_TIMEOUT_MS, state: "wait", first: true };
          await this._loadClips();
          this._atEval();
          return;
        }
        if (pp.live) { this._tab = "live"; this._render(); return; }
        if (this._params.get("clip")) {
          this._tab = "aufnahmen";
          await this._loadClips();
          await this._play(this._params.get("clip"));
          return;
        }
      }
    } catch (e) {
      this._error = e.message || String(e);
    }
    this._render();
  }

  _camera() { return (this._cameras || []).find((c) => c.id === this._cam); }
  _state(eid) { return this._hass.states[eid]; }
  _lenses(cam) { return lensesOf(cam.groups.flatMap((g) => g.entities)); }
  _sortOldest() { try { return localStorage.getItem("kz_sort") === "old"; } catch (e) { return false; } }
  _lensGet(id) { try { return Number(localStorage.getItem(`kz_lens_${id}`)); } catch (e) { return NaN; } }
  _lensSet(id, i) { try { localStorage.setItem(`kz_lens_${id}`, String(i)); } catch (e) { /* egal */ } }
  /** Anzuzeigende Kamera-Entität: Live = gemerktes Objektiv, Übersicht (overview) = Weitwinkel (Index 0). */
  _liveEntity(cam, overview = false) {
    const ls = this._lenses(cam);
    const want = overview ? 0 : this._lensGet(cam.id);
    return ls.find((l) => l.index === want) || ls[0];
  }
  _selectLens(cam, idx) {
    this._lensSet(cam.id, idx);
    const live = this._liveEntity(cam);
    this._lzCtl && this._lzCtl.reset(); // Zoom beim Objektivwechsel zurücksetzen
    const box = this._streamBox();
    if (box && live) { box.innerHTML = this._streamInner(live); this._mountStream(); }
    this.shadowRoot.querySelectorAll("[data-lens]").forEach((b) => b.classList.toggle("act", Number(b.dataset.lens) === idx));
  }
  /** Zoom/Steuerkreuz benutzt -> Tele (Index 1), falls vorhanden. */
  _autoTele() {
    const cam = this._camera();
    if (!cam) return;
    const tele = this._lenses(cam).find((l) => l.index === 1);
    if (tele && this._liveEntity(cam).index !== 1) this._selectLens(cam, 1);
  }
  _streamBox() { const w = this.shadowRoot.getElementById("stream"); return w && w.querySelector(".zoomin"); }
  _streamInner(live) { return `<img class="big" data-live="${esc(live.entity_id)}" src="${esc(this._imgUrl(live.entity_id))}" alt="">`; }
  _imgUrl(eid) {
    const st = this._state(eid);
    const token = st && st.attributes.access_token;
    return token ? `/api/camera_proxy/${eid}?token=${encodeURIComponent(token)}&t=${Date.now()}` : "";
  }

  _refreshImages() {
    if (!this._hass || document.hidden) return;
    this.shadowRoot.querySelectorAll("img[data-cam]").forEach((img) => {
      const url = this._imgUrl(img.dataset.cam);
      if (url) img.src = url;
    });
  }

  async _loadClips() {
    this._clips = null;
    this._render();
    try {
      this._clips = await this._hass.callWS({ type: `${DOMAIN}/clips/list`, camera_id: this._cam });
    } catch (e) {
      this._clips = { error: e.message || String(e) };
    }
    this._lastLoad = Date.now();
    this._render();
  }

  /** Push-Link auswerten: Live + warten / Player / „fertig“-Leiste / kein Clip. */
  _atEval() {
    const a = this._at;
    if (!a) return;
    clearTimeout(this._atTimer);
    const c = this._clips;
    const v = c && c.error ? "none" : c && c.clips ? pushViewState(c.clips, a.at, Date.now(), a.deadline, !a.first) : "live_wait";
    if (v === "live_wait") {
      this._at = { ...a, first: false };
      this._render();
      if (!document.hidden) this._atTimer = setTimeout(() => this._atPoll(), AT_POLL_MS);
      return;
    }
    this._atUrl();
    if (v === "play") {
      this._at = null;
      this._clipNote = "";
      this._play(pickClip(c.clips, a.at).clip.filename);
    } else if (v === "ready") {
      this._at = { ...a, state: "ready", clip: pickClip(c.clips, a.at).clip };
      try { navigator.vibrate?.(15); } catch (e) { /* egal */ }
      this._render();
    } else {
      this._at = { ...a, state: "none" };
      this._render();
    }
  }

  async _atPoll() {
    const a = this._at;
    if (!a || a.state !== "wait" || !this._cam) return;
    try {
      this._clips = await this._hass.callWS({ type: `${DOMAIN}/clips/list`, camera_id: this._cam });
    } catch (e) { /* nächster Versuch in 5 s */ }
    if (this._at === a) this._atEval();
  }

  /** Warten beendet: Timer stoppen, at/clip aus URL entfernen, damit Neuladen nicht erneut wartet. */
  _atUrl() {
    clearTimeout(this._atTimer);
    this._params.delete("at"); this._params.delete("clip");
    try {
      const u = new URL(location.href);
      u.searchParams.delete("at"); u.searchParams.delete("clip");
      history.replaceState(history.state, "", u);
    } catch (e) { /* egal */ }
  }

  _atStop() { this._atUrl(); this._at = null; }

  /** Schmale Glas-Statusleiste über dem Live-Bild (Push-Link). */
  _atBarHtml() {
    const a = this._at;
    if (!a || this._tab !== "live") return "";
    const t = new Date(parseAt(a.at)).toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" });
    const x = `<button class="at-x" data-at-cancel aria-label="Schließen">✕</button>`;
    if (a.state === "wait") return `<div class="at-bar" id="at-wait"><span class="rec"></span><span class="at-txt">Aufnahme läuft · Bewegung ${esc(t)} · Clip folgt</span>${x}</div>`;
    if (a.state === "ready") return `<div class="at-bar ok"><span class="at-txt">Aufnahme fertig</span><button class="at-view" data-at-view>Ansehen</button>${x}</div>`;
    return `<div class="at-bar"><span class="at-txt">Kein Clip zu dieser Bewegung</span>${x}</div>`;
  }

  async _play(filename, source = "ftp", folder = this._clips && this._clips.folder, gesture = false) {
    try {
      const path = `/api/${DOMAIN}/clip/${encodeURIComponent(folder)}/${encodeURIComponent(filename)}${source === "verbund" ? "?source=verbund" : ""}`;
      const signed = await this._hass.callWS({ type: "auth/sign_path", path });
      this._clipSrc = signed.path;
      this._clipGesture = gesture;
      this._clipName = filename;
      this._clipSource = source;
      this._clipFolder = folder;
    } catch (e) {
      this._clipSrc = "";
      this._error = e.message || String(e);
    }
    this._render();
  }

  // ---------- Vorschaubilder ----------

  _thumbKey(x, folder) { return `${folder}|${x.filename.replace(/\.mp4$/, ".jpg")}|${x.source || "ftp"}`; }

  /** <img data-thumb> mit signierten URLs füllen (bis THUMB_MAX gleichzeitig, parallel, nur Sichtbares im DOM). */
  async _thumbPass() {
    if (!this._hass) return;
    const imgs = [...this.shadowRoot.querySelectorAll("img[data-thumb]")];
    const now = Date.now();
    const apply = () => imgs.forEach((img) => {
      const e = this._thumbs.get(img.dataset.thumb);
      if (e && img.isConnected && img.getAttribute("src") !== e.url) img.src = e.url;
    });
    const missing = [...new Set(imgs.map((i) => i.dataset.thumb))]
      .filter((k) => { const e = this._thumbs.get(k); return !e || now - e.t > THUMB_TTL_MS; }).slice(0, THUMB_MAX);
    apply();
    await Promise.all(missing.map(async (k) => {
      const [folder, file, src] = k.split("|");
      const path = `/api/${DOMAIN}/clip/${encodeURIComponent(folder)}/${encodeURIComponent(file)}${src === "verbund" ? "?source=verbund" : ""}`;
      try {
        const signed = await this._hass.callWS({ type: "auth/sign_path", path, expires: 3600 });
        this._thumbs.set(k, { url: signed.path, t: Date.now() });
      } catch (e) { this._thumbs.set(k, { url: "", t: Date.now() }); }
    }));
    if (missing.length) apply();
  }

  /** Vorschaubild 16:9 mit Platzhalter (kein thumb -> nur Platzhalter). */
  _thumbHtml(x, folder) {
    return `<span class="thumb"><ha-icon icon="mdi:cctv"></ha-icon>${x.thumb ? `<img data-thumb="${esc(this._thumbKey(x, folder))}" loading="lazy" alt="">` : ""}</span>`;
  }

  // ---------- Alle Aufnahmen ----------

  _allSel() { try { const v = JSON.parse(localStorage.getItem("kz_all_sel") || "[]"); return Array.isArray(v) ? v : []; } catch (e) { return []; } }
  _typeFilter() { try { const v = JSON.parse(localStorage.getItem("kz_type_filter") || "null"); return Array.isArray(v) ? v : null; } catch (e) { return null; } }
  _hideMotion() { return lsGet("kz_hide_motion") === "1"; }
  _typed(clips) { return filterByTypes(clips, this._typeFilter(), this._hideMotion()); }
  _typeBar() {
    const f = this._typeFilter();
    const chips = TYPE_FILTERS.map(([k, label]) => `<button class="tchip${!f || f.includes(k) ? " act" : ""}" data-tf="${k}">${esc(label)}</button>`).join("");
    return `<div class="tbar"><div class="tchips">${chips}</div><label class="thide"><input type="checkbox" data-hidemo${this._hideMotion() ? " checked" : ""}> Nur Bewegung ausblenden</label></div>`;
  }
  _typeIcons(types) {
    const t = iconTypes(types);
    if (!t.length) return `<ha-icon class="ti unk" icon="mdi:help-circle-outline" title="Unbekannt"></ha-icon>`;
    return t.map((k) => `<ha-icon class="ti ti-${k}" icon="mdi:${TYPE_ICONS[k][0]}" title="${TYPE_ICONS[k][1]}"></ha-icon>`).join("");
  }
  _allVerbund() { try { return localStorage.getItem("kz_all_verbund") === "1"; } catch (e) { return false; } }
  _camColor(id) { const i = (this._cameras || []).findIndex((c) => c.id === id); return CAM_COLORS[(i < 0 ? 0 : i) % CAM_COLORS.length]; }

  async _loadAll() {
    this._all = null;
    this._render();
    try {
      this._all = await this._hass.callWS({ type: `${DOMAIN}/clips/all` });
    } catch (e) {
      this._all = { error: e.message || String(e) };
    }
    this._lastLoad = Date.now();
    this._render();
  }

  _allShown() {
    const sel = this._allSel(), onlyV = this._allVerbund();
    return this._typed((this._all && this._all.clips) || []).filter((x) => (!sel.length || sel.includes(x.camera_id)) && (!onlyV || x.source === "verbund"));
  }

  _allHtml() {
    const head = `<div class="head"><button class="back-btn" data-all-back>‹ Kameras</button><div class="head-title"><h1>Aufnahmen</h1></div></div>`;
    const a = this._all;
    if (!a) return `${head}<p class="muted">Lade Aufnahmen …</p>`;
    if (a.error) return `${head}<p class="err">${esc(a.error)}</p>`;
    const sel = this._allSel();
    const onlyV = this._allVerbund();
    const cams = visibleCameras(this._cameras).filter((c) => c.has_camera !== false);
    const chip = (attr, label, act, color) => `<button class="chip${act ? " act" : ""}" ${attr}>${color ? `<span class="cdot" style="background:${color}"></span>` : ""}${esc(label)}</button>`;
    const chips = `<div class="chips">${chip("data-all-clear", "Alle", !sel.length && !onlyV)}${
      cams.map((c) => chip(`data-all-cam="${esc(c.id)}"`, c.name, sel.includes(c.id), this._camColor(c.id))).join("")}${
      chip("data-all-verbund", "Nur Verbund", onlyV)}</div>`;
    const oldest = this._sortOldest();
    const sortBar = this._sortBar(oldest);
    const shown = this._allShown();
    const errs = (a.errors || []).map((e) => {
      const c = (this._cameras || []).find((k) => k.id === e.camera_id);
      return `<p class="err">${esc(c ? c.name : e.camera_id)}: ${esc(e.message)}</p>`;
    }).join("");
    const grouped = groupByDay(shown, oldest);
    const pend = this._pending();
    const list = shown.length || pend.length ? this._dayList(grouped, pend, oldest, (x) => this._clipRow(x, x.folder, true), true) : `<p class="muted">Keine Aufnahmen.</p>`;
    return `${head}${chips}${this._typeBar()}${sortBar}${errs}<div class="clips-container">${list}</div>`;
  }

  _sortBar(oldest) {
    return `<div class="sortrow"><div class="seg sort-seg"><button class="${oldest ? "" : "act"}" data-sort="new">Neueste zuerst</button><button class="${oldest ? "act" : ""}" data-sort="old">Älteste zuerst</button></div><button class="refresh-btn${this._refreshing ? " spin" : ""}" data-refresh aria-label="Aktualisieren" title="Aktualisieren"><ha-icon icon="mdi:refresh"></ha-icon></button></div>`;
  }

  /** Platzhalter-Zeile „Aufnahme läuft“ / „Wird verarbeitet“ / „Clip noch nicht da“. */
  _pendRow(p, withCam) {
    const txt = { recording: "Aufnahme läuft …", processing: "Wird verarbeitet …", stale: "Clip noch nicht da" }[p.state];
    const pill = withCam ? `<span class="cam-pill" style="background:${this._camColor(p.camera_id)}">${esc(p.camera_name)}</span>` : "";
    const time = fmtTime(new Date(p.since).toISOString()).split(" ")[1];
    return `<li class="pend${p.state === "stale" ? " stale" : ""}"><span class="thumb">${p.state === "stale" ? `<ha-icon icon="mdi:video-off-outline"></ha-icon>` : `<span class="pspin"></span>`}</span><span class="clip-info"><span class="trow"><span class="time">${esc(time)}</span><span class="ticons">${this._typeIcons(p.type ? [p.type] : [])}</span></span><span class="clip-tags">${pill}</span><span class="file">${txt}</span></span></li>`;
  }

  /** Tagesgruppen als HTML; Platzhalter stehen in „Heute“ an der „neuesten“ Position (Anfang bzw. Ende). */
  _dayList(grouped, pend, oldest, rowOf, withCam) {
    const today = fmtDate(new Date().toISOString());
    const prow = pend.map((p) => this._pendRow(p, withCam)).join("");
    const keys = Object.keys(grouped);
    if (pend.length && !keys.includes(today)) { if (oldest) keys.push(today); else keys.unshift(today); }
    return keys.map((day) => {
      const rows = (grouped[day] || []).map(rowOf).join("");
      const body = day === today && pend.length ? (oldest ? rows + prow : prow + rows) : rows;
      return `<div class="day-group"><h3>${day}</h3><ul class="clips-list">${body}</ul></div>`;
    }).join("");
  }

  /** Eine Clip-Zeile (Vorschaubild, Uhrzeit, optional Kamera-Pille, Verbund-Badge). */
  _clipRow(x, folder, withCam) {
    const src = x.source || "ftp";
    const badge = src === "verbund" ? `<span class="badge"><ha-icon icon="mdi:link-variant"></ha-icon>Verbund</span>` : "";
    const pill = withCam ? `<span class="cam-pill" style="background:${this._camColor(x.camera_id)}">${esc(x.camera_name)}</span>` : "";
    const act = x.filename === this._clipName && src === (this._clipSource || "ftp") && folder === this._clipFolder;
    const it = iconTypes(x.types), cls = it.includes("visitor") || it.includes("people") ? " hl" : it.length === 1 && it[0] === "md" ? " mo" : "";
    const nw = this._hot.get(x.filename) > Date.now() ? " new" : "";
    return `<li class="${act ? "act" : ""}${cls}${nw}" data-clip="${esc(x.filename)}" data-src="${src}" data-folder="${esc(folder)}">${this._thumbHtml(x, folder)}<span class="clip-info"><span class="trow"><span class="time">${esc(fmtTime(x.time).split(" ")[1])}</span><span class="ticons">${this._typeIcons(x.types)}</span></span><span class="clip-tags">${pill}${badge}</span>${withCam ? "" : `<span class="file">${esc(x.filename)}</span>`}</span></li>`;
  }

  // ---------- Player (v0.11.1): persistentes Overlay in #player-host ----------

  /** Geordnete Clip-Liste, wie sie gerade angezeigt wird (Kamera-Reiter oder „Alle Aufnahmen“, gefiltert), mit folder + camera_name. */
  _navList() {
    const oldest = this._sortOldest();
    let clips = [];
    if (this._cam && this._clips && this._clips.clips) {
      const cam = this._camera();
      clips = this._typed(this._clips.clips).map((x) => ({ ...x, folder: this._clips.folder, camera_name: x.camera_name || (cam && cam.name) || "" }));
    } else if (this._page === "all") clips = this._allShown();
    return Object.values(groupByDay(clips, oldest)).flat();
  }

  /** Overlay aufbauen/entfernen/aktualisieren passend zu this._clipSrc (nach jedem _render). */
  _syncPlayer() {
    if (!this._clipSrc) {
      if (this._pl) { this._pl.destroy(); this._pl = null; }
      return;
    }
    if (!this._pl) this._pl = this._buildPlayer(this.shadowRoot.getElementById("player-host"));
    this._pl.load();
  }

  _buildPlayer(host) {
    const svg = (d, extra = "") => `<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}${extra}</svg>`;
    const I = {
      play: `<svg viewBox="0 0 24 24" width="100%" height="100%" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>`,
      pause: `<svg viewBox="0 0 24 24" width="100%" height="100%" fill="currentColor" aria-hidden="true"><path d="M6 5h4v14H6zM14 5h4v14h-4z"/></svg>`,
      back: `<svg viewBox="0 0 24 24" width="100%" height="100%" fill="currentColor" aria-hidden="true"><path d="M12 5V2L7 6l5 4V7a6 6 0 1 1-6 6H4a8 8 0 1 0 8-8z"/><text x="12" y="16.5" font-size="7" font-weight="700" text-anchor="middle">10</text></svg>`,
      fwd: `<svg viewBox="0 0 24 24" width="100%" height="100%" fill="currentColor" aria-hidden="true"><path transform="translate(24,0) scale(-1,1)" d="M12 5V2L7 6l5 4V7a6 6 0 1 1-6 6H4a8 8 0 1 0 8-8z"/><text x="12" y="16.5" font-size="7" font-weight="700" text-anchor="middle">10</text></svg>`,
      close: svg(`<path d="M6 6l12 12M18 6L6 18"/>`),
      vol: svg(`<path d="M3 9v6h4l5 5V4L7 9H3z"/><path d="M16 9a4 4 0 0 1 0 6M18.5 6.5a8 8 0 0 1 0 11"/>`),
      mute: svg(`<path d="M3 9v6h4l5 5V4L7 9H3z"/><path d="M16 9l5 6M21 9l-5 6"/>`),
      dl: svg(`<path d="M12 3v12m0 0l-4-4m4 4l4-4M5 20h14"/>`),
      fs: svg(`<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>`),
      zoom: svg(`<circle cx="11" cy="11" r="7"/><path d="M21 21l-4.5-4.5M8 11h6"/>`),
      chev: (l) => svg(l ? `<path d="M15 5l-7 7 7 7"/>` : `<path d="M9 5l7 7-7 7"/>`),
    };
    host.innerHTML = `<div class="pm" id="player-modal">
      <div class="pm-head"><div class="pm-title"><div class="pm-row"><b data-ptitle></b><span class="ticons" data-picons></span></div><span data-psub></span></div><button type="button" class="pm-x" data-pclose aria-label="Schließen">${I.close}</button></div>
      <div class="pm-stage">
        <div class="zoomwrap" id="player-zoom"><div class="zoomin"><video playsinline webkit-playsinline preload="auto"></video></div><span class="zpill"></span></div>
        <button type="button" class="pm-unmute" data-punmute hidden aria-label="Ton an">${I.mute}<span>Ton an</span></button>
        <div class="pm-ctl show">
          <button type="button" class="pm-skip" data-pback aria-label="10 Sekunden zurück">${I.back}</button>
          <button type="button" class="pm-play" data-pplay aria-label="Wiedergabe/Pause"><span class="pm-ico">${I.play}</span><span class="pm-spin" data-pspin></span></button>
          <button type="button" class="pm-skip" data-pfwd aria-label="10 Sekunden vor">${I.fwd}</button>
        </div>
        <div class="pm-err" data-perr hidden>Video konnte nicht geladen werden.</div>
        <div class="pm-err pm-slow" data-pslow hidden>Video lädt langsam – Verbindung prüfen<button type="button" data-pretry>Erneut versuchen</button></div>
        <span class="pm-hint l" data-phl>${I.chev(true)}</span><span class="pm-hint r" data-phr>${I.chev(false)}</span>
      </div>
      <div class="pm-bottom">
        <div class="pm-seek" data-pseek><div class="pm-track"><div class="pm-buf"></div><div class="pm-fill"></div></div><div class="pm-knob"></div><div class="pm-bubble">0:00</div></div>
        <div class="pm-times"><span data-pcur>0:00</span><span data-prem>-0:00</span></div>
        <div class="pm-actions">
          <button type="button" data-pmute aria-label="Stumm"></button>
          <button type="button" class="pm-txt" data-prate aria-label="Geschwindigkeit">1×</button>
          <button type="button" data-pzreset aria-label="Zoom 1×" hidden>${I.zoom}</button>
          <a data-pdl download aria-label="Download">${I.dl}</a>
          <button type="button" data-pfs aria-label="Vollbild">${I.fs}</button>
        </div>
      </div>
    </div>`;
    const modal = host.querySelector("#player-modal"), pz = host.querySelector("#player-zoom"), stage = host.querySelector(".pm-stage");
    const video = pz.querySelector("video");
    const q = (s) => modal.querySelector(s);
    const ctl = q(".pm-ctl"), playBtn = q("[data-pplay]"), seekEl = q("[data-pseek]"), bubble = q(".pm-bubble");
    const fill = q(".pm-fill"), buf = q(".pm-buf"), knob = q(".pm-knob");
    const spin = q("[data-pspin]"), err = q("[data-perr]"), muteBtn = q("[data-pmute]"), unmuteBtn = q("[data-punmute]"), slow = q("[data-pslow]"), rateBtn = q("[data-prate]"), zreset = q("[data-pzreset]");
    document.body.style.overscrollBehavior = "contain"; // Seite hinter dem Overlay nicht scrollen/gummibandeln

    // Stumm/Tempo merken (überlebt Neuaufbau und App-Neustart)
    const savedMuted = () => lsGet("kz_muted") === "1"; // nur bei manueller Änderung geschrieben
    video.muted = savedMuted();
    let rate = Number(lsGet("kz_rate")); if (!PLAYER_RATES.includes(rate)) rate = 1;
    const applyRate = () => { video.defaultPlaybackRate = rate; video.playbackRate = rate; rateBtn.textContent = fmtRate(rate); };
    const showMute = () => { muteBtn.innerHTML = video.muted ? I.mute : I.vol; muteBtn.classList.toggle("on", video.muted); };
    applyRate(); showMute();

    // Overlay-Steuerung: blendet bei Wiedergabe nach 2,5 s aus
    let hideT = 0, drag = false;
    const showCtl = () => {
      ctl.classList.add("show"); clearTimeout(hideT);
      if (!video.paused && !drag) hideT = setTimeout(() => ctl.classList.remove("show"), 2500);
    };
    const toggleCtl = () => { if (ctl.classList.contains("show")) { clearTimeout(hideT); ctl.classList.remove("show"); } else showCtl(); };
    const toggle = () => {
      if (video.paused) { if (manual) { manual = false; video.muted = savedMuted(); unmuteBtn.hidden = true; showMute(); armSlow(); spin.hidden = false; } video.play().catch(() => {}); }
      else video.pause();
      showCtl();
    };
    const jump = (d) => { video.currentTime = Math.min(video.duration || 0, Math.max(0, video.currentTime + d)); showCtl(); };

    // Zeitleiste
    let dragT = 0;
    const paint = () => {
      const dur = video.duration || 0, cur = drag ? dragT : video.currentTime || 0;
      const pct = dur ? Math.min(100, (cur / dur) * 100) : 0;
      fill.style.width = `${pct}%`; knob.style.left = `${pct}%`; bubble.style.left = `${pct}%`;
      let end = 0;
      for (let i = 0; i < video.buffered.length; i++) if (video.buffered.start(i) <= cur + 0.5) end = Math.max(end, video.buffered.end(i));
      buf.style.width = `${dur ? Math.min(100, (end / dur) * 100) : 0}%`;
      q("[data-pcur]").textContent = fmtClock(cur); q("[data-prem]").textContent = fmtRemaining(cur, dur);
      bubble.textContent = fmtClock(cur);
    };
    let pend = null, lastSeek = 0, raf = 0, wasPlaying = false;
    const pump = () => {
      raf = 0;
      if (pend == null) return;
      if (video.fastSeek) { video.fastSeek(pend); pend = null; }
      else if (performance.now() - lastSeek >= 80) { video.currentTime = pend; lastSeek = performance.now(); pend = null; }
      if (pend != null) raf = requestAnimationFrame(pump);
    };
    const dragTo = (e) => {
      const r = seekEl.getBoundingClientRect();
      dragT = seekTime(e.clientX, r.left, r.width, video.duration);
      pend = dragT; if (!raf) raf = requestAnimationFrame(pump);
      paint();
    };
    seekEl.addEventListener("pointerdown", (e) => {
      if (!video.duration) return;
      try { seekEl.setPointerCapture(e.pointerId); } catch (x) { /* egal */ }
      wasPlaying = !video.paused; video.pause();
      drag = true; seekEl.classList.add("drag"); showCtl(); dragTo(e); e.preventDefault();
    });
    seekEl.addEventListener("pointermove", (e) => { if (drag) dragTo(e); });
    const seekEnd = (e) => {
      if (!drag) return;
      drag = false; seekEl.classList.remove("drag"); pend = null;
      if (e.type === "pointerup") video.currentTime = dragT; // exakt setzen
      if (wasPlaying) video.play().catch(() => {});
      paint(); showCtl();
    };
    seekEl.addEventListener("pointerup", seekEnd);
    seekEl.addEventListener("pointercancel", seekEnd);

    // Zoom (v0.10) + Tippen blendet Steuerung ein/aus
    this._pz = this._pz || { s: 1, x: 0, y: 0 };
    const st = this._pz;
    const z = attachZoom(pz, pz.querySelector(".zoomin"), st, { gestureTarget: modal, onTap: toggleCtl, onChange: (on) => { zreset.hidden = !on; } });
    zreset.addEventListener("click", z.reset);

    // Wischen bei 1×: nach unten = schließen, links/rechts = anderer Clip
    const close = () => { this._clipSrc = ""; this._clipName = ""; this._clipNote = ""; this._render(); };
    const cur = () => ({ filename: this._clipName, source: this._clipSource || "ftp", folder: this._clipFolder });
    const settle = (ms = 0.18) => { stage.style.transition = `transform ${ms}s, opacity ${ms}s`; stage.style.transform = ""; stage.style.opacity = ""; modal.style.background = ""; };
    const go = async (step) => {
      const n = neighborClip(this._navList(), cur(), step);
      if (!n) { settle(); return; }
      const out = step > 0 ? -1 : 1;
      stage.style.transition = "transform .16s, opacity .16s";
      stage.style.transform = `translateX(${out * 100}%)`; stage.style.opacity = "0";
      await new Promise((r) => setTimeout(r, 160));
      await this._play(n.filename, n.source, n.folder, true);
      stage.style.transition = "none"; stage.style.transform = `translateX(${-out * 40}%)`;
      requestAnimationFrame(() => requestAnimationFrame(() => settle()));
    };
    let sw = null;
    pz.addEventListener("pointerdown", (e) => {
      if (st.s > 1 || sw) { sw = null; settle(0); return; }
      sw = { id: e.pointerId, x: e.clientX, y: e.clientY, axis: null, dx: 0, dy: 0 };
    });
    pz.addEventListener("pointermove", (e) => {
      if (!sw || e.pointerId !== sw.id) return;
      if (st.s > 1) { sw = null; settle(0); return; }
      sw.dx = e.clientX - sw.x; sw.dy = e.clientY - sw.y;
      if (!sw.axis && Math.hypot(sw.dx, sw.dy) > 10) sw.axis = Math.abs(sw.dx) > Math.abs(sw.dy) ? "x" : "y";
      stage.style.transition = "none";
      if (sw.axis === "x") { stage.style.transform = `translateX(${sw.dx}px)`; stage.style.opacity = String(1 - Math.min(0.6, Math.abs(sw.dx) / 400)); }
      else if (sw.axis === "y" && sw.dy > 0) {
        stage.style.transform = `translateY(${sw.dy}px) scale(${1 - Math.min(0.25, sw.dy / 1200)})`;
        modal.style.background = `rgba(0,0,0,${0.96 * (1 - Math.min(1, sw.dy / 400))})`;
      }
    });
    const swEnd = (e) => {
      if (!sw || e.pointerId !== sw.id) return;
      const { dx, dy } = sw; sw = null;
      const act = e.type === "pointerup" ? swipeAction(dx, dy, st.s > 1) : null;
      if (act === "close") {
        stage.style.transition = "transform .18s, opacity .18s"; stage.style.transform = `translateY(${innerHeight}px)`; stage.style.opacity = "0";
        setTimeout(close, 170);
      } else if (act) go(act === "next" ? 1 : -1);
      else settle();
    };
    pz.addEventListener("pointerup", swEnd);
    pz.addEventListener("pointercancel", swEnd);

    // Tasten (Desktop)
    const onKey = (e) => {
      if (e.target && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
      if (e.key === " ") { e.preventDefault(); toggle(); }
      else if (e.key === "ArrowLeft") { e.preventDefault(); jump(-10); }
      else if (e.key === "ArrowRight") { e.preventDefault(); jump(10); }
      else if (e.key === "Escape") close();
      else if (e.key === "f" || e.key === "F") fs();
    };
    document.addEventListener("keydown", onKey);

    const fs = () => {
      const f = modal.requestFullscreen || modal.webkitRequestFullscreen;
      if (f) f.call(modal); else if (video.webkitEnterFullscreen) video.webkitEnterFullscreen();
    };
    q("[data-pclose]").addEventListener("click", close);
    playBtn.addEventListener("click", toggle);
    q("[data-pback]").addEventListener("click", () => jump(-10));
    q("[data-pfwd]").addEventListener("click", () => jump(10));
    muteBtn.addEventListener("click", () => { video.muted = !video.muted; unmuteBtn.hidden = true; lsSet("kz_muted", video.muted ? "1" : "0"); showMute(); });
    rateBtn.addEventListener("click", () => { rate = PLAYER_RATES[(PLAYER_RATES.indexOf(rate) + 1) % PLAYER_RATES.length]; lsSet("kz_rate", String(rate)); applyRate(); });
    q("[data-pfs]").addEventListener("click", fs);

    const icon = () => { playBtn.querySelector(".pm-ico").innerHTML = video.paused ? I.play : I.pause; };
    video.addEventListener("play", () => { icon(); showCtl(); });
    video.addEventListener("pause", () => { icon(); if (!drag) { ctl.classList.add("show"); clearTimeout(hideT); } });
    video.addEventListener("timeupdate", paint);
    video.addEventListener("progress", paint);
    video.addEventListener("durationchange", paint);
    video.addEventListener("loadedmetadata", () => { applyRate(); paint(); });
    // Ladering nur bei angeforderter Wiedergabe; nach SLOW_MS ohne canplay Hinweis + Neuversuch
    let slowT = 0, manual = false;
    const ready = () => { clearTimeout(slowT); spin.hidden = true; slow.hidden = true; };
    const armSlow = () => { clearTimeout(slowT); slowT = setTimeout(() => { spin.hidden = true; slow.hidden = false; ctl.classList.add("show"); }, SLOW_MS); };
    const busy = () => { if (!manual && err.hidden) spin.hidden = false; };
    video.addEventListener("waiting", busy);
    video.addEventListener("stalled", busy);
    video.addEventListener("canplay", ready);
    video.addEventListener("playing", ready);
    video.addEventListener("error", () => { ready(); err.hidden = false; ctl.classList.add("show"); });
    unmuteBtn.addEventListener("click", () => { video.muted = false; unmuteBtn.hidden = true; showMute(); });
    q("[data-pretry]").addEventListener("click", () => this._play(this._clipName, this._clipSource, this._clipFolder, true));
    const start = async (gesture) => {
      manual = false; unmuteBtn.hidden = true; slow.hidden = true; spin.hidden = false; armSlow();
      video.muted = gesture ? savedMuted() : video.muted;
      const attempt = () => video.play().then(() => "ok", (e) => (e && e.name === "NotAllowedError" ? "blocked" : e && e.name === "AbortError" ? "aborted" : "failed"));
      let res = await attempt();
      if (res === "aborted") return; // neuer Clip hat übernommen
      let plan = autoplayPlan(gesture, res);
      if (plan === "muted") {
        const wasMuted = video.muted;
        video.muted = true; showMute();
        res = await attempt();
        if (res === "aborted") return;
        plan = res === "ok" ? "muted" : "manual";
        if (plan === "muted" && !wasMuted) unmuteBtn.hidden = false;
      }
      if (plan === "manual") { manual = true; ready(); video.muted = savedMuted(); showMute(); ctl.classList.add("show"); clearTimeout(hideT); }
      showMute();
    };
    icon();

    let loaded = "";
    return {
      /** Quelle/Kopfzeile an den aktuellen Zustand anpassen (Video-Element bleibt, nur bei neuem Clip neu laden). */
      load: () => {
        const cam = this._camera(), meta = this._navList().find((x) => x.filename === this._clipName && (x.source || "ftp") === (this._clipSource || "ftp") && x.folder === this._clipFolder);
        const name = (meta && meta.camera_name) || (cam && cam.name) || "";
        const when = meta ? `${fmtDate(meta.time)} ${new Date(meta.time).toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" })}` : "";
        q("[data-ptitle]").textContent = [name, when].filter(Boolean).join(" · ");
        q("[data-picons]").innerHTML = meta ? this._typeIcons(meta.types) : "";
        q("[data-psub]").textContent = this._clipNote || "";
        const dl = q("[data-pdl]"); dl.href = this._clipSrc; dl.setAttribute("download", this._clipName || "clip.mp4");
        const prev = neighborClip(this._navList(), cur(), -1), next = neighborClip(this._navList(), cur(), 1);
        if (loaded !== this._clipSrc) {
          loaded = this._clipSrc;
          Object.assign(st, { s: 1, x: 0, y: 0 }); z.apply();
          err.hidden = true; drag = false;
          video.src = this._clipSrc; applyRate();
          start(!!this._clipGesture);
          paint(); showCtl();
          for (const [sel, on] of [["[data-phl]", prev], ["[data-phr]", next]]) {
            const h = q(sel); h.classList.remove("flash"); if (on) { void h.offsetWidth; h.classList.add("flash"); }
          }
        }
      },
      destroy: () => {
        document.removeEventListener("keydown", onKey);
        clearTimeout(hideT); cancelAnimationFrame(raf);
        video.pause(); video.removeAttribute("src"); video.load();
        document.body.style.overscrollBehavior = "";
        host.innerHTML = "";
      },
    };
  }

  // ---------- Rendering ----------

  _render() {
    if (this._zoomBusy || this._fsOv) { this._renderLater = true; return; } // nie mitten in einer Geste neu aufbauen
    this._ptzEnd(true); // DOM wird ersetzt: pointerup käme nie an
    this._liveStop();
    const root = this.shadowRoot;
    let main = root.querySelector(".wrap");
    if (!main) { root.innerHTML = `<style>${STYLE}</style><div class="wrap"></div><div id="player-host"></div>`; main = root.querySelector(".wrap"); }
    main.innerHTML = this._html(); // #player-host bleibt unberührt: Video-Element läuft ungestört weiter
    this._bind();
    this._thumbPass();
    this._bindZoom();
    this._syncPlayer();
    if (this._cam && this._tab === "live") this._mountStream();
    this._updateValues();
  }

  _html() {
    if (this._error && !this._cameras) return `<p class="err">${esc(this._error)}</p>`;
    if (!this._cameras) return `<p class="muted">Lade Kameras …</p>`;
    const cam = this._camera();
    if (cam) return this._detailHtml(cam);
    if (this._page === "all") return this._allHtml();
    return this._page === "links" ? this._linksHtml() : this._overviewHtml();
  }

  _overviewHtml() {
    const head = `<div class="ov-head"><h1>Kameras</h1><div class="ov-btns"><button class="btn-pill ghost" data-all><ha-icon icon="mdi:filmstrip-box-multiple"></ha-icon> Aufnahmen</button><button class="btn-pill ghost" data-links><ha-icon icon="mdi:link-variant"></ha-icon> Verbund</button></div></div>`;
    const visible = visibleCameras(this._cameras);
    const hiddenList = this._cameras.filter((c) => c.hidden);
    if (!visible.length && !hiddenList.length) return `${head}<p class="muted">Keine Reolink-Kameras gefunden.</p>`;
    const tiles = visible.map((c) => {
      const live = this._liveEntity(c, true);
      const st = live && this._state(live.entity_id);
      const online = st && st.state !== "unavailable";
      return `<div class="tile" data-open="${esc(c.id)}">
        ${live ? `<img data-cam="${esc(live.entity_id)}" src="${esc(this._imgUrl(live.entity_id))}" alt="">` : `<div class="noimg">kein Bild</div>`}
        <div class="meta"><b>${esc(c.name)}</b><span class="dot ${online ? "on" : "off"}"></span>${online ? "online" : "offline"}</div>
      </div>`;
    });
    return `${head}<div class="grid">${tiles.join("")}</div>${this._hiddenHtml(hiddenList)}`;
  }

  _hiddenHtml(list) {
    if (!list.length) return "";
    const admin = this._isAdmin();
    const rows = list.map((c) => `<div class="pick-row"><span>${esc(c.name)} <span class="muted">${c.hidden_reason === "user" ? "von dir ausgeblendet" : "kein Kamerabild"}</span></span>${
      c.hidden_reason === "user" && admin ? `<button class="btn-pill ghost" data-unhide="${esc(c.id)}">Einblenden</button>` : ""}</div>`).join("");
    return `<details class="hidden-list"${this._hiddenOpen ? " open" : ""}><summary class="hint">Ausgeblendet (${list.length}) anzeigen</summary>${rows}</details>`;
  }

  async _setHidden(id, hidden) {
    try {
      await this._hass.callWS({ type: `${DOMAIN}/settings/set_hidden`, camera_id: id, hidden });
      const res = await this._hass.callWS({ type: `${DOMAIN}/cameras/list` });
      this._cameras = res.cameras;
    } catch (e) { this._error = e.message || String(e); }
    this._render();
  }

  _detailHtml(cam) {
    const keys = new Set(cam.groups.map((g) => g.key));
    const tabs = TABS.filter(([k]) => (k === "aufnahmen" ? true : keys.has(k)));
    if (!tabs.some(([k]) => k === this._tab)) this._tab = tabs[0][0];
    const nav = tabs.map(([k, l]) => `<button class="tab ${k === this._tab ? "act" : ""}" data-tab="${k}">${l}</button>`).join("");
    return `<div class="head"><button class="back-btn" data-back>‹ Kameras</button><div class="head-title"><h1>${esc(cam.name)}</h1>
      <p class="subhead">${esc(cam.model || "")} ${esc(cam.sw_version || "")}</p></div></div>
      ${this._isAdmin() ? `<div class="ctrls"><div class="ctrl"><label>In Übersicht anzeigen</label><div class="in"><label class="toggle-wrap"><input type="checkbox" class="toggle" data-show-ov${cam.hidden_reason === "user" ? "" : " checked"}${cam.hidden_reason === "no_camera" ? " disabled" : ""}><div class="toggle-track"></div></label></div></div></div>` : ""}
      <div class="tabs-seg">${nav}</div>
      ${this._error ? `<div class="toast err" id="toast-err">${esc(this._error)}</div>` : ""}
      <div class="body">${this._tabHtml(cam)}</div>`;
  }

  _tabHtml(cam) {
    if (this._tab === "live") {
      const live = this._liveEntity(cam);
      if (!live) return `<p class="muted">Keine Kamera-Entität.</p>`;
      const ptz = this._ptzHtml(cam);
      const lenses = this._lenses(cam);
      const seg = lenses.length > 1
        ? `<div class="seg lens-seg">${lenses.map((l) => `<button class="${l.index === live.index ? "act" : ""}" data-lens="${l.index}">${esc(l.label)}</button>`).join("")}</div>` : "";
      const stream = `${seg}<div class="atbox">${this._atBarHtml()}<div id="stream" class="zoomwrap"><div class="zoomin">${this._streamInner(live)}</div><span class="zpill"></span><div class="zgest"></div><span class="livepill" hidden></span><div class="zbar"><button class="zctl zreset" type="button" hidden>1×</button><button class="zctl zfs" type="button" aria-label="Vollbild">⛶</button><button class="zctl zx" type="button" aria-label="Vollbild schließen">✕</button></div></div></div><p class="zhint">Digitaler Zoom (Pinch/Doppeltippen) – der PTZ-Zoom bleibt eigenständig.</p>`;
      return ptz ? `<div class="live-wrap"><div>${stream}</div>${ptz}</div>` : stream;
    }
    if (this._tab === "aufnahmen") return this._clipsHtml();
    const g = cam.groups.find((x) => x.key === this._tab);
    if (!g) return "";

    if (this._tab === "erkennung") {
      const binaries = g.entities.filter((e) => e.domain === "binary_sensor");
      const others = g.entities.filter((e) => e.domain !== "binary_sensor");
      let html = "";
      if (binaries.length > 0) {
        html += `<div class="section"><h3>Live-Status</h3><div class="pills">${binaries.map((e) => this._ctrlHtml(e)).join("")}</div></div>`;
      }
      html += this._detectionHtml();
      if (others.length > 0) {
        html += `<div class="section"><h3>Einstellungen</h3><div class="ctrls">${others.map((e) => this._ctrlHtml(e)).join("")}</div></div>`;
      }
      return html;
    }
    return `<div class="ctrls">${g.entities.map((e) => this._ctrlHtml(e)).join("")}</div>`;
  }

  // ---------- PTZ-Steuerung (Live-Reiter) ----------

  _ptzEntities(cam) { return cam.groups.flatMap((g) => g.entities); }

  _ptzOpen() { try { return localStorage.getItem("kz_ptz_open") !== "0"; } catch (e) { return true; } }

  _ptzHtml(cam) {
    const ents = this._ptzEntities(cam);
    const p = detectPtz(ents);
    if (!p) return "";
    const ent = (eid) => ents.find((e) => e.entity_id === eid);
    const b = (name, label, cls = "") => `<button class="ptz-btn ${cls}" data-ptz="${name}" aria-label="${label}"${p.btn[name] ? "" : " disabled"}>${
      { up: "▲", down: "▼", left: "◀", right: "▶", zoom_in: "+", zoom_out: "−" }[name]}</button>`;
    const center = p.guard
      ? `<button class="ptz-btn ptz-mid" data-ptz-guard="${esc(p.guard)}" aria-label="Guard-Position">⌂</button>`
      : `<button class="ptz-btn ptz-mid" data-ptz-stop aria-label="Stopp">■</button>`;
    const dpad = p.btn.left || p.btn.right || p.btn.up || p.btn.down
      ? `<div class="dpad">${b("up", "Hoch", "u")}${b("left", "Links", "l")}${center}${b("right", "Rechts", "r")}${b("down", "Runter", "d")}</div>` : "";
    const zoomBtns = p.btn.zoom_in || p.btn.zoom_out
      ? `<div class="ptz-zoom">${b("zoom_out", "Zoom raus")}<span class="muted">Zoom</span>${b("zoom_in", "Zoom rein")}</div>` : "";
    const move = p.btn.left || p.btn.right || p.btn.up || p.btn.down || p.btn.zoom_in || p.btn.zoom_out;
    const speed = move && !p.speed
      ? `<div class="ctrl"><label>Geschwindigkeit</label><div class="in"><input type="range" class="slider" min="1" max="64" value="${this._ptzSpeed}" data-ptz-speed><span class="val" id="ptz-speed-val">${this._ptzSpeed}</span></div></div>` : "";
    const rows = [p.speed, p.zoom, p.focus, p.tracking].filter(Boolean).map((id) => this._ctrlHtml(ent(id))).join("");
    let presets = "";
    if (p.preset) {
      const opts = ((this._state(p.preset) || { attributes: {} }).attributes.options || []);
      presets = opts.length ? `<div class="pills ptz-presets" data-ps="${esc(p.preset)}">${opts.map((o) => `<button class="pill ptz-preset" data-ptz-preset="${esc(o)}">${esc(o)}</button>`).join("")}</div>` : "";
    }
    return `<details class="ptz-panel" tabindex="0" ${this._ptzOpen() ? "open" : ""}><summary>Steuerung</summary>
      ${dpad}${zoomBtns}${presets}${speed || rows ? `<div class="ctrls">${speed}${rows}</div>` : ""}</details>`;
  }

  _svc(d, s, data) {
    return this._hass.callService(d, s, data).catch((e) => this._toast(e.message || String(e)));
  }

  _ptzStart(name) {
    if (this._ptzMove) return;
    const cam = this._camera();
    const p = cam && detectPtz(this._ptzEntities(cam));
    const eid = p && p.btn[name];
    if (!eid) return;
    this._autoTele();
    this._ptzMove = { stop: p.btn.stop, t0: Date.now(), name };
    this.shadowRoot.querySelectorAll(`[data-ptz="${name}"]`).forEach((x) => x.classList.add("on"));
    try { navigator.vibrate?.(10); } catch (e) { /* egal */ }
    const move = !name.startsWith("zoom") && this._hass.services?.reolink?.ptz_move;
    if (move) this._svc("reolink", "ptz_move", { entity_id: eid, speed: this._ptzSpeed });
    else this._svc("button", "press", { entity_id: eid });
  }

  /** Bewegung beenden; now=true: sofort (Sicherheitsstopp), sonst min. 250 ms Bewegung. */
  _ptzEnd(now = false) {
    const m = this._ptzMove;
    if (!m) return;
    this._ptzMove = null;
    this.shadowRoot.querySelectorAll(`[data-ptz="${m.name}"]`).forEach((x) => x.classList.remove("on"));
    if (!m.stop) return;
    const stop = () => this._svc("button", "press", { entity_id: m.stop });
    const wait = now ? 0 : Math.max(0, 250 - (Date.now() - m.t0));
    wait ? setTimeout(stop, wait) : stop();
  }

  _ptzBind(root) {
    const KEYS = { ArrowLeft: "left", ArrowRight: "right", ArrowUp: "up", ArrowDown: "down" };
    root.querySelectorAll("[data-ptz]").forEach((el) => {
      el.addEventListener("pointerdown", (ev) => { ev.preventDefault(); this._ptzStart(el.dataset.ptz); });
      ["pointerup", "pointerleave", "pointercancel"].forEach((t) => el.addEventListener(t, () => { if (this._ptzMove && this._ptzMove.name === el.dataset.ptz) this._ptzEnd(); }));
      el.addEventListener("contextmenu", (ev) => ev.preventDefault());
    });
    root.querySelectorAll("[data-ptz-stop]").forEach((el) => el.addEventListener("click", () => {
      const cam = this._camera(); const p = cam && detectPtz(this._ptzEntities(cam));
      if (p && p.btn.stop) this._svc("button", "press", { entity_id: p.btn.stop });
    }));
    root.querySelectorAll("[data-ptz-guard]").forEach((el) => el.addEventListener("click", () => this._svc("button", "press", { entity_id: el.dataset.ptzGuard })));
    root.querySelectorAll("[data-ptz-preset]").forEach((el) => el.addEventListener("click", () =>
      this._svc("select", "select_option", { entity_id: el.parentElement.dataset.ps, option: el.dataset.ptzPreset })));
    root.querySelectorAll("[data-ptz-speed]").forEach((el) => el.addEventListener("input", () => {
      this._ptzSpeed = Number(el.value);
      const v = root.getElementById ? root.getElementById("ptz-speed-val") : null;
      if (v) v.textContent = el.value;
    }));
    root.querySelectorAll(".ptz-panel").forEach((el) => {
      el.addEventListener("toggle", () => { try { localStorage.setItem("kz_ptz_open", el.open ? "1" : "0"); } catch (e) { /* egal */ } });
      el.addEventListener("keydown", (ev) => {
        const n = KEYS[ev.key];
        if (!n || ev.repeat || ev.target.closest("input,select")) return;
        ev.preventDefault(); this._ptzStart(n);
      });
      el.addEventListener("keyup", (ev) => { if (KEYS[ev.key]) this._ptzEnd(); });
      el.addEventListener("blur", () => this._ptzEnd(true));
    });
  }

  // ---------- Verbund (Kopplungen) ----------

  _isAdmin() { return !!(this._hass && this._hass.user && this._hass.user.is_admin); }
  _fname(eid) { const st = this._state(eid); return (st && st.attributes.friendly_name) || eid; }
  _entIds(domains) { return Object.keys(this._hass.states).filter((e) => domains.includes(e.split(".")[0])); }

  async _loadLinks(blank = true) {
    if (blank) this._links = null;
    this._render();
    try {
      this._links = await this._hass.callWS({ type: `${DOMAIN}/links/list` });
    } catch (e) {
      this._links = { error: e.message || String(e) };
    }
    this._render();
  }

  /** Re-Render der Verbund-Seite mit erhaltener Scrollposition des Sheets. */
  _linksRender() {
    const old = this.shadowRoot.querySelector(".sheet");
    const top = old ? old.scrollTop : 0;
    this._render();
    const sheet = this.shadowRoot.querySelector(".sheet");
    if (sheet) sheet.scrollTop = top;
  }

  async _linkCall(type, data, ok) {
    try {
      await this._hass.callWS({ type: `${DOMAIN}/links/${type}`, ...data });
    } catch (e) {
      this._toast(e.message || String(e));
      return false;
    }
    if (ok) this._toast(ok);
    return true;
  }

  _linksHtml() {
    const L = this._links;
    const admin = this._isAdmin();
    const head = `<div class="head"><button class="back-btn" data-links-back>‹ Kameras</button><div class="head-title"><h1>Verbund</h1>
      <p class="subhead">Geräte miteinander koppeln</p></div>${admin ? `<button class="btn-pill" data-rule-new>+ Neu</button>` : ""}</div>`;
    if (!L) return `${head}<p class="muted">Lade Kopplungen …</p>`;
    if (L.error) return `${head}<p class="err">${esc(L.error)}</p>`;
    const S = LINK_SUGGESTION, S2 = GROUP_SUGGESTION;
    const st = this._hass.states;
    const sug = admin && st[S.trigger_entity] && st[S.target_entities[0]]
      && !L.rules.some((r) => r.trigger_entity === S.trigger_entity && r.target_entities.includes(S.target_entities[0]))
      ? `<div class="section"><h3>Vorschlag</h3><div class="ctrls"><div class="ctrl"><label>${esc(S.name)}</label>
        <div class="in"><button class="btn-pill" data-rule-sug>Anlegen</button></div></div></div></div>` : "";
    const gsug = admin && S2.members.every((e) => st[e]) && !L.rules.some((r) => r.kind === "group" && S2.members.every((e) => r.members.includes(e)))
      ? `<div class="section"><h3>Vorschlag</h3><div class="ctrls"><div class="ctrl"><label>${esc(S2.name)}</label>
        <div class="in"><button class="btn-pill" data-group-sug>Anlegen</button></div></div></div></div>` : "";
    const chooser = this._choose ? `<div class="backdrop" data-choose-cancel></div><div class="sheet" role="dialog" aria-label="Neu">
      <h2>Neu anlegen</h2><div class="sheet-btns"><button class="btn-pill" data-new-kind="link">Kopplung (Wenn → Dann)</button>
      <button class="btn-pill" data-new-kind="group">Licht-Verbund</button>
      <button class="btn-pill" data-new-kind="record">Aufnahme-Verbund (Kameras nehmen gemeinsam auf)</button></div></div>` : "";
    const cams = pickableCameras(this._cameras);
    const rsug = admin && cams.length >= 2 && !L.rules.some((r) => r.kind === "record")
      ? `<div class="section"><h3>Vorschlag</h3><div class="ctrls"><div class="ctrl"><label>${esc(RECORD_SUGGESTION.name)}</label>
        <div class="in"><button class="btn-pill" data-rec-sug>Anlegen</button></div></div></div></div>` : "";
    const rows = L.rules.map((r) => {
      if (r.kind === "group") {
        const names = (l) => l.map((t) => this._fname(t)).join(", ");
        const info = `Nachlauf ${r.hold_seconds} s${r.only_dark ? " · nur bei Dunkelheit" : ""}${r.triggers.length ? ` · Auslöser: ${names(r.triggers)}` : ""}`;
        return `<div class="ctrl rule"><label><b>${esc(r.name)}${r.active ? ` <span class="dot on" title="aktiv"></span> <small>aktiv</small>` : ""}</b>
          <span class="muted rule-sub">Verbund: ${esc(r.members.map((t) => this._fname(t)).join(" ⇄ "))}${r.followers.length ? ` (+ ${esc(names(r.followers))})` : ""}</span>
          <span class="hint">${esc(info)}</span></label><div class="in">
          <label class="toggle-wrap"><input type="checkbox" class="toggle" data-rule-en="${esc(r.id)}"${r.enabled ? " checked" : ""}${admin ? "" : " disabled"}><div class="toggle-track"></div></label>
          ${admin ? `<button class="icon-btn" data-rule-edit="${esc(r.id)}" aria-label="Bearbeiten"><ha-icon icon="mdi:pencil"></ha-icon></button>
          <button class="icon-btn" data-rule-del="${esc(r.id)}" aria-label="Löschen"><ha-icon icon="mdi:delete"></ha-icon></button>` : ""}</div></div>`;
      }
      if (r.kind === "record") {
        const cn = (id) => { const c = (this._cameras || []).find((x) => x.id === id); return c ? c.name : id; };
        const info = `${r.duration_seconds} s${r.lookback_seconds ? ` · Vorlauf ${r.lookback_seconds} s` : ""} · ${r.last_trigger ? `zuletzt ${fmtTime(r.last_trigger)}` : "noch nicht ausgelöst"}`;
        return `<div class="ctrl rule"><label><b>${esc(r.name)}</b>
          <span class="muted rule-sub">Aufnahme-Verbund: ${esc(r.cameras.map(cn).join(" ⇄ "))}</span>
          <span class="hint">${esc(info)}</span>${r.last_error ? `<span class="hint err">${esc(r.last_error)}</span>` : ""}</label><div class="in">
          <label class="toggle-wrap"><input type="checkbox" class="toggle" data-rule-en="${esc(r.id)}"${r.enabled ? " checked" : ""}${admin ? "" : " disabled"}><div class="toggle-track"></div></label>
          ${admin ? `<button class="icon-btn" data-rule-edit="${esc(r.id)}" aria-label="Bearbeiten"><ha-icon icon="mdi:pencil"></ha-icon></button>
          <button class="icon-btn" data-rule-del="${esc(r.id)}" aria-label="Löschen"><ha-icon icon="mdi:delete"></ha-icon></button>` : ""}</div></div>`;
      }
      const info = `${r.mode === "pulse" ? "Impuls" : "Mitlaufen"} · Nachlauf ${r.hold_seconds} s${r.only_dark ? " · nur bei Dunkelheit" : ""}`;
      return `<div class="ctrl rule"><label><b>${esc(r.name)}</b><span class="muted rule-sub">Wenn ${esc(this._fname(r.trigger_entity))} → ${esc(r.target_entities.map((t) => this._fname(t)).join(", "))}</span>
        <span class="hint">${esc(info)}</span></label><div class="in">
        <label class="toggle-wrap"><input type="checkbox" class="toggle" data-rule-en="${esc(r.id)}"${r.enabled ? " checked" : ""}${admin ? "" : " disabled"}><div class="toggle-track"></div></label>
        ${admin ? `<button class="icon-btn" data-rule-edit="${esc(r.id)}" aria-label="Bearbeiten"><ha-icon icon="mdi:pencil"></ha-icon></button>
        <button class="icon-btn" data-rule-del="${esc(r.id)}" aria-label="Löschen"><ha-icon icon="mdi:delete"></ha-icon></button>` : ""}</div></div>`;
    }).join("");
    const list = L.rules.length ? `<div class="ctrls">${rows}</div>` : `<p class="muted">Noch keine Kopplungen.</p>`;
    const sheet = !this._sheet ? "" : this._sheet.kind === "record" ? this._recordSheetHtml() : this._sheet.kind === "group" ? this._groupSheetHtml() : this._sheetHtml();
    return `${head}${sug}${gsug}${rsug}${list}${chooser}${sheet}`;
  }

  /** Auswahlzeilen für Auslöser (kind="trig") oder Ziele (kind="tgt"), gefiltert nach Suchtext. */
  _pickRows(kind, q) {
    q = q.trim().toLowerCase();
    const d = this._sheet;
    const reo = new Set((this._cameras || []).flatMap((c) => c.groups.flatMap((g) => g.entities)).filter((e) => ["light", "siren"].includes(e.domain)).map((e) => e.entity_id));
    let ids = this._entIds(kind === "trig" ? LINK_TRIGGER_DOMAINS : LINK_TARGET_DOMAINS);
    const match = (e) => this._fname(e).toLowerCase().includes(q) || e.includes(q);
    if (q) ids = ids.filter(match);
    else if (kind === "tgt") ids = ids.filter((e) => reo.has(e));
    ids.sort((a, b) => (kind === "tgt" ? (reo.has(b) - reo.has(a)) : 0) || this._fname(a).localeCompare(this._fname(b)));
    ids = ids.slice(0, kind === "trig" ? 8 : 30);
    if (!ids.length) return `<p class="muted pick-empty">${q ? "Nichts gefunden." : "Keine Vorschläge – oben suchen."}</p>`;
    return ids.map((e) => {
      const on = kind === "trig" ? d.trigger_entity === e : d.target_entities.includes(e);
      return `<div class="pick-row" data-pick-${kind}="${esc(e)}"><span>${esc(this._fname(e))}<small>${esc(e)}</small></span><span class="chk">${on ? "✓" : ""}</span></div>`;
    }).join("");
  }

  _sheetHtml() {
    const d = this._sheet;
    const q = this._sheetQ || { trig: "", tgt: "" };
    const min = d.mode === "pulse" ? 10 : 0;
    const chips = d.target_entities.map((t) => `<button class="chip" data-untgt="${esc(t)}">${esc(this._fname(t))} ✕</button>`).join("");
    return `<div class="backdrop" data-sh-cancel></div><div class="sheet" role="dialog" aria-label="Kopplung">
      <h2>${d.id ? "Kopplung bearbeiten" : "Neue Kopplung"}</h2>
      <label class="fld">Name<input type="text" class="txt" data-sh="name" maxlength="60" value="${esc(d.name)}"></label>
      <h3>Auslöser</h3>
      ${d.trigger_entity ? `<div class="chips"><span class="chip sel">${esc(this._fname(d.trigger_entity))}</span></div>` : ""}
      <input type="search" class="txt" placeholder="Suchen …" data-sh="q-trig" value="${esc(q.trig)}">
      <div class="pick" id="sh-list-trig">${this._pickRows("trig", q.trig)}</div>
      <h3>Ziele</h3>
      ${chips ? `<div class="chips">${chips}</div>` : ""}
      <input type="search" class="txt" placeholder="Suchen …" data-sh="q-tgt" value="${esc(q.tgt)}">
      <div class="pick" id="sh-list-tgt">${this._pickRows("tgt", q.tgt)}</div>
      <h3>Verhalten</h3>
      <div class="seg"><button class="${d.mode === "follow" ? "act" : ""}" data-mode="follow">Mitlaufen</button><button class="${d.mode === "pulse" ? "act" : ""}" data-mode="pulse">Impuls</button></div>
      <div class="ctrls"><div class="ctrl"><label>Nachlaufzeit</label><div class="in"><input type="range" class="slider" min="${min}" max="600" step="5" value="${Math.max(min, d.hold_seconds)}" data-sh="hold"><span class="val" id="sh-hold-val">${Math.max(min, d.hold_seconds)} s</span></div></div>
      <div class="ctrl"><label>Nur bei Dunkelheit</label><div class="in"><label class="toggle-wrap"><input type="checkbox" class="toggle" data-sh="dark"${d.only_dark ? " checked" : ""}><div class="toggle-track"></div></label></div></div></div>
      <div class="sheet-btns">${d.id ? `<button class="btn-pill ghost" data-sh-test>Testen</button>` : ""}<span class="grow"></span>
        <button class="btn-pill ghost" data-sh-cancel>Abbrechen</button><button class="btn-pill" data-sh-save>Speichern</button></div>
    </div>`;
  }

  /** Auswahlzeilen für Verbund-Listen (key = members|followers|triggers), gefiltert nach Suchtext. */
  _gPickRows(key, q) {
    q = q.trim().toLowerCase();
    const d = this._sheet;
    const reo = new Set((this._cameras || []).flatMap((c) => c.groups.flatMap((g) => g.entities)).filter((e) => e.domain === "light").map((e) => e.entity_id));
    const hot = (e) => (key === "members" ? reo.has(e) || /^light\.(garten|ring)/.test(e) : key === "triggers" ? TRIG_HINT.test(e) : false);
    let ids = this._entIds(GROUP_KEYS[key]).filter((e) => !(key !== "members" && d.members.includes(e)) || d[key].includes(e));
    if (q) ids = ids.filter((e) => this._fname(e).toLowerCase().includes(q) || e.includes(q));
    else if (key !== "followers") ids = ids.filter((e) => hot(e) || d[key].includes(e));
    ids.sort((a, b) => (d[key].includes(b) - d[key].includes(a)) || (hot(b) - hot(a)) || this._fname(a).localeCompare(this._fname(b)));
    ids = ids.slice(0, 30);
    if (!ids.length) return `<p class="muted pick-empty">${q ? "Nichts gefunden." : "Keine Vorschläge – oben suchen."}</p>`;
    return ids.map((e) => `<div class="pick-row" data-gpick="${key}" data-eid="${esc(e)}"><span>${esc(this._fname(e))}<small>${esc(e)}</small></span><span class="chk">${d[key].includes(e) ? "✓" : ""}</span></div>`).join("");
  }

  _groupSheetHtml() {
    const d = this._sheet;
    const q = this._sheetQ || {};
    const sec = (key) => `<h3>${GROUP_TITLES[key]}</h3>
      ${d[key].length ? `<div class="chips">${d[key].map((t) => `<button class="chip" data-gun="${key}" data-eid="${esc(t)}">${esc(this._fname(t))} ✕</button>`).join("")}</div>` : ""}
      <input type="search" class="txt" placeholder="Suchen …" data-sh="q-${key}" value="${esc(q[key] || "")}">
      <div class="pick" id="sh-list-${key}">${this._gPickRows(key, q[key] || "")}</div>`;
    return `<div class="backdrop" data-sh-cancel></div><div class="sheet" role="dialog" aria-label="Licht-Verbund">
      <h2>${d.id ? "Licht-Verbund bearbeiten" : "Neuer Licht-Verbund"}</h2>
      <label class="fld">Name<input type="text" class="txt" data-sh="name" maxlength="60" value="${esc(d.name)}"></label>
      ${sec("members")}${sec("followers")}${sec("triggers")}
      <h3>Verhalten</h3>
      <div class="ctrls"><div class="ctrl"><label>Nachlaufzeit</label><div class="in"><input type="range" class="slider" min="0" max="600" step="5" value="${d.hold_seconds}" data-sh="hold"><span class="val" id="sh-hold-val">${d.hold_seconds} s</span></div></div>
      <div class="ctrl"><label>Nur bei Dunkelheit</label><div class="in"><label class="toggle-wrap"><input type="checkbox" class="toggle" data-sh="dark"${d.only_dark ? " checked" : ""}><div class="toggle-track"></div></label></div></div></div>
      <div class="sheet-btns">${d.id ? `<button class="btn-pill ghost" data-sh-test>Testen</button>` : ""}<span class="grow"></span>
        <button class="btn-pill ghost" data-sh-cancel>Abbrechen</button><button class="btn-pill" data-sh-save>Speichern</button></div>
    </div>`;
  }

  _recordSheetHtml() {
    const d = this._sheet;
    const rows = pickableCameras(this._cameras).map((c) => `<div class="pick-row" data-rpick="${esc(c.id)}"><span>${esc(c.name)}</span><span class="chk">${d.cameras.includes(c.id) ? "✓" : ""}</span></div>`).join("");
    return `<div class="backdrop" data-sh-cancel></div><div class="sheet" role="dialog" aria-label="Aufnahme-Verbund">
      <h2>${d.id ? "Aufnahme-Verbund bearbeiten" : "Neuer Aufnahme-Verbund"}</h2>
      <label class="fld">Name<input type="text" class="txt" data-sh="name" maxlength="60" value="${esc(d.name)}"></label>
      <h3>Kameras (mind. 2)</h3><div class="pick">${rows}</div>
      <p class="hint">Löst der Clip-Auslöser einer Kamera aus, nehmen alle anderen Kameras dieses Verbunds auf.</p>
      <h3>Aufnahme</h3>
      <div class="ctrls"><div class="ctrl"><label>Dauer</label><div class="in"><input type="range" class="slider" min="10" max="300" step="5" value="${d.duration_seconds}" data-sh="dur"><span class="val" id="sh-dur-val">${d.duration_seconds} s</span></div></div>
      <div class="ctrl"><label>Vorlauf</label><div class="in"><input type="range" class="slider" min="0" max="10" step="1" value="${d.lookback_seconds}" data-sh="look"><span class="val" id="sh-look-val">${d.lookback_seconds} s</span></div></div></div>
      <div class="sheet-btns"><span class="grow"></span>
        <button class="btn-pill ghost" data-sh-cancel>Abbrechen</button><button class="btn-pill" data-sh-save>Speichern</button></div>
    </div>`;
  }

  _sheetOpen(rule, kind = "link") {
    if (kind === "record" || (rule && rule.kind === "record")) {
      this._sheet = rule ? { ...rule, cameras: [...rule.cameras] }
        : { kind: "record", name: "", cameras: [], duration_seconds: 40, lookback_seconds: 0, enabled: true };
      return this._linksRender();
    }
    if (kind === "group" || (rule && rule.kind === "group")) {
      this._sheet = rule ? { ...rule, members: [...rule.members], followers: [...rule.followers], triggers: [...rule.triggers] }
        : { kind: "group", name: "", members: [], followers: [], triggers: [], hold_seconds: 0, only_dark: false, enabled: true };
      this._sheetQ = { members: "", followers: "", triggers: "" };
      return this._linksRender();
    }
    this._sheet = rule ? { ...rule, target_entities: [...rule.target_entities] }
      : { name: "", trigger_entity: "", target_entities: [], mode: "follow", hold_seconds: 0, only_dark: false, enabled: true };
    this._sheetQ = { trig: "", tgt: "" };
    this._linksRender();
  }

  async _sheetSave() {
    const d = this._sheet;
    const name = d.name.trim();
    if (!name) return this._toast("Bitte einen Namen eingeben.");
    if (d.kind === "record") {
      if (d.cameras.length < 2) return this._toast("Mindestens 2 Kameras wählen.");
      const r = { kind: "record", name, enabled: d.enabled, cameras: d.cameras,
        duration_seconds: Math.round(d.duration_seconds), lookback_seconds: Math.round(d.lookback_seconds) };
      if (d.id) r.id = d.id;
      if (await this._linkCall("save", { rule: r })) { this._sheet = null; this._loadLinks(false); }
      return;
    }
    if (d.kind === "group") {
      if (!(d.members.length >= 2 || (d.members.length && d.triggers.length))) return this._toast("Mindestens 2 Mitglieder (oder 1 Mitglied + 1 Auslöser) wählen.");
      const g = { kind: "group", name, enabled: d.enabled, members: d.members, followers: d.followers, triggers: d.triggers,
        hold_seconds: Math.round(d.hold_seconds), only_dark: d.only_dark };
      if (d.id) g.id = d.id;
      if (await this._linkCall("save", { rule: g })) { this._sheet = null; this._loadLinks(false); }
      return;
    }
    if (!d.trigger_entity) return this._toast("Bitte einen Auslöser wählen.");
    if (!d.target_entities.length) return this._toast("Bitte mindestens ein Ziel wählen.");
    const rule = { name, enabled: d.enabled, trigger_entity: d.trigger_entity, target_entities: d.target_entities,
      mode: d.mode, hold_seconds: Math.round(d.hold_seconds), only_dark: d.only_dark };
    if (d.id) rule.id = d.id;
    if (await this._linkCall("save", { rule })) { this._sheet = null; this._loadLinks(false); }
  }

  _linksBind(root) {
    const $ = (sel, fn) => root.querySelectorAll(sel).forEach(fn);
    $("[data-rule-new]", (el) => el.addEventListener("click", () => { this._choose = true; this._linksRender(); }));
    $("[data-choose-cancel]", (el) => el.addEventListener("click", () => { this._choose = false; this._linksRender(); }));
    $("[data-new-kind]", (el) => el.addEventListener("click", () => { this._choose = false; this._sheetOpen(null, el.dataset.newKind); }));
    $("[data-rec-sug]", (el) => el.addEventListener("click", async () => {
      const cameras = pickableCameras(this._cameras).map((c) => c.id);
      if (await this._linkCall("save", { rule: { ...RECORD_SUGGESTION, cameras } })) this._loadLinks(false);
    }));
    $("[data-group-sug]", async (el) => el.addEventListener("click", async () => {
      if (!(await this._linkCall("save", { rule: GROUP_SUGGESTION }))) return;
      const old = this._links.rules.find((r) => r.kind !== "group" && r.enabled && r.name === OLD_LINK_NAME);
      if (old && confirm(`Die Kopplung „${old.name}“ ist jetzt überflüssig. Deaktivieren?`)) {
        const { id, name, trigger_entity, target_entities, mode, hold_seconds, only_dark } = old;
        await this._linkCall("save", { rule: { id, name, trigger_entity, target_entities, mode, hold_seconds, only_dark, enabled: false } });
      }
      this._loadLinks(false);
    }));
    $("[data-rule-edit]", (el) => el.addEventListener("click", () => this._sheetOpen(this._links.rules.find((r) => r.id === el.dataset.ruleEdit))));
    $("[data-rule-del]", (el) => el.addEventListener("click", async () => {
      const r = this._links.rules.find((x) => x.id === el.dataset.ruleDel);
      if (r && confirm(`Kopplung „${r.name}“ löschen?`) && await this._linkCall("delete", { rule_id: r.id })) this._loadLinks(false);
    }));
    $("[data-rule-en]", (el) => el.addEventListener("change", async () => {
      const r = this._links.rules.find((x) => x.id === el.dataset.ruleEn);
      if (!r) return;
      const { active, last_trigger, last_error, ...rest } = r; // nur Anzeige
      const ok = await this._linkCall("save", { rule: { ...rest, enabled: el.checked } });
      if (ok) this._loadLinks(false); else el.checked = !el.checked;
    }));
    $("[data-rule-sug]", (el) => el.addEventListener("click", async () => {
      if (await this._linkCall("save", { rule: LINK_SUGGESTION })) this._loadLinks(false);
    }));
    const d = this._sheet;
    if (!d) return;
    const val = (k) => root.querySelector(`[data-sh="${k}"]`);
    val("name").addEventListener("input", (ev) => { d.name = ev.target.value; });
    if (d.kind === "record") {
      val("dur").addEventListener("input", (ev) => { d.duration_seconds = Number(ev.target.value); root.getElementById("sh-dur-val").textContent = `${ev.target.value} s`; });
      val("look").addEventListener("input", (ev) => { d.lookback_seconds = Number(ev.target.value); root.getElementById("sh-look-val").textContent = `${ev.target.value} s`; });
      $("[data-sh-cancel]", (el) => el.addEventListener("click", () => { this._sheet = null; this._linksRender(); }));
      $("[data-sh-save]", (el) => el.addEventListener("click", () => this._sheetSave()));
      $("[data-rpick]", (el) => el.addEventListener("click", () => {
        const id = el.dataset.rpick;
        d.cameras = d.cameras.includes(id) ? d.cameras.filter((x) => x !== id) : [...d.cameras, id];
        this._linksRender();
      }));
      return;
    }
    const grp = d.kind === "group";
    (grp ? Object.keys(GROUP_KEYS) : ["trig", "tgt"]).forEach((k) => val(`q-${k}`).addEventListener("input", (ev) => {
      this._sheetQ[k] = ev.target.value;
      root.getElementById(`sh-list-${k}`).innerHTML = grp ? this._gPickRows(k, ev.target.value) : this._pickRows(k, ev.target.value);
    }));
    val("hold").addEventListener("input", (ev) => { d.hold_seconds = Number(ev.target.value); root.getElementById("sh-hold-val").textContent = `${ev.target.value} s`; });
    val("dark").addEventListener("change", (ev) => { d.only_dark = ev.target.checked; });
    $("[data-sh-cancel]", (el) => el.addEventListener("click", () => { this._sheet = null; this._linksRender(); }));
    $("[data-sh-save]", (el) => el.addEventListener("click", () => this._sheetSave()));
    $("[data-sh-test]", (el) => el.addEventListener("click", () => this._linkCall("test", { rule_id: d.id }, "Test läuft: Ziele 10 s an.")));
    $("[data-gun]", (el) => el.addEventListener("click", () => { d[el.dataset.gun] = d[el.dataset.gun].filter((t) => t !== el.dataset.eid); this._linksRender(); }));
    $("[data-mode]", (el) => el.addEventListener("click", () => {
      d.mode = el.dataset.mode;
      if (d.mode === "pulse" && d.hold_seconds < 10) d.hold_seconds = 10;
      this._linksRender();
    }));
    $("[data-untgt]", (el) => el.addEventListener("click", () => { d.target_entities = d.target_entities.filter((t) => t !== el.dataset.untgt); this._linksRender(); }));
    // Auswahlzeilen ändern sich beim Tippen -> Delegation auf dem Sheet
    root.querySelector(".sheet").addEventListener("click", (ev) => {
      const gp = ev.target.closest("[data-gpick]");
      if (gp) {  // Mehrfachauswahl; eine Entität nur in einer Liste -> aus den anderen entfernen
        const k = gp.dataset.gpick, e = gp.dataset.eid;
        if (d[k].includes(e)) d[k] = d[k].filter((x) => x !== e);
        else { Object.keys(GROUP_KEYS).forEach((o) => { d[o] = d[o].filter((x) => x !== e); }); d[k] = [...d[k], e]; }
        return this._linksRender();
      }
      const t = ev.target.closest("[data-pick-trig]");
      const g = ev.target.closest("[data-pick-tgt]");
      if (t) { d.trigger_entity = t.dataset.pickTrig; this._sheetQ.trig = ""; this._linksRender(); }
      else if (g) {
        const e = g.dataset.pickTgt;
        d.target_entities = d.target_entities.includes(e) ? d.target_entities.filter((x) => x !== e) : [...d.target_entities, e];
        this._linksRender();
      }
    });
  }

  // ---------- Erkennung: Matrix ----------

  async _loadDetection() {
    const cam = this._cam;
    this._det = null;
    this._render();
    try {
      this._det = { cam, data: await this._hass.callWS({ type: `${DOMAIN}/detection/get`, camera_id: cam }) };
    } catch (e) {
      this._det = { cam, error: e.message || String(e) };
    }
    if (this._cam === cam && this._tab === "erkennung") this._render();
  }

  _detToggle(key, checked) {
    return `<label class="toggle-wrap"><input type="checkbox" class="toggle" data-det="${key}"${checked ? " checked" : ""}><div class="toggle-track"></div></label>`;
  }

  /** Info-Zeile zum Clip-Auslöser-Sensor (folgt der FTP-Spalte). */
  _triggerHint() {
    const cam = (this._cameras || []).find((c) => c.id === this._cam);
    const ent = cam && cam.groups.flatMap((g) => g.entities).find((e) => e.translation_key === "clip_trigger");
    return ent ? `<p class="hint">Push/Automationen: <code>${esc(ent.entity_id)}</code> folgt automatisch der FTP-Spalte.</p>` : "";
  }

  _detectionHtml() {
    const d = this._det && this._det.cam === this._cam ? this._det : null;
    if (!d) return `<div class="section"><h3>Erkennen &amp; Reagieren</h3><p class="muted">Lade …</p></div>`;
    if (d.error) return `<div class="section"><h3>Erkennen &amp; Reagieren</h3><p class="muted">${esc(d.error)}</p></div>`;
    const { types, actions, tracking } = d.data;
    const acts = Object.keys(DET_ACTIONS).filter((a) => actions[a]);
    const icon = (t) => `<ha-icon icon="mdi:${DET_TYPES[t][1]}"></ha-icon>`;
    let html = "";
    if (acts.length && types.length) {
      const cell = (a, t) => (t in actions[a] ? this._detToggle(`${a}:${t}`, actions[a][t]) : `<span class="muted">–</span>`);
      const table = `<table class="det-table"><thead><tr><th></th>${acts.map((a) => `<th>${DET_ACTIONS[a]}</th>`).join("")}</tr></thead><tbody>` +
        types.map((t) => `<tr><td class="det-name">${icon(t)} ${DET_TYPES[t][0]}</td>${acts.map((a) => `<td>${cell(a, t)}</td>`).join("")}</tr>`).join("") +
        `</tbody></table>`;
      const lists = types.map((t) => `<h3>${icon(t)} ${DET_TYPES[t][0]}</h3><div class="ctrls">` +
        acts.filter((a) => t in actions[a]).map((a) => `<div class="ctrl"><label>${DET_ACTIONS[a]}</label><div class="in">${this._detToggle(`${a}:${t}`, actions[a][t])}</div></div>`).join("") + `</div>`).join("");
      html += `<div class="section"><h3>Erkennen &amp; Reagieren</h3><div class="det-desktop ctrls">${table}</div><div class="det-mobile">${lists}</div>` +
        `<p class="hint">Einschalten aktiviert rund um die Uhr; Zeitpläne aus der App werden überschrieben.</p>${this._triggerHint()}</div>`;
    }
    if (tracking && Object.keys(tracking).length) {
      html += `<div class="section"><h3>Verfolgen (Tracking)</h3><div class="ctrls">` +
        Object.keys(DET_TYPES).filter((t) => t in tracking).map((t) =>
          `<div class="ctrl"><label>${icon(t)} ${DET_TYPES[t][0]}</label><div class="in">${this._detToggle(`tracking:${t}`, tracking[t])}</div></div>`).join("") + `</div></div>`;
    }
    return html;
  }

  /** Schalter optimistisch umlegen (macht der Browser), bei Fehler zurück + Toast. */
  async _detSet(el) {
    const [action, type] = el.dataset.det.split(":");
    const enable = el.checked;
    const data = this._det.data;
    const store = action === "tracking" ? data.tracking : data.actions[action];
    const sync = () => this.shadowRoot.querySelectorAll(`[data-det="${el.dataset.det}"]`).forEach((x) => { x.checked = store[type]; });
    const before = store[type];
    store[type] = enable; sync();
    try {
      this._det.data = await this._hass.callWS({ type: `${DOMAIN}/detection/set`, camera_id: this._cam, action, detect_type: type, enable });
    } catch (e) {
      store[type] = before; sync();
      this._toast(e.message || String(e));
      return;
    }
    this.shadowRoot.querySelectorAll("[data-det]").forEach((x) => {
      const [a, t] = x.dataset.det.split(":");
      const m = a === "tracking" ? this._det.data.tracking : this._det.data.actions[a];
      if (m && t in m) x.checked = m[t];
    });
  }

  _toast(msg) {
    this._error = msg;
    const old = this.shadowRoot.getElementById("toast-err");
    if (old) old.remove();
    const el = document.createElement("div");
    el.className = "toast err"; el.id = "toast-err"; el.textContent = msg;
    this.shadowRoot.querySelector(".wrap").appendChild(el);
    setTimeout(() => { if (this._error === msg) this._error = ""; el.remove(); }, 4000);
  }

  _clipsHtml() {
    const c = this._clips;
    if (!c) return `<p class="muted">Lade Aufnahmen …</p>`;
    if (c.error) return `<p class="err">${esc(c.error)}</p>`;

    const oldest = this._sortOldest();
    const shown = this._typed(c.clips);
    const grouped = groupByDay(shown, oldest);
    const sortBar = this._sortBar(oldest);
    const pend = this._pending();
    const list = shown.length || pend.length ? this._dayList(grouped, pend, oldest, (x) => this._clipRow(x, c.folder, false), false) : `<p class="muted">Keine Aufnahmen.</p>`;
    return `${c.clips.length ? this._typeBar() : ""}${sortBar}<div class="clips-container">${list}</div>`;
  }

  /** Ein Steuerelement je Entität nach Domain; Werte setzt _updateValues(). */
  _ctrlHtml(e) {
    const id = esc(e.entity_id);
    const st = this._state(e.entity_id);
    const label = esc(e.name || (st && st.attributes.friendly_name) || e.entity_id);
    let input;
    switch (e.domain) {
      case "binary_sensor": {
        const on = st && st.state === "on";
        const isDetection = DETECTION_TYPES.some(t => label.toLowerCase().includes(t));
        const statusText = on ? "Erkannt" : "Ruhig";
        input = `<div class="pill ${on && isDetection ? "active" : ""}" data-bs="${id}">${statusText}</div>`;
        break;
      }
      case "switch": case "siren":
        input = `<label class="toggle-wrap"><input type="checkbox" class="toggle" data-act="toggle" data-e="${id}"><div class="toggle-track"></div></label>`; break;
      case "light": {
        const modes = (st && st.attributes.supported_color_modes) || [];
        const dim = modes.some((m) => m !== "onoff");
        input = `<label class="toggle-wrap"><input type="checkbox" class="toggle" data-act="toggle" data-e="${id}"><div class="toggle-track"></div></label>` +
          (dim ? `<input type="range" class="slider" min="1" max="255" data-act="brightness" data-e="${id}">` : "");
        break;
      }
      case "number": {
        const a = (st && st.attributes) || {};
        input = `<input type="range" class="slider" min="${esc(a.min ?? 0)}" max="${esc(a.max ?? 100)}" step="${esc(a.step ?? 1)}" data-act="number" data-e="${id}"><span class="val" data-val="${id}"></span>`;
        break;
      }
      case "select": {
        const opts = ((st && st.attributes.options) || []).map((o) => `<option value="${esc(o)}">${esc(o)}</option>`).join("");
        input = `<select class="dropdown" data-act="select" data-e="${id}">${opts}</select>`; break;
      }
      case "button":
        input = `<button class="btn-pill" data-act="press" data-e="${id}">Ausführen</button>`; break;
      case "update":
        input = `<span class="val" data-val="${id}"></span>`; break;
      default: // sensor, sonstige: nur Anzeige
        input = `<span class="val" data-val="${id}"></span>`;
    }
    return `<div class="ctrl"><label>${label}</label><div class="in">${input}</div></div>`;
  }

  _liveStop() { clearInterval(this._liveTimer); this._liveTimer = null; }

  /** Live: sofort Standbild, Stream unsichtbar im Hintergrund; Umschalten sobald er Bilder liefert,
   *  nach 4 s ohne Bild Standbild 1/s (Stream wird weiter versucht). */
  _mountStream() {
    this._liveStop();
    const cam = this._camera();
    const live = cam && this._liveEntity(cam);
    const box = this._streamBox();
    if (!live || !box) return;
    box.querySelectorAll("ha-camera-stream").forEach((e) => e.remove());
    if (!box.querySelector("img.big")) box.insertAdjacentHTML("afterbegin", this._streamInner(live));
    const img = box.querySelector("img.big");
    const pill = this.shadowRoot.querySelector("#stream .livepill");
    const st = this._state(live.entity_id);
    let el = null;
    if (st && customElements.get("ha-camera-stream")) {
      el = document.createElement("ha-camera-stream");
      el.hass = this._hass; el.stateObj = st; el.controls = true;
      el.className = "big";
      el.style.cssText = "position:absolute;inset:0;opacity:0;pointer-events:none";
      box.appendChild(el);
    }
    const t0 = el ? Date.now() : -Infinity; // ohne Stream-Element sofort Standbild-Modus
    let last = 0, loading = false, shown = "";
    const setPill = (cls, txt) => { if (pill && shown !== cls) { shown = cls; pill.hidden = !cls; pill.className = "livepill " + cls; pill.textContent = txt; } };
    const tick = () => {
      if (document.hidden) return;
      const v = el && findVideo(el);
      const mode = liveMode(Date.now() - t0, !!v && v.readyState >= 2 && v.videoWidth > 0);
      if (mode === "stream") {
        this._liveStop();
        el.style.cssText = ""; if (img) img.remove();
        setPill("on", "LIVE");
      } else if (mode === "fallback") {
        setPill("snap", "Standbild · 1/s");
        const url = this._imgUrl(live.entity_id);
        if (url && img && !loading && Date.now() - last >= 1000) {
          loading = true; last = Date.now();
          const n = new Image();
          n.onload = () => { loading = false; if (img.isConnected) img.src = n.src; };
          n.onerror = () => { loading = false; };
          n.src = url;
        }
      }
    };
    this._liveTimer = setInterval(tick, 500);
    tick();
  }

  _fsNative() { return document.fullscreenElement || document.webkitFullscreenElement; }
  _fsSync(w) { w.classList.toggle("fsmode", !!this._fsNative() || !!this._fsOv); this._lzCtl && this._lzCtl.apply(); }
  /** Vollbild: requestFullscreen (webkit-Präfix, Desktop/iPad) -> sonst eigenes Overlay (iPhone), damit Zoom/Pan erhalten bleiben. */
  _liveFs(w) {
    const req = w.requestFullscreen || w.webkitRequestFullscreen;
    if (req) {
      try { const r = req.call(w); if (r && r.catch) r.catch(() => this._fsOpen(w)); return; } catch (e) { /* weiter */ }
    }
    const v = findVideo(w);
    // iOS: bewusst KEIN video.webkitEnterFullscreen (nativer Player kann nicht frei zoomen) -> eigenes Overlay
    this._fsOpen(w);
  }
  _liveFsExit(w) {
    if (this._fsOv) return this._fsClose(w);
    const x = document.exitFullscreen || document.webkitExitFullscreen;
    if (x && this._fsNative()) x.call(document);
  }
  _fsOpen(w) {
    if (this._fsOv) return;
    const ov = document.createElement("div"), ph = document.createComment("fs");
    ov.className = "kzfs";
    w.parentNode.insertBefore(ph, w); ov.appendChild(w);
    this.shadowRoot.appendChild(ov);
    this._fsOv = ov; this._fsPh = ph;
    this._fsKey = (e) => { if (e.key === "Escape") this._fsClose(w); };
    document.addEventListener("keydown", this._fsKey);
    this._fsSync(w);
  }
  _fsClose(w) {
    const ov = this._fsOv;
    if (!ov) return;
    document.removeEventListener("keydown", this._fsKey);
    if (this._fsPh.parentNode) this._fsPh.replaceWith(w); else w.remove(); // Panel wurde inzwischen neu gerendert
    ov.remove(); this._fsOv = null; this._fsPh = null;
    this._fsSync(w);
    if (this._renderLater) { this._renderLater = false; this._render(); }
  }

  /** Zoom/Pan für das Live-Bild (Zustand bleibt über Neu-Rendern erhalten). */
  _bindZoom() {
    const root = this.shadowRoot;
    const onBusy = (b) => { this._zoomBusy = b; if (!b && this._renderLater) { this._renderLater = false; this._render(); } };
    const sw = root.getElementById("stream");
    if (sw) {
      const rb = sw.querySelector(".zreset");
      this._lzCtl = attachZoom(sw, sw.querySelector(".zoomin"), this._lz || (this._lz = { s: 1, x: 0, y: 0 }), { scrollY: true, layer: sw.querySelector(".zgest"), onBusy, onChange: (on) => { rb.hidden = !on; } });
      rb.addEventListener("click", this._lzCtl.reset);
      sw.querySelector(".zfs").addEventListener("click", () => this._liveFs(sw));
      sw.querySelector(".zx").addEventListener("click", () => this._liveFsExit(sw));
      sw.addEventListener("fullscreenchange", () => this._fsSync(sw));
      sw.addEventListener("webkitfullscreenchange", () => this._fsSync(sw));
      this._fsSync(sw);
    }
  }

  /** Werte aus hass.states in vorhandene Elemente schreiben (ohne Neuaufbau, Fokus bleibt). */
  _updateValues() {
    if (!this._hass) return;
    const root = this.shadowRoot;
    const stream = root.querySelector("ha-camera-stream");
    if (stream) { stream.hass = this._hass; stream.stateObj = this._state(stream.stateObj.entity_id) || stream.stateObj; }

    root.querySelectorAll("[data-bs]").forEach((el) => {
      const st = this._state(el.dataset.bs);
      if (!st) return;
      const on = st.state === "on";
      const label = el.parentElement.querySelector("label");
      const isDetection = label && DETECTION_TYPES.some(t => label.textContent.toLowerCase().includes(t));
      el.textContent = on ? "Erkannt" : "Ruhig";
      el.classList.toggle("active", on && isDetection);
    });

    root.querySelectorAll("[data-ps]").forEach((box) => {
      const st = this._state(box.dataset.ps);
      box.querySelectorAll("[data-ptz-preset]").forEach((b) => b.classList.toggle("active", !!st && st.state === b.dataset.ptzPreset));
    });

    root.querySelectorAll("[data-e]").forEach((el) => {
      const st = this._state(el.dataset.e);
      if (!st || root.activeElement === el) return;
      const on = st.state === "on";
      switch (el.dataset.act) {
        case "toggle": el.checked = on; break;
        case "brightness": el.value = st.attributes.brightness ?? 255; el.disabled = !on; break;
        case "number": el.value = st.state; break;
        case "select": el.value = st.state; break;
      }
      el.disabled = el.disabled || st.state === "unavailable";
    });
    root.querySelectorAll("[data-val]").forEach((el) => {
      const st = this._state(el.dataset.val);
      if (!st) { el.textContent = "–"; return; }
      const unit = st.attributes.unit_of_measurement ? ` ${st.attributes.unit_of_measurement}` : "";
      if (st.entity_id.startsWith("update.")) {
        el.textContent = st.attributes.installed_version
          ? `${st.attributes.installed_version}${st.state === "on" ? ` → ${st.attributes.latest_version}` : " (aktuell)"}` : st.state;
      } else {
        el.textContent = `${st.state}${unit}`;
      }
    });
  }

  // ---------- Events ----------

  _bind() {
    const root = this.shadowRoot;
    const $ = (sel, fn) => root.querySelectorAll(sel).forEach(fn);
    $("[data-open]", (el) => el.addEventListener("click", () => { this._cam = el.dataset.open; this._lz = null; this._tab = "live"; this._error = ""; this._render(); }));
    $("[data-back]", (el) => el.addEventListener("click", () => { this._atStop(); this._cam = null; this._clips = null; this._clipSrc = ""; this._clipNote = ""; this._error = ""; this._render(); }));
    $("[data-unhide]", (el) => el.addEventListener("click", () => this._setHidden(el.dataset.unhide, false)));
    $("[data-show-ov]", (el) => el.addEventListener("change", () => this._setHidden(this._cam, !el.checked)));
    $(".hidden-list", (el) => el.addEventListener("toggle", () => { this._hiddenOpen = el.open; }));
    $("[data-lens]", (el) => el.addEventListener("click", () => this._selectLens(this._camera(), Number(el.dataset.lens))));
    $("[data-links]", (el) => el.addEventListener("click", () => { this._page = "links"; this._error = ""; this._loadLinks(); }));
    $("[data-links-back]", (el) => el.addEventListener("click", () => { this._page = null; this._sheet = null; this._render(); }));
    this._linksBind(root);
    $("[data-tab]", (el) => el.addEventListener("click", () => {
      this._tab = el.dataset.tab; this._error = ""; this._atStop();
      if (this._tab === "aufnahmen") this._loadClips();
      else if (this._tab === "erkennung") this._loadDetection();
      else this._render();
    }));
    this._ptzBind(root);
    $("[data-det]", (el) => el.addEventListener("change", () => this._detSet(el)));
    $("[data-clip]", (el) => el.addEventListener("click", () => this._play(el.dataset.clip, el.dataset.src, el.dataset.folder, true)));
    $("[data-all]", (el) => el.addEventListener("click", () => { this._page = "all"; this._error = ""; this._loadAll(); }));
    $("[data-tf]", (el) => el.addEventListener("click", () => {
      const k = el.dataset.tf, all = TYPE_FILTERS.map((x) => x[0]), cur = this._typeFilter() || all;
      lsSet("kz_type_filter", JSON.stringify(cur.includes(k) ? cur.filter((i) => i !== k) : [...cur, k]));
      this._render();
    }));
    $("[data-hidemo]", (el) => el.addEventListener("change", () => { lsSet("kz_hide_motion", el.checked ? "1" : "0"); this._render(); }));
    $("[data-all-back]", (el) => el.addEventListener("click", () => { this._page = null; this._clipSrc = ""; this._clipName = ""; this._render(); }));
    const store = (k, v) => { try { localStorage.setItem(k, v); } catch (e) { /* egal */ } };
    $("[data-all-clear]", (el) => el.addEventListener("click", () => { store("kz_all_sel", "[]"); store("kz_all_verbund", "0"); this._render(); }));
    $("[data-all-verbund]", (el) => el.addEventListener("click", () => { store("kz_all_verbund", this._allVerbund() ? "0" : "1"); this._render(); }));
    $("[data-all-cam]", (el) => el.addEventListener("click", () => {
      const id = el.dataset.allCam; const sel = this._allSel();
      store("kz_all_sel", JSON.stringify(sel.includes(id) ? sel.filter((i) => i !== id) : [...sel, id]));
      this._render();
    }));
    $("img[data-thumb]", (el) => el.addEventListener("error", () => { el.style.display = "none"; }));
    $("[data-refresh]", (el) => el.addEventListener("click", () => this._reload()));
    $("[data-sort]", (el) => el.addEventListener("click", () => { try { localStorage.setItem("kz_sort", el.dataset.sort); } catch (e) { /* egal */ } this._render(); }));
    $("[data-at-cancel]", (el) => el.addEventListener("click", () => { this._atStop(); this._render(); }));
    $("[data-at-view]", (el) => el.addEventListener("click", () => {
      const c = this._at && this._at.clip;
      this._atStop();
      if (c) this._play(c.filename, c.source || "ftp", undefined, true); else this._render();
    }));
    $("[data-act]", (el) => {
      const eid = el.dataset.e;
      const dom = eid.split(".")[0];
      const call = (d, s, data) => this._hass.callService(d, s, data).catch((e) => { this._error = e.message || String(e); this._render(); });
      const act = el.dataset.act;
      if (act === "press") el.addEventListener("click", () => call("button", "press", { entity_id: eid }));
      else if (act === "toggle") el.addEventListener("change", () => call(dom, el.checked ? "turn_on" : "turn_off", { entity_id: eid }));
      else if (act === "brightness") el.addEventListener("change", () => call("light", "turn_on", { entity_id: eid, brightness: Number(el.value) }));
      else if (act === "number") {
        el.addEventListener("input", () => {
          const v = root.querySelector(`[data-val="${eid}"]`); if (v) v.textContent = el.value;
          const cam = this._camera(); const p = cam && detectPtz(this._ptzEntities(cam));
          if (p && p.zoom === eid) this._autoTele();
        });
        el.addEventListener("change", () => call("number", "set_value", { entity_id: eid, value: Number(el.value) }));
      } else if (act === "select") el.addEventListener("change", () => call("select", "select_option", { entity_id: eid, option: el.value }));
    });
  }
}

const STYLE = `
  :host {
    display: block;
    background: var(--primary-background-color, #fff);
    color: var(--primary-text-color, #000);
    min-height: 100%;
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Inter", system-ui, sans-serif;
    font-size: 16px;
  }
  .wrap {
    padding: max(16px, env(safe-area-inset-left)) max(16px, env(safe-area-inset-right));
    max-width: 1200px;
    margin: 0 auto;
  }
  h1 { font-size: 2.125em; font-weight: 600; margin: 0 0 4px; letter-spacing: -0.02em; }
  h3 { font-size: 0.8125em; font-weight: 600; text-transform: uppercase; color: var(--secondary-text-color, #999); margin: 24px 0 12px; letter-spacing: 0.5px; }
  .muted { color: var(--secondary-text-color, #999); font-size: 0.9375em; }
  .err { background: var(--error-color, #ef5350); color: #fff; border-radius: 20px; padding: 8px 12px; font-size: 0.9375em; display: inline-block; }

  .grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
    gap: 12px;
  }
  .tile {
    background: var(--card-background-color, #f5f5f5);
    border-radius: 20px;
    overflow: hidden;
    cursor: pointer;
    box-shadow: 0 1px 3px rgba(0, 0, 0, 0.1);
    transition: all 150ms ease;
  }
  .tile:active { transform: scale(0.98); }
  .tile img, .noimg {
    width: 100%;
    aspect-ratio: 16/9;
    object-fit: cover;
    display: block;
    background: #000;
  }
  .noimg {
    color: #aaa;
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 0.9375em;
  }
  .meta {
    padding: 12px 14px;
    display: flex;
    align-items: center;
    gap: 10px;
    background: rgba(0, 0, 0, 0.3);
    backdrop-filter: blur(20px) saturate(180%);
    color: #fff;
  }
  .meta b { flex: 1; font-weight: 600; font-size: 0.9375em; }
  .dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    flex-shrink: 0;
  }
  .dot.on { background: #30d158; box-shadow: 0 0 8px rgba(48, 209, 88, 0.5); }
  .dot.off { background: #aaa; }

  .head {
    display: flex;
    align-items: flex-start;
    gap: 14px;
    margin-bottom: 16px;
    padding-top: max(0, env(safe-area-inset-top));
  }
  .back-btn {
    background: transparent;
    color: var(--primary-color, #0a84ff);
    border: 0;
    padding: 8px 0;
    font: inherit;
    cursor: pointer;
    font-size: 1.0625em;
    white-space: nowrap;
    flex-shrink: 0;
    transition: opacity 150ms ease;
  }
  .back-btn:active { opacity: 0.6; }
  .head-title { flex: 1; }
  .head-title h1 { margin: 0 0 2px; }
  .subhead { font-size: 0.8125em; color: var(--secondary-text-color, #999); margin: 0; }

  .tabs-seg {
    display: flex;
    gap: 8px;
    overflow-x: auto;
    margin-bottom: 20px;
    padding: 0 max(0, env(safe-area-inset-left)) 0 max(0, env(safe-area-inset-right));
    scrollbar-width: none;
  }
  .tabs-seg::-webkit-scrollbar { display: none; }
  .tab {
    background: transparent;
    color: var(--secondary-text-color, #999);
    border: 0;
    padding: 8px 14px;
    font: inherit;
    cursor: pointer;
    font-size: 0.9375em;
    white-space: nowrap;
    border-bottom: 2px solid transparent;
    transition: all 150ms ease;
  }
  .tab.act {
    color: var(--primary-text-color, #000);
    border-bottom-color: var(--primary-color, #0a84ff);
    font-weight: 600;
  }

  .body { animation: fadeIn 150ms ease; }
  @keyframes fadeIn { from { opacity: 0; } to { opacity: 1; } }

  #stream, .big {
    width: 100%;
    aspect-ratio: 16/9;
    background: #000;
    border-radius: 20px;
    display: block;
    overflow: hidden;
  }
  .big { max-height: 75vh; object-fit: contain; }

  .section { margin-bottom: 24px; }
  .pills { display: flex; flex-wrap: wrap; gap: 10px; }
  .pill {
    background: var(--card-background-color, #f5f5f5);
    color: var(--secondary-text-color, #999);
    border: 0;
    padding: 8px 12px;
    border-radius: 20px;
    font-size: 0.8125em;
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .pill::before {
    content: '';
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--secondary-text-color, #999);
    flex-shrink: 0;
  }
  .pill.active {
    background: var(--primary-color, #0a84ff);
    color: #fff;
    font-weight: 600;
  }
  .pill.active::before { background: #fff; }

  .ctrls {
    display: flex;
    flex-direction: column;
    background: var(--card-background-color, #f5f5f5);
    border-radius: 18px;
    overflow: hidden;
  }
  .ctrl {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 14px 16px;
    border-bottom: 1px solid rgba(0, 0, 0, 0.1);
  }
  .ctrl:last-child { border-bottom: 0; }
  .ctrl > label {
    font-size: 1.0625em;
    flex: 1;
  }
  .ctrl .in {
    display: flex;
    align-items: center;
    gap: 12px;
  }

  .toggle-wrap {
    position: relative;
    display: inline-block;
    width: 51px;
    height: 31px;
  }
  .toggle {
    display: none;
  }
  .toggle-track {
    position: absolute;
    top: 0;
    left: 0;
    width: 100%;
    height: 100%;
    background: #ccc;
    border-radius: 15.5px;
    cursor: pointer;
    transition: background 250ms ease;
  }
  .toggle-track::after {
    content: '';
    position: absolute;
    top: 2px;
    left: 2px;
    width: 27px;
    height: 27px;
    background: #fff;
    border-radius: 50%;
    box-shadow: 0 1px 3px rgba(0, 0, 0, 0.3);
    transition: left 250ms ease;
  }
  .toggle:checked ~ .toggle-track { background: #30d158; }
  .toggle:checked ~ .toggle-track::after { left: 22px; }
  .toggle:disabled ~ .toggle-track { opacity: 0.5; }

  .hidden-list { margin-top: 16px; }
  .hidden-list summary { cursor: pointer; }
  .hint { font-size: 0.75em; color: var(--secondary-text-color, #999); margin: 8px 4px 0; }
  .det-table { width: 100%; border-collapse: collapse; }
  .det-table th { font-size: 0.8125em; font-weight: 600; color: var(--secondary-text-color, #999); padding: 12px 16px 6px; text-align: center; }
  .det-table td { padding: 10px 16px; text-align: center; border-top: 1px solid rgba(0, 0, 0, 0.1); }
  .det-table td.det-name { text-align: left; font-size: 1.0625em; }
  .det-table td .toggle-wrap { vertical-align: middle; }
  ha-icon { --mdc-icon-size: 20px; vertical-align: middle; color: var(--secondary-text-color, #999); }
  h3 ha-icon { margin-right: 4px; }
  .det-mobile { display: none; }

  .slider {
    width: 140px;
    height: 4px;
    background: rgba(0, 0, 0, 0.1);
    border-radius: 2px;
    outline: 0;
    cursor: pointer;
    -webkit-appearance: none;
    appearance: none;
  }
  .slider::-webkit-slider-thumb {
    -webkit-appearance: none;
    appearance: none;
    width: 24px;
    height: 24px;
    background: var(--primary-color, #0a84ff);
    border-radius: 50%;
    cursor: pointer;
    box-shadow: 0 2px 8px rgba(0, 0, 0, 0.2);
  }
  .slider::-moz-range-thumb {
    width: 24px;
    height: 24px;
    background: var(--primary-color, #0a84ff);
    border-radius: 50%;
    cursor: pointer;
    border: 0;
    box-shadow: 0 2px 8px rgba(0, 0, 0, 0.2);
  }

  .dropdown {
    appearance: none;
    -webkit-appearance: none;
    background: transparent;
    border: 0;
    color: inherit;
    font: inherit;
    font-size: 1.0625em;
    cursor: pointer;
    padding-right: 20px;
    background-image: url("data:image/svg+xml;charset=UTF-8,%3csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23999' stroke-width='2'%3e%3cpolyline points='6 9 12 15 18 9'%3e%3c/polyline%3e%3c/svg%3e");
    background-repeat: no-repeat;
    background-position: right 0 center;
    background-size: 16px;
  }

  .btn-pill {
    background: var(--primary-color, #0a84ff);
    color: #fff;
    border: 0;
    border-radius: 20px;
    padding: 8px 14px;
    font: inherit;
    font-size: 0.9375em;
    font-weight: 500;
    cursor: pointer;
    transition: opacity 150ms ease;
  }
  .btn-pill:active { opacity: 0.7; }

  .val {
    color: var(--secondary-text-color, #999);
    text-align: right;
    font-size: 0.9375em;
  }

  .clips-container { animation: fadeIn 150ms ease; }
  .day-group { margin-bottom: 20px; }
  .day-group h3 { margin: 0 0 8px; }
  .clips-list {
    list-style: none;
    padding: 0;
    margin: 0;
    background: var(--card-background-color, #f5f5f5);
    border-radius: 18px;
    overflow: hidden;
  }
  .clips-list li {
    padding: 12px 16px;
    border-bottom: 1px solid rgba(0, 0, 0, 0.1);
    cursor: pointer;
    display: flex;
    gap: 10px;
    align-items: center;
    transition: all 150ms ease;
  }
  .clips-list li:last-child { border-bottom: 0; }
  .clips-list li:active { background: rgba(0, 0, 0, 0.05); }
  .clips-list li.act { background: var(--primary-color, #0a84ff); color: #fff; font-weight: 600; }
  .clips-list li.act .file { opacity: 0.8; }
  .time { font-weight: 600; min-width: 50px; }
  .file { font-size: 0.8125em; color: var(--secondary-text-color, #999); }
  .clips-list li.act .file { color: rgba(255, 255, 255, 0.8); }

  .player-modal {
    position: fixed;
    top: 0;
    left: 0;
    right: 0;
    bottom: 0;
    background: rgba(0, 0, 0, 0.9);
    z-index: 1000;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    padding: max(16px, env(safe-area-inset-top)) max(16px, env(safe-area-inset-right)) max(16px, env(safe-area-inset-bottom)) max(16px, env(safe-area-inset-left));
  }
  .close-modal {
    position: absolute;
    top: max(12px, env(safe-area-inset-top));
    right: max(12px, env(safe-area-inset-right));
    background: transparent;
    border: 0;
    color: #fff;
    cursor: pointer;
    font-size: 1.5em;
    width: 44px;
    height: 44px;
    display: flex;
    align-items: center;
    justify-content: center;
    z-index: 1001;
  }
  .zoomwrap { position: relative; overflow: hidden; touch-action: none; -webkit-user-select: none; user-select: none; }
  .zoomin { width: 100%; height: 100%; transform-origin: 0 0; will-change: transform; }
  .zpill { position: absolute; top: 10px; right: 10px; z-index: 2; padding: 4px 12px; border-radius: 14px; background: rgba(0,0,0,.6); color: #fff; font-size: .875em; opacity: 0; transition: opacity .3s; pointer-events: none; }
  .zpill.show { opacity: 1; }
  .livepill { position: absolute; top: 10px; left: 10px; z-index: 2; max-width: calc(100% - 140px); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; padding: 4px 12px; border-radius: 14px; background: rgba(0,0,0,.6); color: #fff; font-size: .875em; pointer-events: none; }
  .livepill[hidden] { display: none; }
  .livepill.on { background: #e5342b; font-weight: 600; letter-spacing: .04em; }
  .zgest { position: absolute; inset: 0; z-index: 3; touch-action: none; }
  .zoomin img, .zoomin ha-camera-stream { pointer-events: none !important; }
  .zbar { position: absolute; top: 4px; right: 4px; z-index: 4; display: flex; gap: 4px; pointer-events: none; }
  .zbar .zctl { pointer-events: auto; min-width: 44px; height: 44px; padding: 0 12px; border: 0; border-radius: 22px; background: rgba(0,0,0,.6); color: #fff; font: inherit; font-size: 1.0625em; cursor: pointer; -webkit-tap-highlight-color: transparent; }
  .zbar .zreset { display: none; }
  .zoomed .zbar .zreset { display: block; }
  .zbar .zx { display: none; }
  .fsmode .zbar .zx { display: block; }
  .fsmode .zbar .zfs { display: none; }
  .zpill { right: 56px; }
  #stream.fsmode { width: 100%; height: 100%; aspect-ratio: auto; border-radius: 0; max-height: none; }
  .fsmode .big { aspect-ratio: auto; height: 100%; max-height: none; }
  .kzfs { position: fixed; inset: 0; z-index: 1100; background: #000; padding: env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left); box-sizing: border-box; }
  .zhint { margin: 6px 0 0; font-size: .75em; opacity: .6; }
  .pm { position: fixed; inset: 0; z-index: 1000; display: flex; flex-direction: column; background: rgba(0,0,0,.96); color: #fff; touch-action: none; overscroll-behavior: contain; -webkit-user-select: none; user-select: none; padding: env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left); }
  .pm button, .pm a { border: 0; background: transparent; color: #fff; cursor: pointer; text-decoration: none; -webkit-tap-highlight-color: transparent; }
  .pm-head { display: flex; align-items: center; gap: 8px; padding: 6px 8px 6px 16px; min-height: 52px; }
  .pm-title { flex: 1; min-width: 0; display: flex; flex-direction: column; }
  .pm-title b { font-size: 1.0625em; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .pm-title span { font-size: .8125em; opacity: .65; }
  .pm-title span:empty { display: none; }
  .pm-x, .pm-actions button, .pm-actions a { width: 44px; height: 44px; display: inline-flex; align-items: center; justify-content: center; border-radius: 22px; }
  .pm-stage { position: relative; flex: 1; min-height: 0; display: flex; align-items: center; justify-content: center; }
  .pm .zoomwrap { width: 100%; height: 100%; border-radius: 0; background: #000; }
  .pm video { width: 100%; height: 100%; object-fit: contain; display: block; background: #000; }
  .pm-ctl { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; gap: 28px; pointer-events: none; opacity: 0; transition: opacity .25s; }
  .pm-ctl.show { opacity: 1; }
  .pm-ctl button { pointer-events: auto; display: flex; align-items: center; justify-content: center; border-radius: 50%; background: rgba(20,20,20,.55); -webkit-backdrop-filter: blur(12px); backdrop-filter: blur(12px); }
  .pm-ctl:not(.show) button { pointer-events: none; }
  .pm-ctl .pm-play { width: 72px; height: 72px; padding: 18px; box-sizing: border-box; }
  .pm-ctl .pm-skip { width: 52px; height: 52px; padding: 11px; box-sizing: border-box; }
  .pm-ctl button:active { transform: scale(.92); }
  /* Ladering liegt im Play-Knopf -> immer exakt konzentrisch */
  .pm-ctl .pm-play { position: relative; }
  .pm-ico { display: block; width: 100%; height: 100%; transition: opacity .2s; }
  .pm-spin { position: absolute; inset: -5px; border: 3px solid rgba(255,255,255,.2); border-top-color: #fff; border-radius: 50%; animation: spin 1s linear infinite; pointer-events: none; box-sizing: border-box; }
  .pm-play:has(.pm-spin:not([hidden])) .pm-ico { opacity: .35; }
  .pm-ctl:has(.pm-spin:not([hidden])) { opacity: 1; }
  .pm-ctl button { border: 0; margin: 0; color: #fff; -webkit-appearance: none; appearance: none; }
  .pm-spin[hidden], .pm-err[hidden] { display: none; }
  .pm-err { position: absolute; left: 16px; right: 16px; top: 50%; transform: translateY(-50%); text-align: center; padding: 14px; border-radius: 12px; background: rgba(0,0,0,.7); pointer-events: none; }
  .pm-slow { pointer-events: auto; display: flex; flex-direction: column; align-items: center; gap: 10px; }
  .pm-slow button { border: 0; border-radius: 18px; padding: 8px 16px; font: inherit; color: #fff; background: rgba(255,255,255,.22); }
  .pm-unmute { position: absolute; top: 10px; right: 10px; z-index: 3; display: flex; align-items: center; gap: 6px; border: 0; border-radius: 18px; padding: 7px 12px 7px 9px; font: inherit; font-size: .875em; color: #fff; background: rgba(20,20,20,.65); -webkit-backdrop-filter: blur(12px); backdrop-filter: blur(12px); }
  .pm-unmute svg { width: 20px; height: 20px; }
  .pm-unmute[hidden] { display: none; }
  .pm-hint { position: absolute; top: 50%; width: 40px; height: 40px; margin-top: -20px; display: flex; align-items: center; justify-content: center; opacity: 0; pointer-events: none; }
  .pm-hint.l { left: 6px; } .pm-hint.r { right: 6px; }
  .pm-hint.flash { animation: pmhint 1.6s ease-out; }
  @keyframes pmhint { 0% { opacity: 0; } 15% { opacity: .85; } 70% { opacity: .85; } 100% { opacity: 0; } }
  .pm-bottom { padding: 0 16px 8px; }
  .pm-seek { position: relative; height: 44px; touch-action: none; cursor: pointer; }
  .pm-track { position: absolute; left: 0; right: 0; top: 50%; height: 4px; margin-top: -2px; border-radius: 4px; background: rgba(255,255,255,.22); overflow: hidden; transition: height .12s, margin-top .12s; }
  .pm-seek.drag .pm-track { height: 8px; margin-top: -4px; border-radius: 8px; }
  .pm-buf, .pm-fill { position: absolute; left: 0; top: 0; bottom: 0; width: 0; }
  .pm-buf { background: rgba(255,255,255,.35); }
  .pm-fill { background: #fff; }
  .pm-knob { position: absolute; top: 50%; left: 0; width: 20px; height: 20px; margin: -10px 0 0 -10px; border-radius: 50%; background: #fff; box-shadow: 0 1px 6px rgba(0,0,0,.5); transform: scale(0); transition: transform .12s; pointer-events: none; }
  .pm-seek.drag .pm-knob { transform: scale(1); }
  .pm-bubble { position: absolute; bottom: 100%; left: 0; transform: translate(-50%, 0); padding: 4px 10px; border-radius: 12px; background: rgba(40,40,40,.92); font-size: .875em; font-variant-numeric: tabular-nums; opacity: 0; pointer-events: none; transition: opacity .12s; }
  .pm-seek.drag .pm-bubble { opacity: 1; }
  .pm-times { display: flex; justify-content: space-between; font-size: .8125em; opacity: .8; font-variant-numeric: tabular-nums; margin-top: -8px; }
  .pm-actions { display: flex; justify-content: space-around; align-items: center; padding-top: 4px; }
  .pm-actions .pm-txt { font-size: .9375em; font-weight: 600; font-variant-numeric: tabular-nums; }
  .pm-actions .on { color: #ff9f0a; }
  .pm-actions [hidden] { display: none; }
  @keyframes spin { to { transform: rotate(360deg); } }
  .clip-name {
    color: rgba(255, 255, 255, 0.8);
    font-size: 0.8125em;
    margin-top: 12px;
  }

  .atbox { position: relative; }
  .at-bar { position: absolute; top: 8px; left: 8px; right: 8px; z-index: 5; display: flex; align-items: center; gap: 10px; min-height: 40px; padding: 0 6px 0 14px; border-radius: 20px; color: #fff; font-size: .9em;
    background: rgba(30,30,34,.55); backdrop-filter: blur(16px) saturate(1.6); -webkit-backdrop-filter: blur(16px) saturate(1.6); border: 1px solid rgba(255,255,255,.15); }
  .at-bar.ok { background: rgba(48,209,88,.55); }
  .at-txt { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .at-x, .at-view { min-height: 32px; border: 0; border-radius: 16px; background: rgba(255,255,255,.2); color: #fff; font-size: 1em; cursor: pointer; padding: 0 12px; }
  .at-x { min-width: 32px; padding: 0; }
  .rec { width: 10px; height: 10px; border-radius: 50%; background: #ff453a; animation: recpulse 1.2s ease-in-out infinite; flex: none; }
  @keyframes recpulse { 50% { opacity: .25; } }
  .toast {
    position: fixed;
    bottom: max(16px, env(safe-area-inset-bottom));
    left: max(16px, env(safe-area-inset-left));
    right: max(16px, env(safe-area-inset-right));
    animation: slideUp 300ms ease;
    z-index: 999;
  }
  @keyframes slideUp { from { transform: translateY(100px); opacity: 0; } to { transform: translateY(0); opacity: 1; } }

  .live-wrap { display: grid; grid-template-columns: 1fr; gap: 16px; align-items: start; }
  .ptz-panel {
    background: var(--card-background-color, #f5f5f5);
    border-radius: 20px;
    padding: 4px 16px 16px;
    outline: 0;
    backdrop-filter: blur(20px) saturate(180%);
  }
  .ptz-panel summary { cursor: pointer; padding: 14px 0; min-height: 44px; box-sizing: border-box; font-weight: 600; }
  .ptz-panel > * + * { margin-top: 14px; }
  .dpad {
    position: relative; width: 180px; height: 180px; margin: 0 auto;
    display: grid; grid-template-columns: repeat(3, 1fr); grid-template-rows: repeat(3, 1fr);
    border-radius: 50%; background: rgba(127, 127, 127, 0.14);
    box-shadow: inset 0 1px 3px rgba(0, 0, 0, 0.15);
    touch-action: none; user-select: none; -webkit-user-select: none; -webkit-touch-callout: none;
  }
  .ptz-btn {
    border: 0; background: transparent; color: var(--primary-text-color, #000); font: inherit; font-size: 1.1em;
    min-width: 44px; min-height: 44px; cursor: pointer; border-radius: 50%;
    touch-action: none; user-select: none; -webkit-user-select: none; -webkit-tap-highlight-color: transparent;
    transition: background 100ms ease, transform 100ms ease;
  }
  .ptz-btn:disabled { opacity: 0.3; cursor: default; }
  .ptz-btn:active:not(:disabled), .ptz-btn.on { background: var(--primary-color, #0a84ff); color: #fff; transform: scale(0.94); }
  .dpad .u { grid-area: 1 / 2; } .dpad .l { grid-area: 2 / 1; } .dpad .r { grid-area: 2 / 3; } .dpad .d { grid-area: 3 / 2; }
  .dpad .ptz-mid { grid-area: 2 / 2; background: var(--card-background-color, #fff); box-shadow: 0 1px 4px rgba(0, 0, 0, 0.25); }
  .ptz-zoom { display: flex; align-items: center; justify-content: center; gap: 16px; }
  .ptz-zoom .ptz-btn { width: 56px; height: 44px; border-radius: 22px; background: rgba(127, 127, 127, 0.14); font-size: 1.4em; touch-action: none; }
  .ptz-presets { justify-content: center; }
  .ptz-preset { cursor: pointer; min-height: 44px; padding: 8px 14px; font: inherit; font-size: 0.8125em; }
  .ptz-preset::before { display: none; }
  .ptz-preset:active { opacity: 0.7; }

  .ov-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 8px; }
  .ov-head h1 { margin: 0; }
  .ov-btns { display: flex; gap: 8px; }
  .chips { display: flex; flex-wrap: wrap; gap: 8px; margin: 0 0 12px; }
  .chip { border: 0; font: inherit; font-size: 0.9375em; min-height: 34px; padding: 0 14px; border-radius: 17px; cursor: pointer; display: inline-flex; align-items: center; gap: 6px; background: rgba(127, 127, 127, 0.16); color: var(--primary-text-color, #000); transition: all 150ms ease; }
  .chip.act { background: var(--primary-color, #0a84ff); color: #fff; font-weight: 600; }
  .cdot { width: 9px; height: 9px; border-radius: 50%; display: inline-block; }
  .thumb { position: relative; flex: 0 0 120px; width: 120px; aspect-ratio: 16 / 9; border-radius: 10px; overflow: hidden; background: rgba(127, 127, 127, 0.25); display: flex; align-items: center; justify-content: center; color: rgba(127, 127, 127, 0.8); }
  .thumb ha-icon { --mdc-icon-size: 28px; }
  .thumb img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
  .clip-info { display: flex; flex-direction: column; gap: 4px; min-width: 0; align-items: flex-start; }
  .clip-info .time { font-size: 1.25em; }
  .trow { display: flex; align-items: center; gap: 8px; }
  .ticons { display: inline-flex; align-items: center; gap: 4px; }
  .ti { --mdc-icon-size: 18px; width: 18px; height: 18px; }
  .ti-people { color: var(--primary-color, #0a84ff); }
  .ti-visitor { color: #ff9f0a; }
  .ti-md, .ti.unk { color: gray; }
  .ti-md { opacity: 0.5; }
  .clips-list li.act .ti { color: #fff; }
  .sortrow { display: flex; align-items: center; gap: 10px; margin: 0 0 12px; }
  .sortrow .sort-seg { flex: 1; margin: 0; }
  .refresh-btn { flex: none; width: 36px; height: 36px; border-radius: 50%; border: 0; cursor: pointer; display: inline-flex; align-items: center; justify-content: center;
    background: var(--secondary-background-color, rgba(127,127,127,.15)); color: var(--primary-text-color, inherit); }
  .refresh-btn ha-icon { --mdc-icon-size: 20px; }
  .refresh-btn.spin ha-icon { animation: spin .8s linear infinite; }
  .clips-list li.pend { cursor: default; }
  .clips-list li.pend .file { color: var(--primary-color, #0a84ff); font-weight: 600; }
  .clips-list li.pend.stale .file { color: gray; font-weight: 400; }
  .pspin { width: 26px; height: 26px; border-radius: 50%; border: 3px solid rgba(127,127,127,.35); border-top-color: var(--primary-color, #0a84ff); animation: spin .8s linear infinite; }
  .clips-list li.new { animation: newclip 2s ease-out; }
  @keyframes newclip { from { background: rgba(10,132,255,.25); } to { background: transparent; } }
  .clips-list li.hl { box-shadow: inset 3px 0 0 var(--primary-color, #0a84ff); }
  .clips-list li.mo .time { color: gray; }
  .clips-list li.act.mo .time { color: #fff; }
  .pm-row { display: flex; align-items: center; gap: 8px; min-width: 0; }
  .pm-title .ticons { opacity: 1; flex: none; }
  .tbar { margin: 0 0 12px; }
  .tchips { display: flex; flex-wrap: wrap; gap: 8px; margin: 0 0 8px; }
  .tchip { border: 0; font: inherit; font-size: 0.875em; min-height: 32px; padding: 0 12px; border-radius: 16px; cursor: pointer; background: rgba(127, 127, 127, 0.16); color: var(--primary-text-color, #000); }
  .tchip.act { background: var(--primary-color, #0a84ff); color: #fff; font-weight: 600; }
  .thide { font-size: 0.875em; display: inline-flex; align-items: center; gap: 6px; cursor: pointer; }
  .clip-tags { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
  .clip-tags .badge { margin-left: 0; }
  .cam-pill { color: #fff; font-size: 0.75em; font-weight: 600; padding: 2px 10px; border-radius: 10px; }
  .btn-pill.ghost { background: var(--card-background-color, #f5f5f5); color: var(--primary-color, #0a84ff); display: inline-flex; align-items: center; gap: 6px; min-height: 36px; }
  .btn-pill.ghost ha-icon { color: inherit; --mdc-icon-size: 18px; }
  .icon-btn { background: transparent; border: 0; width: 44px; height: 44px; border-radius: 50%; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; }
  .icon-btn:active { background: rgba(127, 127, 127, 0.2); }
  .seg { display: flex; background: rgba(127, 127, 127, 0.16); border-radius: 12px; padding: 2px; margin: 0 0 12px; }
  .seg button { flex: 1; border: 0; background: transparent; color: var(--primary-text-color, #000); font: inherit; font-size: 0.9375em; min-height: 36px; border-radius: 10px; cursor: pointer; transition: all 150ms ease; }
  .seg button.act { background: var(--card-background-color, #fff); font-weight: 600; box-shadow: 0 1px 3px rgba(0, 0, 0, 0.2); }
  .rule { align-items: center; }
  .rule > label { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
  .rule-sub { overflow-wrap: anywhere; }
  .badge { display: inline-flex; align-items: center; gap: 2px; margin-left: 8px; padding: 1px 8px; border-radius: 10px; font-size: 0.7em; background: rgba(0, 0, 0, 0.08); }
  .badge ha-icon { --mdc-icon-size: 12px; }
  .clips-list li.act .badge { background: rgba(255, 255, 255, 0.25); }
  .rule .in { flex-shrink: 0; gap: 4px; }
  .backdrop { position: fixed; inset: 0; background: rgba(0, 0, 0, 0.4); z-index: 900; animation: fadeIn 150ms ease; }
  .sheet {
    position: fixed; left: 0; right: 0; bottom: 0; z-index: 901; max-height: 90vh; overflow-y: auto; box-sizing: border-box;
    max-width: 640px; margin: 0 auto; padding: 8px 16px max(16px, env(safe-area-inset-bottom));
    background: var(--primary-background-color, #fff); border-radius: 20px 20px 0 0; box-shadow: 0 -4px 24px rgba(0, 0, 0, 0.25);
    animation: slideUp 250ms ease;
  }
  .sheet h2 { font-size: 1.25em; margin: 12px 0 8px; }
  .sheet h3 { margin: 18px 0 8px; }
  .fld { display: block; font-size: 0.8125em; color: var(--secondary-text-color, #999); }
  .txt { width: 100%; box-sizing: border-box; margin-top: 4px; padding: 10px 14px; min-height: 44px; font: inherit; font-size: 1em; color: inherit; background: var(--card-background-color, #f5f5f5); border: 0; border-radius: 12px; outline: 0; }
  .pick { margin-top: 8px; background: var(--card-background-color, #f5f5f5); border-radius: 14px; overflow: hidden; max-height: 220px; overflow-y: auto; }
  .pick-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 10px 14px; min-height: 24px; cursor: pointer; border-bottom: 1px solid rgba(127, 127, 127, 0.2); }
  .pick-row:last-child { border-bottom: 0; }
  .pick-row small { display: block; color: var(--secondary-text-color, #999); font-size: 0.75em; }
  .pick-row .chk { color: var(--primary-color, #0a84ff); font-weight: 700; }
  .pick-empty { padding: 10px 14px; margin: 0; }
  .chips { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 8px; }
  .chip { border: 0; border-radius: 16px; padding: 6px 12px; font: inherit; font-size: 0.8125em; background: var(--primary-color, #0a84ff); color: #fff; cursor: pointer; }
  .sheet-btns { display: flex; align-items: center; gap: 8px; margin-top: 18px; }
  .grow { flex: 1; }

  @media (min-width: 900px) {
    .live-wrap { grid-template-columns: 1fr 320px; }
  }

  @media (prefers-reduced-motion) {
    * { animation-duration: 0.01ms !important; transition-duration: 0.01ms !important; }
  }

  @media (max-width: 600px) {
    .wrap { padding: max(12px, env(safe-area-inset-left)) max(12px, env(safe-area-inset-right)); }
    h1 { font-size: 1.75em; }
    .head { gap: 12px; }
    .back-btn { padding: 4px 0; }
    .grid { grid-template-columns: 1fr; gap: 10px; }
    .det-desktop { display: none; }
    .det-mobile { display: block; }
    .det-mobile h3 { margin: 16px 0 8px; }
    .ctrl { padding: 12px 14px; }
    .ctrl > label { font-size: 1em; }
    .slider { width: 120px; }
  }
`;

customElements.define("kamera-zentrale-panel", KameraZentralePanel);
