// Wonderland's front door: one event stream, two panels, and the world.
//
// The world is drawn by world.js and only shows things; anything you decide
// is decided in a panel, where the literal request is on screen. world.js is
// imported dynamically, so a browser without WebGL — or the smoke test, which
// has no three.js — still gets a working page.
import { alice } from "/alice.js";
import { api, el, toast } from "/ui.js";
import { ingest, layOut, render as renderCourt, todos } from "/court.js";
import { tales, openTaleDialog } from "/tales.js";
import { setSlack, getSlack, renderTea, waiting as teaWaiting } from "/teaparty.js";
import { setHall, getHall, renderHall, troubled } from "/hall.js";
import { createNoticer, courtNews, teaNews, hallNews, lineup } from "/attention.js";
import { createVoice, kokoroVoice, browserVoice } from "/speech.js";
import { createEars, createHearing } from "/listen.js";

/* ------------------------------------------------------------ the chrome */

document.getElementById("title").textContent = alice.title;
document.getElementById("tagline").textContent = alice.tagline;
document.getElementById("new-btn").textContent = alice.newSession;
document.getElementById("new-go").textContent = alice.newSessionGo;
document.getElementById("new-name-label").textContent = alice.newSessionName;
document.getElementById("new-model-label").textContent = alice.newSessionModel;
for (const m of alice.models) {
  const opt = document.createElement("option");
  opt.value = m.id;
  opt.textContent = m.label;
  document.getElementById("new-model").append(opt);
}
document.getElementById("new-where-label").textContent = alice.newSessionWhere;
document.getElementById("new-what-label").textContent = alice.newSessionWhat;
document.getElementById("footer").append(
  alice.quote,
  Object.assign(document.createElement("cite"), { textContent: alice.quoteSource })
);

const places = {
  tea: document.getElementById("go-tea"),
  court: document.getElementById("go-court"),
  hall: document.getElementById("go-hall"),
};
for (const [key, b] of Object.entries(places)) {
  b.querySelector(".place-name").textContent = alice.districts[key];
  b.title = alice.districtHints[key];
  b.onclick = () => openPanel(panelKey === key ? null : key);
}

const HEART = (ring) =>
  "data:image/svg+xml," +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">` +
      `<rect width="32" height="32" rx="6" fill="${ring ? "#b8902f" : "#fffdf8"}"/>` +
      `<path d="M16 26S5 19 5 12.5A5.5 5.5 0 0 1 16 10a5.5 5.5 0 0 1 11 2.5C27 19 16 26 16 26z" fill="#c4384a"/>` +
      `</svg>`
  );

let faviconRing = null;
function setFavicon(ring) {
  if (faviconRing === ring) return; // don't thrash the DOM on every render
  faviconRing = ring;
  document.getElementById("favicon").href = HEART(ring);
}

/* ------------------------------------------------------------ her voice */

// Whether she may speak is kept in this browser only, like the panel width.
const VOICE_KEY = "wonderland.voice";
// Either voice coming or going changes what the button says, and may let
// held news out. Only ever called after `voice` exists (never while it's
// being made), so the reference below is safe.
const voiceChanged = () => {
  showVoice();
  showEars();
  voice.wake();
};
// Her own voice first; the browser's while hers loads, or if it can't.
const ownVoice = kokoroVoice({
  fetch: globalThis.fetch?.bind(globalThis),
  Audio: globalThis.Audio,
  toUrl: globalThis.URL?.createObjectURL,
  revoke: globalThis.URL?.revokeObjectURL,
  onChange: voiceChanged,
});
const voice = createVoice({
  voices: [
    ownVoice,
    browserVoice({
      synth: globalThis.speechSynthesis,
      Utterance: globalThis.SpeechSynthesisUtterance,
      onChange: voiceChanged,
    }),
  ],
  lines: alice,
  // Browsers refuse to play sound for a page nobody has clicked yet; until
  // then she holds her news, and wake() below lets it out. And she keeps
  // quiet while she's listening for your answer, or she'd hear herself.
  mayStart: () => (navigator.userActivation?.hasBeenActive ?? true) && !hearing.busy,
  // A line about a request, said to the end: put the request itself in sight,
  // since she doesn't read it out, and listen for the answer.
  onSaid: (item) => {
    if (item?.todoId) layOut(item.todoId);
    hearing.after(item, todos);
  },
  on: (() => {
    try {
      return localStorage.getItem(VOICE_KEY) === "on";
    } catch {
      return false;
    }
  })(),
  remember: (on) => {
    try {
      localStorage.setItem(VOICE_KEY, on ? "on" : "off");
    } catch {
      // not remembered, then
    }
  },
});

