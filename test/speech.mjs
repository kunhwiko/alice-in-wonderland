// speech.js: Alice speaks about sessions stopped on you, in order, and never
// about a request once it's been answered.
import { createVoice, pickVoice, browserVoice, kokoroVoice, sentences, chunks } from "../public/speech.js";
import { alice } from "../public/alice.js";
import { courtNews } from "../public/attention.js";

const fail = (msg) => { console.error(`FAIL: speech — ${msg}`); process.exit(1); };

// A fake speechSynthesis: records what it's asked to say, and lets the test
// say when a line has finished.
const KATE = { name: "Kate", lang: "en-GB", localService: true };
function fakeSynth(voices = [KATE]) {
  const s = {
    said: [], current: null, cancels: 0, voices, listeners: [], voicesUsed: [],
    getVoices: () => s.voices,
    addEventListener(type, f) { if (type === "voiceschanged") s.listeners.push(f); },
    listed(voices) { s.voices = voices; for (const f of s.listeners) f(); },
    speak(u) { s.said.push(u.text); s.voicesUsed.push(u.voice); s.current = u; },
    cancel() { s.cancels++; const u = s.current; s.current = null; u?.onerror?.(); },
    finish() { const u = s.current; s.current = null; u?.onend?.(); },
  };
  return s;
}
class Utterance { constructor(text) { this.text = text; } }

/**
 * Alice with the browser's voice, and her own in front of it if given — wired
 * as app.js wires them: a voice coming or going wakes her.
 */
function make({ synth, Utterance: U = Utterance, own = null, mayStart = () => true, on = false, onChange = () => {}, hold }) {
  let voice = null;
  const changed = () => { onChange(); voice?.wake(); };
  const browser = browserVoice({ synth, Utterance: synth ? U : undefined, onChange: changed });
  if (own) own.onChange = changed;
  voice = createVoice({ voices: own ? [own.voice, browser] : [browser], lines: alice, mayStart, on, hold });
  return voice;
}

function setup({ on = true, clicked = true, voices } = {}) {
  const synth = fakeSynth(voices);
  const state = { clicked, changes: 0 };
  const voice = make({ synth, mayStart: () => state.clicked, on, onChange: () => state.changes++ });
  return { synth, voice, state };
}

const owned = (id, pending, extra = {}) => ({
  id, kind: "owned", status: "needs-you", name: id, pending, closedAt: null, ...extra,
});
const perm = (id) => ({ id, kind: "permission", toolName: "Bash", input: { command: "rm -rf /tmp/x" }, askedAt: 1 });

// --- off by default, and silent while off ---------------------------------
{
  const synth = fakeSynth();
  const voice = make({ synth });
  const t = owned("deploy", perm("r1"));
  voice.news(courtNews([t]));
  if (voice.on || synth.said.length) fail("she spoke without being turned on");
}

// --- no speechSynthesis at all: unable, and nothing throws ----------------
{
  const voice = make({ synth: undefined });
  voice.set(true);
  voice.news(courtNews([owned("x", perm("r1"))]));
  if (voice.able || voice.on) fail("a browser with no speech claimed it could speak");
}

// --- turning her on says so, which is how you know the sound works --------
{
  const synth = fakeSynth();
  const voice = make({ synth });
  voice.set(true);
  if (synth.said[0] !== alice.voiceHello) fail("turning her on didn't say hello");
}

// --- a permission: the bubble's line, then her briefing once it's ready ---
{
  const { synth, voice } = setup();
  const t = owned("deploy", perm("r1"), { briefing: { key: "r1", status: "reading" } });
  const todos = new Map([[t.id, t]]);
  voice.news(courtNews([t]));
  if (synth.said[0] !== alice.errandCourt(courtNews([t]))) fail(`announcement was ${JSON.stringify(synth.said)}`);
  voice.follow(todos);
  synth.finish();
  if (synth.said.length !== 1) fail("she read a briefing that wasn't written yet");
  t.briefing = { key: "r1", status: "ready", text: "It wants to clear a cache." };
  voice.follow(todos);
  if (synth.said[1] !== "It wants to clear a cache.") fail(`briefing not read: ${JSON.stringify(synth.said)}`);
  // ...and only once.
  synth.finish();
  voice.follow(todos);
  if (synth.said.length !== 2) fail("the same briefing was read twice");
  // Never the command: that's decided on screen.
  if (synth.said.some((s) => s.includes("rm -rf"))) fail("she read the command aloud");
}

