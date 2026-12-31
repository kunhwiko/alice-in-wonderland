// listen.js: Alice hears a short yes or no after she asks about a request,
// answers only that request, and only while it's still waiting.
import { intent, downsample, createUtterance, createEars, createHearing, RATE } from "../public/listen.js";
import { createVoice, browserVoice } from "../public/speech.js";
import { alice } from "../public/alice.js";
import { courtNews } from "../public/attention.js";

const fail = (msg) => { console.error(`FAIL: listen — ${msg}`); process.exit(1); };
const tick = () => new Promise((r) => setImmediate(r));

// --- what counts as an answer ---------------------------------------------
{
  const cases = {
    allow: ["Yes", "Yes.", "yeah", "Allow it", "Allow it.", "Approve", "Approved.", "Yes, approve.", "Yes approver.", "Go ahead", "Do it", "yes please",
      "Yes, do it.", "Yes, go ahead", "Yes, allow that", "Please do it", "Yes, thank you"],
    deny: ["No", "No.", "Nope", "Deny.", "Denied", "No deny that.", "Don't do that.", "Don’t", "do not", "Stop", "Stop!", "Cancel",
      // any no wins
      "No, go ahead", "Yes — no, wait", "Don't do it", "don't allow it",
      // a refusal with "allow" or "approve" in it is still a refusal
      "Not allowed", "I can't allow that", "I can’t allow that", "Won’t approve it", "cannot approve", "It isn't approved",
      "cant allow it", "wont do it", "do not allow it", "Disallow", "Disapproved", "Certainly not"],
    null: ["", "   ", "The", "A preview", "hmm", "Thank you", "(water running)",
      // has a yes in it, but isn't one; or a "not" that isn't a no
      "Approve what?", "Should I allow it?", "yes but wait", "who approved it", "approval", "not yet", "not sure", "I can't hear you",
      // too long to be an answer: conversation that happens to contain one
      "so I told him yes we should approve the budget", "can you just do it later today please"],
  };
  for (const [want, said] of Object.entries(cases)) {
    for (const s of said) {
      const got = intent(s);
      if (String(got) !== want) fail(`"${s}" was taken as ${got}, not ${want}`);
    }
  }
}

// --- downsampling: averaged, the right length -----------------------------
{
  const out = downsample(Float32Array.of(1, 1, 1, 4, 4, 4), 48000, 16000);
  if (out.length !== 2 || out[0] !== 1 || out[1] !== 4) fail(`downsampled to ${[...out]}`);
  if (downsample(Float32Array.of(0.5), 16000).length !== 1) fail("at the same rate it wasn't left alone");
  const long = downsample(new Float32Array(44100), 44100);
  if (long.length !== 16000) fail(`a second at 44.1 kHz became ${long.length} samples`);
}

// --- finding the answer in what the microphone hears ----------------------
const FRAME = 1600; // a tenth of a second at 16 kHz
const frame = (level) => Float32Array.from({ length: FRAME }, (_, i) => (i % 2 ? level : -level));
{
  // Quiet room, then speech, then a pause: done, with the speech and a moment before it.
  const u = createUtterance({ rate: RATE });
  const feed = (n, level) => { let s; for (let i = 0; i < n; i++) s = u.push(frame(level)); return s; };
  if (feed(10, 0.001) !== "waiting") fail("a quiet room was taken for speech");
  if (feed(8, 0.2) !== "speaking") fail("speech wasn't noticed");
  if (feed(6, 0.001) !== "speaking") fail("a short breath ended it");
  if (feed(2, 0.001) !== "done") fail("a pause didn't end it");
  const audio = u.audio();
  const seconds = audio.length / RATE;
  // 0.3 s before, 0.8 s of speech, 0.8 s of quiet after.
  if (seconds < 1.8 || seconds > 2.0) fail(`kept ${seconds}s`);
  if (Math.abs(audio[FRAME * 3 - 5]) > 0.01 || Math.abs(audio[FRAME * 3 + 5]) < 0.1) fail("the moment before wasn't kept, or the speech was clipped");

  // Nobody speaks: nothing, after the wait.
  const v = createUtterance({ rate: RATE, wait: 2 });
  let s;
  for (let i = 0; i < 25; i++) s = v.push(frame(0.002));
  if (s !== "nothing") fail(`silence ended as ${s}`);

  // Someone talks on and on: cut at the longest.
  const w = createUtterance({ rate: RATE, longest: 1 });
  for (let i = 0; i < 4; i++) w.push(frame(0.001));
  for (let i = 0; i < 9; i++) w.push(frame(0.3));
  if (w.push(frame(0.3)) !== "done") fail("endless talk wasn't cut off");

  // A noisy room: speech is what's well above it, not just above silence.
  const x = createUtterance({ rate: RATE });
  for (let i = 0; i < 10; i++) x.push(frame(0.05));
  if (x.push(frame(0.08)) !== "waiting") fail("a little louder than a noisy room was taken for speech");
  if (x.push(frame(0.3)) !== "speaking") fail("speech over a noisy room wasn't noticed");
}