/** Ask the server to load her own voice, if she's on and it isn't loaded. */
function prepareOwnVoice() {
  if (voice.on && ownVoice.preparable) fetch("/api/voice/prepare", { method: "POST" }).catch(() => {});
}

const $voice = document.getElementById("voice-btn");
function showVoice() {
  $voice.textContent = voice.on ? "🔊" : "🔇";
  $voice.title =
    voice.lacking === "speech" ? alice.voiceUnable
    : voice.lacking === "voice" ? alice.voiceNone
    : !voice.on ? alice.voiceOff
    : voice.using === "kokoro" ? alice.voiceOn
    : alice.voiceOnBorrowed;
  $voice.setAttribute("aria-label", $voice.title);
  $voice.setAttribute("aria-pressed", String(voice.on));
  $voice.disabled = !voice.able;
}
$voice.onclick = () => {
  voice.set(!voice.on);
  // She only listens after she's asked, so without her voice there's nothing to listen for.
  if (!voice.on) hearing.stop();
  prepareOwnVoice();
  showVoice();
  showEars();
};

/* ------------------------------------------------------------ her ears */

const EARS_KEY = "wonderland.ears";
const ears = createEars({
  getUserMedia: navigator.mediaDevices?.getUserMedia?.bind(navigator.mediaDevices),
  AudioContext: globalThis.AudioContext ?? globalThis.webkitAudioContext,
  fetch: globalThis.fetch?.bind(globalThis),
  onChange: () => showEars(),
});
const hearing = createHearing({
  ears,
  on: (() => {
    try {
      return localStorage.getItem(EARS_KEY) === "on";
    } catch {
      return false;
    }
  })(),
  remember: (on) => {
    try {
      localStorage.setItem(EARS_KEY, on ? "on" : "off");
    } catch {
      // not remembered, then
    }
  },
  onChange: () => {
    showEars();
    // The microphone has closed: anything she was holding back can be said.
    if (!hearing.busy) voice.wake();
  },
  decide: answer,
});

/**
 * What she heard, acted on: the same request the buttons would send, said
 * aloud and shown either way, so you always know what she took you to mean.
 */
async function answer({ todoId, what, text }) {
  const todo = todos.get(todoId);
  const name = todo?.name ?? "the session";
  const p = todo?.pending;
  if (!what || !p) return toast(alice.heardShown(text, null, name));
  const body = what === "allow"
    ? { behavior: "allow", updatedInput: p.input }
    : { behavior: "deny", message: alice.heardDenyReason };
  // If it fails, api() says why; only what was actually done is announced.
  const { ok } = await api(`/api/pending/${p.id}`, body);
  if (!ok) return;
  toast(alice.heardShown(text, what, name));
  voice.tell(what === "allow" ? alice.heardAllow(name) : alice.heardDeny(name));
}

/** Ask the server to load her ears, if listening is on and they aren't loaded. */
function prepareEars() {
  if (hearing.on && ears.preparable) fetch("/api/ears/prepare", { method: "POST" }).catch(() => {});
}