// --- lines wait their turn ------------------------------------------------
{
  const { synth, voice } = setup();
  const a = owned("a", perm("r1"));
  voice.news(courtNews([a]));
  const b = owned("b", { ...perm("r2"), kind: "question" });
  voice.news(courtNews([b]));
  if (synth.said.length !== 1) fail("she spoke over herself");
  synth.finish();
  if (synth.said[1] !== alice.errandCourt(courtNews([b]))) fail("the second line never came");
}

// --- answered before she got to it: never said ----------------------------
{
  const { synth, voice } = setup();
  const a = owned("a", perm("r1"));
  const b = owned("b", perm("r2"));
  const todos = new Map([[a.id, a], [b.id, b]]);
  voice.news(courtNews([a]));
  voice.news(courtNews([b]));
  // b is answered on screen while she's still talking about a.
  b.pending = null;
  b.status = "working";
  voice.follow(todos);
  synth.finish();
  if (synth.said.length !== 1) fail(`an answered request was still announced: ${JSON.stringify(synth.said)}`);
  // a is answered mid-sentence: she stops.
  const c = owned("c", perm("r3"));
  todos.set(c.id, c);
  voice.news(courtNews([c]));
  c.pending = null;
  voice.follow(todos);
  if (synth.cancels !== 1 || synth.current) fail("she kept talking about a request already answered");
}

// --- several at once: one line, and each briefing says whose --------------
{
  const { synth, voice } = setup();
  const a = owned("alpha", perm("r1"));
  const b = owned("beta", perm("r2"));
  const todos = new Map([[a.id, a], [b.id, b]]);
  voice.news(courtNews([a, b]));
  if (synth.said[0] !== alice.errandCourt(courtNews([a, b]))) fail("two at once weren't one line");
  synth.finish();
  b.briefing = { key: "r2", status: "ready", text: "B wants a thing." };
  voice.follow(todos);
  if (synth.said[1] !== alice.voiceAbout("beta", "B wants a thing.")) fail(`unnamed briefing: ${synth.said[1]}`);
}

// --- only what's stopped on you: not a finished turn, not Slack -----------
{
  const { synth, voice } = setup();
  voice.news([
    { key: "turn:u1", district: "court", kind: "turn", todo: owned("t", null) },
    { key: "slack:1", district: "tea", kind: "dm", item: { from: "Nishant" } },
  ]);
  if (synth.said.length) fail(`she spoke about ${JSON.stringify(synth.said)}`);
  // A terminal session asking: announced, though there's no briefing to follow.
  voice.news([{ key: "ext:i:1", district: "court", kind: "terminal", todo: { id: "i", name: "term" } }]);
  if (!synth.said[0]?.includes("terminal")) fail("a terminal session asking wasn't announced");
}

// --- before the page is clicked, she holds it, and says it once it is -----
{
  const { synth, voice, state } = setup({ clicked: false });
  voice.news(courtNews([owned("a", perm("r1"))]));
  if (synth.said.length) fail("she tried to speak before the page was clicked");
  state.clicked = true;
  voice.wake();
  if (synth.said.length !== 1) fail("what she held back wasn't said after the click");
}

// --- hushing her mid-sentence stops her and forgets the rest --------------
{
  const { synth, voice } = setup();
  voice.news(courtNews([owned("a", perm("r1"))]));
  voice.news(courtNews([owned("b", perm("r2"))]));
  voice.set(false);
  synth.finish();
  if (synth.said.length !== 1 || !synth.cancels) fail("hushing her didn't stop her");
}