// --- the microphone: opened for one answer, closed before sending ---------
function fakeMic({ refuse = false } = {}) {
  const mic = { opened: 0, open: 0, sent: [], frames: [] };
  mic.getUserMedia = async () => {
    if (refuse) throw new Error("NotAllowedError");
    mic.opened++;
    mic.open++;
    let stopped = false;
    return { getTracks: () => [{ stop: () => { if (!stopped) { stopped = true; mic.open--; } } }] };
  };
  mic.AudioContext = class {
    constructor() { this.sampleRate = 48000; mic.ctx = this; }
    createMediaStreamSource() { return { connect() {} }; }
    createScriptProcessor() { const n = { connect() {} }; mic.node = n; return n; }
    get destination() { return {}; }
    close() { this.closed = true; return Promise.resolve(); }
  };
  // Play what the microphone hears, a frame (at 48 kHz) at a time.
  mic.play = (level, n) => {
    for (let i = 0; i < n; i++) {
      const f = Float32Array.from({ length: 4800 }, (_, j) => (j % 2 ? level : -level));
      mic.node.onaudioprocess?.({ inputBuffer: { getChannelData: () => f } });
    }
  };
  mic.fetch = (url, opts) => {
    mic.sent.push({ url, samples: new Float32Array(opts.body).length, openWhenSent: mic.open });
    return Promise.resolve({ ok: true, json: async () => ({ text: mic.reply ?? "Yes." }) });
  };
  return mic;
}
{
  const mic = fakeMic();
  const ears = createEars(mic);
  ears.hear({ state: "ready" });
  if (!(await ears.ask()) || mic.open) fail("asking for the microphone left it open");
  let heard;
  ears.listen((t) => { heard = t; });
  await tick();
  mic.play(0.001, 5);
  mic.play(0.2, 6);
  mic.play(0.001, 8);
  await tick();
  await tick();
  if (heard !== "Yes.") fail(`heard ${heard}`);
  if (mic.sent.length !== 1 || mic.sent[0].url !== "/api/hear") fail(`sent ${JSON.stringify(mic.sent)}`);
  if (mic.sent[0].openWhenSent !== 0) fail("the microphone was still open while sending");
  const seconds = mic.sent[0].samples / RATE;
  if (seconds < 1.4 || seconds > 1.8) fail(`sent ${seconds}s, not the speech at 16 kHz`);

  // Nobody speaks: nothing sent, microphone closed.
  let none = "unset";
  ears.listen((t) => { none = t; });
  await tick();
  mic.play(0.001, 70);
  await tick();
  if (none !== null || mic.sent.length !== 1 || mic.open) fail("silence was sent, or left the microphone open");

  // Cancelled: closed, nothing said.
  let cancelled = "unset";
  const h = ears.listen((t) => { cancelled = t; });
  await tick();
  h.cancel();
  mic.play(0.3, 20);
  await tick();
  if (mic.open || cancelled !== "unset" || mic.sent.length !== 1) fail("a cancelled listen kept going");
}
{
  // The browser says no: not ready, and the button can say why.
  const ears = createEars(fakeMic({ refuse: true }));
  ears.hear({ state: "ready" });
  if ((await ears.ask()) !== false || ears.ready || ears.lacking !== "microphone") fail("a refused microphone wasn't noticed");
  const none = createEars({});
  if (none.present || none.lacking !== "server") fail("no microphone at all wasn't noticed");
  const off = createEars(fakeMic());
  off.hear({ state: "off" });
  if (off.lacking !== "server" || off.ready) fail("ears turned off on the server weren't noticed");
}