const $ears = document.getElementById("ears-btn");
function showEars() {
  const on = hearing.on && voice.on;
  $ears.title =
    ears.lacking === "server" ? alice.earsUnable
    : ears.lacking === "microphone" ? alice.earsBlocked
    : !voice.on ? alice.earsNeedVoice
    : hearing.busy ? alice.earsHearing
    : !hearing.on ? alice.earsOff
    : ears.ready ? alice.earsOn
    : alice.earsLoading;
  $ears.setAttribute("aria-label", $ears.title);
  $ears.setAttribute("aria-pressed", String(on));
  $ears.classList.toggle("hearing", hearing.busy);
  $ears.disabled = !voice.on || ears.lacking === "server";
}
$ears.onclick = async () => {
  if (hearing.on) {
    hearing.set(false);
    return;
  }
  // Asked now, while you're clicking, rather than out of the blue later.
  if (!(await ears.ask())) return showEars();
  hearing.set(true);
  prepareEars();
  voice.tell(alice.earsHello);
};
showVoice();
showEars();
for (const ev of ["pointerdown", "keydown"]) document.addEventListener(ev, () => voice.wake());

/* ------------------------------------------------------------- the panel */

const $panel = document.getElementById("panel");
const views = {
  tea: document.getElementById("tea"),
  court: document.getElementById("court"),
  hall: document.getElementById("hall"),
};
let panelKey = null;

function openPanel(key) {
  panelKey = key;
  $panel.hidden = !key;
  document.body.classList.toggle("panel-open", Boolean(key));
  for (const [k, v] of Object.entries(views)) v.hidden = k !== key;
  for (const [k, b] of Object.entries(places)) b.classList.toggle("active", k === key);
  if (key) {
    document.getElementById("panel-title").textContent = alice.districts[key];
    document.getElementById("panel-hint").textContent = alice.districtHints[key];
  }
  world?.focus(key, { cover: panelW / innerWidth });
}

document.getElementById("panel-close").onclick = () => openPanel(null);

/*
 * Wider, for reading: drag the panel's left edge, or let « / » switch it
 * between its usual width and most of the screen. The width you chose is
 * kept in this browser (and only this browser — it's a convenience).
 */
const USUAL_W = 560;
const WIDTH_KEY = "wonderland.panelWidth";
const $expand = document.getElementById("panel-expand");
const $grip = document.getElementById("panel-grip");
$grip.title = alice.panelGrip;

let wantedW = USUAL_W;
let panelW = USUAL_W; // wantedW, as far as this window allows
try {
  wantedW = Number(localStorage.getItem(WIDTH_KEY)) || USUAL_W;
} catch {
  // no storage (a private window, say): the usual width it is
}
const wideW = () => Math.min(1100, innerWidth * 0.92);
const isWide = () => wantedW > USUAL_W + 40;

/** Apply `wantedW`, clamped to what this window can hold. */
function sizePanel() {
  panelW = Math.round(Math.min(Math.max(wantedW, 380), innerWidth - 60));
  document.documentElement.style.setProperty("--panel-w", `${panelW}px`);
  // No room left beside it for the HUD's buttons.
  document.body.classList.toggle("panel-wide", innerWidth - panelW < 820);
  $expand.textContent = isWide() ? "»" : "«";
  $expand.title = isWide() ? alice.panelNarrower : alice.panelWider;
  $expand.setAttribute("aria-label", $expand.title);
  // Keep the district in view in whatever the panel leaves of the screen.
  if (panelKey) world?.focus(panelKey, { cover: panelW / innerWidth });
}
function setPanelWidth(w) {
  wantedW = w;
  sizePanel();
  try {
    localStorage.setItem(WIDTH_KEY, String(Math.round(w)));
  } catch {
    // not remembered, then
  }
}
const toggleWide = () => setPanelWidth(isWide() ? USUAL_W : wideW());
$expand.onclick = toggleWide;
$grip.addEventListener("dblclick", toggleWide);
$grip.addEventListener("pointerdown", (e) => {
  $grip.setPointerCapture(e.pointerId);
  document.body.classList.add("resizing");
  const move = (ev) => setPanelWidth(innerWidth - ev.clientX);
  const up = () => {
    document.body.classList.remove("resizing");
    $grip.removeEventListener("pointermove", move);
    $grip.removeEventListener("pointerup", up);
    $grip.removeEventListener("pointercancel", up);
  };
  $grip.addEventListener("pointermove", move);
  $grip.addEventListener("pointerup", up);
  $grip.addEventListener("pointercancel", up);
});
addEventListener("resize", sizePanel);
sizePanel();
document.addEventListener("keydown", (e) => {
  // Esc belongs to the dialog while it's open.
  if (e.key === "Escape" && panelKey && !document.querySelector("dialog[open]")) openPanel(null);
});