// --- only voices of this computer's own: never Google's -------------------
{
  // Linux Chrome without a speech engine lists only Google's online voices.
  const google = { name: "Google UK English Female", lang: "en-GB", localService: false };
  const { synth, voice } = setup({ voices: [google] });
  voice.news(courtNews([owned("a", perm("r1"))]));
  if (synth.said.length) fail("she spoke through a network voice");
  if (voice.able || voice.lacking !== "voice") fail(`no local voice, yet able=${voice.able} lacking=${voice.lacking}`);
}
{
  // Every line names its voice: left unset, the browser would pick its own default.
  const { synth, voice } = setup();
  voice.news(courtNews([owned("a", perm("r1"))]));
  if (synth.voicesUsed[0] !== KATE) fail("a line was spoken without a voice chosen for it");
}

// --- voices listed late (Chrome): news waits for them, then is said -------
{
  const { synth, voice, state } = setup({ voices: [] });
  voice.news(courtNews([owned("a", perm("r1"))]));
  if (synth.said.length) fail("she spoke before any voice was listed");
  if (!voice.able) fail("an empty list at load was taken to mean there are no voices");
  synth.listed([KATE]);
  if (synth.said.length !== 1) fail("what was held for the voices wasn't said once they came");
  // ...and voices going away, after, makes her unable.
  synth.finish();
  const before = state.changes;
  synth.listed([]);
  synth.listed([{ name: "Google US English", lang: "en-US", localService: false }]);
  if (voice.able || state.changes !== before + 1) fail("losing her voice wasn't noticed");
}

// --- her voice: British and on-device, when there's a choice --------------
{
  const v = (name, lang, localService) => ({ name, lang, localService });
  const got = pickVoice([v("Samantha", "en-US", true), v("Google UK English Female", "en-GB", false),
                         v("Kate", "en-GB", true), v("Thomas", "fr-FR", true)]);
  if (got?.name !== "Kate") fail(`picked ${got?.name}`);
  if (pickVoice([v("Thomas", "fr-FR", true)]) !== null) fail("picked a voice that can't speak English");
  // A British voice that lives on Google's servers loses to an American one on
  // this machine: what she reads mustn't leave it.
  const near = pickVoice([v("Google UK English Female", "en-GB", false), v("Samantha", "en-US", true)]);
  if (near?.name !== "Samantha") fail(`picked a network voice over a local one: ${near?.name}`);
  if (pickVoice([v("Google UK English Female", "en-GB", false)]) !== null) fail("settled for a network voice");
}

/* ------------------------------------------------- her own voice (Kokoro) */

const tick = () => new Promise((r) => setImmediate(r));

// A fake /api/speak: holds each request until the test answers it.
function fakeServer() {
  const srv = { asked: [], waiting: [], aborted: 0 };
  srv.fetch = (url, opts) => new Promise((resolve, reject) => {
    const text = JSON.parse(opts.body).text;
    srv.asked.push(text);
    srv.waiting.push({
      text,
      give: () => resolve({ ok: true, blob: async () => ({ text }) }),
      refuse: (status = 500) => resolve({ ok: false, status }),
    });
    opts.signal.addEventListener("abort", () => { srv.aborted++; reject(new Error("aborted")); });
  });
  return srv;
}
class FakeAudio {
  static all = [];
  constructor(url) { this.url = url; this.paused = false; FakeAudio.all.push(this); }
  play() { return Promise.resolve(); }
  pause() { this.paused = true; }
  end() { this.onended?.(); }
}
const playing = () => FakeAudio.all.filter((a) => !a.paused && !a.ended);
const ownVoice = (srv, state = "ready") => {
  const box = { onChange: () => {} };
  box.voice = kokoroVoice({ fetch: srv.fetch, Audio: FakeAudio, toUrl: (b) => `blob:${b.text}`, onChange: () => box.onChange() });
  box.voice.hear({ engine: "kokoro", state });
  return box;
};