// --- hearing: which request, and when -------------------------------------
const owned = (id, pending) => ({ id, kind: "owned", status: "needs-you", name: id, pending, closedAt: null });
const perm = (id) => ({ id, kind: "permission", toolName: "Bash", input: { command: "ls" }, askedAt: 1 });
function fakeEars() {
  const e = { ready: true, listens: [], cancels: 0 };
  e.listen = (done) => {
    const l = { done, cancelled: false };
    e.listens.push(l);
    return { cancel: () => { l.cancelled = true; e.cancels++; } };
  };
  e.say = (text) => e.listens.at(-1).done(text);
  return e;
}
{
  const ears = fakeEars();
  const answers = [];
  const hearing = createHearing({ ears, decide: (a) => answers.push(a), on: true });
  const t = owned("deploy", perm("r1"));
  const todos = new Map([[t.id, t]]);

  // Only after a line about one permission request that's still waiting.
  hearing.after({ text: "Hello.", key: null, todoId: null }, todos);
  hearing.after({ text: "x", key: "req:r9", todoId: "deploy" }, todos); // not this request
  const q = owned("asker", { ...perm("q1"), kind: "question" });
  hearing.after({ text: "x", key: "req:q1", todoId: "asker" }, new Map([[q.id, q]]));
  if (ears.listens.length) fail("listened after a line that wasn't about a waiting permission request");

  hearing.after({ text: "deploy wishes…", key: "req:r1", todoId: "deploy" }, todos);
  if (ears.listens.length !== 1 || !hearing.busy) fail("didn't listen after asking about deploy");
  hearing.after({ text: "again", key: "req:r1", todoId: "deploy" }, todos);
  if (ears.listens.length !== 1) fail("listened twice at once");
  ears.say("Yes.");
  if (hearing.busy) fail("still busy after hearing");
  if (JSON.stringify(answers) !== JSON.stringify([{ todoId: "deploy", key: "req:r1", what: "allow", text: "Yes." }])) fail(`answered ${JSON.stringify(answers)}`);

  // Answered with a button while she listened: she stops.
  hearing.after({ text: "x", key: "req:r1", todoId: "deploy" }, todos);
  t.pending = null;
  hearing.follow(todos);
  if (hearing.busy || ears.cancels !== 1) fail("kept listening about a request already answered");

  // Answered meanwhile, words already on their way: shown, but not acted on.
  t.pending = perm("r2");
  hearing.after({ text: "x", key: "req:r2", todoId: "deploy" }, todos);
  t.pending = perm("r3"); // a new request, before the words come back
  ears.say("Yes.");
  if (answers.at(-1).what !== null) fail("words for one request answered the next");

  // Nothing heard: nothing decided.
  hearing.after({ text: "x", key: "req:r3", todoId: "deploy" }, todos);
  const before = answers.length;
  ears.say(null);
  if (answers.length !== before) fail("nothing heard still decided something");

  // Turned off mid-listen: stops at once; off, never listens.
  hearing.after({ text: "x", key: "req:r3", todoId: "deploy" }, todos);
  hearing.set(false);
  if (hearing.busy || ears.cancels !== 2) fail("turning off didn't stop the microphone");
  hearing.after({ text: "x", key: "req:r3", todoId: "deploy" }, todos);
  if (ears.listens.length !== 5) fail("listened while off");

  // Ears not ready (model loading, microphone refused): doesn't listen.
  const notReady = { ...fakeEars(), ready: false };
  createHearing({ ears: notReady, decide() {}, on: true }).after({ text: "x", key: "req:r3", todoId: "deploy" }, todos);
  if (notReady.listens.length) fail("listened without ears");
}

// --- with her voice: she listens after asking, and keeps quiet meanwhile --
{
  const said = [];
  const synth = {
    getVoices: () => [{ name: "Kate", lang: "en-GB", localService: true }],
    addEventListener() {},
    speak(u) { said.push(u.text); synth.current = u; },
    cancel() {},
    finish() { const u = synth.current; synth.current = null; u.onend?.(); },
  };
  const ears = fakeEars();
  let voice = null;
  const t = owned("deploy", perm("r1"));
  const todos = new Map([[t.id, t]]);
  const hearing = createHearing({ ears, decide: () => voice.tell("Very well."), on: true, onChange: () => { if (!hearing.busy) voice?.wake(); } });
  voice = createVoice({
    voices: [browserVoice({ synth, Utterance: class { constructor(x) { this.text = x; } } })],
    lines: alice, on: true,
    mayStart: () => !hearing.busy,
    onSaid: (item) => hearing.after(item, todos),
  });
  voice.news(courtNews([t]));
  voice.tell("Something else.");
  synth.finish(); // "deploy wishes to do something. May it?"
  if (ears.listens.length !== 1) fail("didn't listen after asking");
  if (said.length !== 1) fail("she spoke while listening");
  ears.say("No.");
  // The microphone closed: what she held back, then her reply.
  if (said[1] !== "Something else.") fail(`after listening she said ${JSON.stringify(said)}`);
  synth.finish();
  if (said[2] !== "Very well.") fail(`her reply was ${JSON.stringify(said)}`);
}

console.log("PASS: listen — a short yes or no, after she asks, for that request only, never while she speaks");