/* ------------------------------------------------------------------ state */

// Declared before the stream opens: events can arrive while the world is
// still being built, and render() must not meet these uninitialised.
let world = null;
// Set once the world has failed to load: from then on, news goes on without it.
let worldless = false;
// Whether the server's hello has arrived. Until it has, the page knows of
// nothing, and a baseline taken then would make everything news.
let greeted = false;
// Your home folder, from the hello: where a new session works unless you say.
let home = "";
const noticer = createNoticer();
const pick = (xs) => xs[Math.floor(Math.random() * xs.length)];

/**
 * Send Alice wherever there's news. Grouped by district, so five letters
 * arriving together are one walk to the Tea Party, not five.
 */
function sendAlice() {
  // Without a world (no WebGL) there's nowhere to walk, but she can still speak.
  if (!greeted || (!world && !worldless)) return;
  const { fresh, oldest } = noticer.notice([
    ...teaNews(getSlack()), ...courtNews([...todos.values()]), ...hallNews(getHall()),
  ]);
  voice.news(fresh);
  if (!world) return;
  if (oldest) world.errand(oldest.district, alice.errandStart);
  const say = { court: alice.errandCourt, tea: alice.errandTea, hall: alice.errandHall };
  for (const district of ["court", "tea", "hall"]) {
    const news = fresh.filter((n) => n.district === district);
    if (news.length) world.errand(district, say[district](news), { onTheWay: pick(alice.errandOnTheWay) });
  }
}

/* ----------------------------------------------------------------- render */

/**
 * Redraw. Each panel rebuilds itself whole, so only the ones whose news this
 * is: there's no sense disturbing the others.
 */
function render({ court = true, tea = true, hall = true } = {}) {
  if (court) {
    renderCourt();
    voice.follow(todos);
    hearing.follow(todos);
  }
  if (tea) renderTea();
  if (hall) renderHall();

  const { waiting, others } = lineup([...todos.values()]);
  const letters = teaWaiting();
  const count = (n) => (n ? String(n) : "");
  places.tea.querySelector(".place-count").textContent = count(letters.length);
  places.court.querySelector(".place-count").textContent = count(waiting.length);
  // Not in the tab's count below: a locked door isn't someone waiting on you.
  const shut = troubled();
  places.hall.querySelector(".place-count").textContent = count(shut.length);

  world?.update({
    // A letter glows for its first half hour.
    tea: { items: letters.map((i) => ({ id: i.id, fresh: Date.now() - Number(i.latestTs) * 1000 < 30 * 60_000 })) },
    court: { waiting, others },
    hall: { servers: getHall()?.servers ?? [], skills: getHall()?.skills ?? [] },
  });

  // A count in the tab title and a gold ring on the favicon, so a waiting
  // thing is obvious even with the tab in the background.
  const total = waiting.length + letters.length;
  document.title = total ? `(${total}) ${alice.title}` : alice.title;
  document.getElementById("tagline").textContent = waiting.length ? alice.needsYou(waiting.length) : alice.tagline;
  setFavicon(waiting.length > 0);
}

/* ------------------------------------------------------------------ wire */