// --- sentences: split at stops, not inside paths or versions --------------
{
  const got = sentences("It wants to clear ./cache now. v1.2 is fine! Is that all?  Yes.");
  const want = ["It wants to clear ./cache now.", "v1.2 is fine!", "Is that all?", "Yes."];
  if (JSON.stringify(got) !== JSON.stringify(want)) fail(`sentences: ${JSON.stringify(got)}`);
}

// --- chunks: whole lines, broken only between sentences when long ---------
{
  const one = "Very well. I shall speak up when one of them needs you.";
  if (JSON.stringify(chunks(one)) !== JSON.stringify([one])) fail(`a short line was split: ${JSON.stringify(chunks(one))}`);
  const s = (c) => `${c.repeat(139)}.`; // 140 characters
  const got = chunks(`${s("a")} ${s("b")} ${s("c")}`);
  if (JSON.stringify(got) !== JSON.stringify([`${s("a")} ${s("b")}`, s("c")])) fail(`long line chunked as ${JSON.stringify(got)}`);
  if (got.some((c) => c.length > 300)) fail("a chunk was longer than allowed");
  const huge = `${"x".repeat(400)}.`;
  if (JSON.stringify(chunks(`Hi. ${huge}`)) !== JSON.stringify(["Hi.", huge])) fail("an over-long sentence wasn't kept whole");
}

// --- her own voice, when ready: each line asked for whole -----------------
{
  FakeAudio.all = [];
  const srv = fakeServer();
  const own = ownVoice(srv);
  const synth = fakeSynth();
  const voice = make({ synth, own, on: true });
  const t = owned("deploy", perm("r1"), { briefing: { key: "r1", status: "ready", text: "First part. Second part." } });
  voice.news(courtNews([t]));
  const announcement = alice.errandCourt(courtNews([t]));
  if (JSON.stringify(srv.asked) !== JSON.stringify([announcement]) || synth.said.length) fail(`announcement: asked ${JSON.stringify(srv.asked)}, browser said ${JSON.stringify(synth.said)}`);
  srv.waiting[0].give();
  await tick();
  FakeAudio.all[0].end();
  await tick();
  // Then the briefing, the same way.
  voice.follow(new Map([[t.id, t]]));
  if (JSON.stringify(srv.asked.slice(1)) !== JSON.stringify(["First part. Second part."])) fail(`briefing asked as ${JSON.stringify(srv.asked)}`);
  if (synth.said.length) fail("the browser spoke while her own voice was ready");
}

// --- a long line: its pieces asked for at once, played in order -----------
{
  FakeAudio.all = [];
  const srv = fakeServer();
  const own = ownVoice(srv);
  const voice = make({ synth: fakeSynth(), own, on: true });
  const s = (c) => `${c.repeat(199)}.`;
  const t = owned("a", perm("r1"), { briefing: { key: "r1", status: "ready", text: `${s("a")} ${s("b")}` } });
  voice.news(courtNews([t]));
  srv.waiting[0].give();
  await tick();
  FakeAudio.all[0].end();
  await tick();
  voice.follow(new Map([[t.id, t]]));
  if (srv.asked.length !== 3) fail(`a long briefing was asked for in ${srv.asked.length - 1} pieces`);
  srv.waiting[1].give();
  srv.waiting[2].give();
  await tick();
  if (FakeAudio.all.length !== 2) fail("the second piece played before the first had finished");
  FakeAudio.all[1].end();
  await tick();
  if (FakeAudio.all.length !== 3 || FakeAudio.all[2].url !== `blob:${s("b")}`) fail("the second piece never played");
}