function onEvent(e) {
  const ev = JSON.parse(e.data);
  if (ev.type === "slack") {
    setSlack(ev.slack);
    render({ court: false, hall: false });
    sendAlice();
    return;
  }
  if (ev.type === "hall") {
    setHall(ev.hall);
    render({ court: false, tea: false });
    sendAlice();
    return;
  }
  if (ev.type === "voice") {
    ownVoice.hear(ev.voice);
    prepareOwnVoice();
    return;
  }
  if (ev.type === "ears") {
    ears.hear(ev.ears);
    prepareEars();
    return;
  }
  const hello = ev.type === "hello";
  if (hello) {
    ownVoice.hear(ev.voice);
    prepareOwnVoice();
    ears.hear(ev.ears);
    prepareEars();
    greeted = true;
    home = ev.home ?? home;
    setSlack(ev.slack);
    setHall(ev.hall);
  }
  if (!ingest(ev)) return;
  render({ tea: hello, hall: hello });
  sendAlice();
}

/**
 * The stream reconnects by itself after a dropped connection, but not once
 * it's CLOSED — which Chrome was seen to do to a stream opened while the page
 * was busy building the world. A closed stream would leave the page deaf
 * until reloaded, so open a new one. Each reconnect starts with a hello, which
 * brings everything back up to date.
 */
function connect() {
  const es = new EventSource("/api/events");
  es.onmessage = onEvent;
  es.onerror = () => {
    if (es.readyState === EventSource.CLOSED) setTimeout(connect, 2000);
  };
}
connect();

/* ------------------------------------------------------------- the world */

try {
  const { createWorld } = await import("/world.js");
  world = createWorld({
    canvas: document.getElementById("world"),
    overlay: document.getElementById("overlay"),
    names: alice.districts,
    onDistrict: (key) => openPanel(key),
  });
  // The hello may well have arrived while it was being built. If it has,
  // what it brought is the baseline, and Alice starts at the oldest of it.
  render();
  sendAlice();
} catch (err) {
  console.warn("Wonderland couldn't be drawn:", err);
  worldless = true;
  sendAlice();
  const n = document.getElementById("no-world");
  n.textContent = alice.noWorld;
  n.hidden = false;
  // No signs to click, so the buttons up top are the way in.
  for (const b of Object.values(places)) b.hidden = false;
}

const dialog = document.getElementById("new-dialog");
const newForm = document.getElementById("new-form");

const $taleBtn = document.getElementById("tale-btn");
$taleBtn.textContent = alice.taleNew;
$taleBtn.onclick = () => openTaleDialog(todos.values());

document.getElementById("new-tale-label").textContent = alice.newSessionTale;

document.getElementById("new-btn").onclick = () => {
  // Asked only once there's a tale it could be part of.
  document.getElementById("new-tale-row").hidden = !tales.size;
  document.getElementById("new-tale").replaceChildren(
    el("option", { value: "", textContent: alice.newSessionNoTale }),
    ...[...tales.values()].map((t) => el("option", { value: t.id, textContent: t.name })),
  );
  // Every time it opens: closing it clears the form.
  if (!newForm.cwd.value) newForm.cwd.value = home;
  dialog.showModal();
};

// Two ways out: the ✕, and Esc (which <dialog> gives us free).
// Clicking the backdrop deliberately isn't one: a stray click, or a text
// selection dragged past the edge, shouldn't throw away a half-written prompt.
const dismiss = () => {
  newForm.reset();
  dialog.close();
};
document.getElementById("new-dismiss").onclick = dismiss;
dialog.addEventListener("cancel", () => newForm.reset()); // Esc

newForm.onsubmit = async (e) => {
  const cwd = newForm.cwd.value.trim();
  const prompt = newForm.prompt.value.trim();
  const name = newForm.sessionName.value.trim();
  const model = newForm.sessionModel.value;
  const taleId = newForm.sessionTale.value;
  if (!cwd || !prompt) return;
  newForm.reset();
  const { ok } = await api("/api/sessions", { cwd, prompt, name, model, taleId });
  // It'll be a soldier at Court, so that's where to look.
  if (ok) openPanel("court");
};

// Ages ("3m ago") drift; redraw the Tea Party and the Hall now and then to
// keep them honest.
setInterval(() => render({ court: false }), 60_000);