// --- still loading: she waits for her own voice, if it's quick ------------
{
  FakeAudio.all = [];
  const srv = fakeServer();
  const own = ownVoice(srv, "loading");
  const synth = fakeSynth();
  const voice = make({ synth, own, on: true, hold: 40 });
  if (own.voice.state !== "waiting") fail("a voice still loading wasn't waiting");
  voice.news(courtNews([owned("a", perm("r1"))]));
  if (synth.said.length || srv.asked.length) fail("didn't wait for her own voice while it loaded");
  own.voice.hear({ engine: "kokoro", state: "ready" });
  if (srv.asked.length !== 1 || synth.said.length) fail("once ready, her own voice wasn't used for the waiting line");
  await new Promise((r) => setTimeout(r, 60));
  if (synth.said.length) fail("the browser said it as well, once the wait ran out");
}

// --- ...and if it isn't, the browser's says it, and hers takes over later --
{
  FakeAudio.all = [];
  const srv = fakeServer();
  const own = ownVoice(srv, "idle"); // nobody has asked the server to load it
  const synth = fakeSynth();
  const voice = make({ synth, own, on: true, hold: 30 });
  voice.news(courtNews([owned("a", perm("r1"))]));
  if (synth.said.length) fail("the browser spoke before the wait was up");
  await new Promise((r) => setTimeout(r, 60));
  if (synth.said.length !== 1 || srv.asked.length) fail(`after the wait, the browser didn't speak: ${JSON.stringify(synth.said)}`);
  synth.finish();
  own.voice.hear({ engine: "kokoro", state: "ready" });
  voice.news(courtNews([owned("b", perm("r2"))]));
  if (srv.asked.length !== 1 || synth.said.length !== 1) fail("once ready, her own voice wasn't used");
}

// --- preparable only when the server hasn't started on it -----------------
{
  const srv = fakeServer();
  const own = ownVoice(srv, "idle");
  if (!own.voice.preparable) fail("an idle voice wasn't preparable");
  own.voice.hear({ engine: "kokoro", state: "loading" });
  if (own.voice.preparable) fail("asked to prepare a voice already loading");
}

// --- hers fails before a word is heard: the same line, the browser's way --
{
  FakeAudio.all = [];
  const srv = fakeServer();
  const own = ownVoice(srv);
  const synth = fakeSynth();
  const voice = make({ synth, own, on: true });
  voice.news(courtNews([owned("a", perm("r1"))]));
  srv.waiting[0].refuse(500);
  await tick();
  if (synth.said[0] !== alice.errandCourt(courtNews([owned("a", perm("r1"))]))) fail(`no fallback: ${JSON.stringify(synth.said)}`);
}

// --- answered mid-line: she stops, and the rest isn't fetched or played ---
{
  FakeAudio.all = [];
  const srv = fakeServer();
  const own = ownVoice(srv);
  const synth = fakeSynth();
  const voice = make({ synth, own, on: true });
  const s = (c) => `${c.repeat(199)}.`; // three pieces
  const t = owned("a", perm("r1"), { briefing: { key: "r1", status: "ready", text: `${s("a")} ${s("b")} ${s("c")}` } });
  const todos = new Map([[t.id, t]]);
  voice.news(courtNews([t]));
  srv.waiting[0].give();
  await tick();
  FakeAudio.all[0].end();
  await tick();
  voice.follow(todos);
  srv.waiting[1].give();
  await tick();
  const speaking = FakeAudio.all.at(-1);
  t.pending = null;
  voice.follow(todos);
  await tick();
  if (!speaking.paused) fail("she kept talking about a request already answered");
  if (srv.aborted < 2) fail(`the rest of the line was still being made (aborted ${srv.aborted})`);
  if (synth.said.length) fail("the browser picked up a line that was dropped");
}

// --- neither voice: unable, and the button says why -----------------------
{
  const srv = fakeServer();
  const own = ownVoice(srv, "failed");
  const voice = make({ synth: fakeSynth([]), own });
  // The browser's list is empty: maybe "not yet", so still able for now...
  if (!voice.able) fail("gave up before the browser had listed its voices");
  const v2 = make({ synth: undefined, own });
  if (v2.able || v2.lacking !== "speech") fail(`no voice at all, yet able=${v2.able} lacking=${v2.lacking}`);
}

console.log("PASS: speech — off until asked, in turn, hushed once answered, never the command");
