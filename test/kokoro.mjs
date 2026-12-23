// server/kokoro.js: loaded only when asked, once, and safely; one line at a
// time; and nothing said when it isn't ready. A fake model stands in for the
// real one, which is 160 MB and slow to load.
import { createKokoro, MAX_TEXT, parseVoice, mixVoices } from "../server/kokoro.js";

const fail = (msg) => { console.error(`FAIL: kokoro — ${msg}`); process.exit(1); };
const quiet = { warn() {} };

function fakeModel({ voices = { bf_alice: {}, bf_emma: {}, bf_isabella: {}, bf_lily: {}, af_bella: {} } } = {}) {
  const m = {
    voices, made: [], running: 0, most: 0,
    async generate(text, { voice, speed }) {
      m.running++;
      m.most = Math.max(m.most, m.running);
      await new Promise((r) => setTimeout(r, 5));
      m.running--;
      m.made.push({ text, voice, speed });
      return {
        audio: Float32Array.of(0.1, text === "Silent." ? NaN : -0.1),
        sampling_rate: 24000,
        toWav() { return new TextEncoder().encode(`RIFF:${voice}:${this.sampling_rate}:${text}`).buffer; },
      };
    },
  };
  return m;
}

// --- off: never loads, never speaks ---------------------------------------
{
  let loads = 0;
  const k = createKokoro({ broadcast() {}, cacheDir: "/x", enabled: false, load: async () => { loads++; } });
  if (k.snapshot().state !== "off") fail("WONDERLAND_VOICE=browser didn't turn it off");
  if (await k.prepare() !== false || loads) fail("an off voice was loaded");
}

// --- nothing loaded until a page asks; then once, however often it asks ----
{
  let loads = 0;
  const events = [];
  const model = fakeModel();
  const k = createKokoro({
    broadcast: (e) => events.push(e.voice.state), cacheDir: "/models",
    load: async ({ cacheDir }) => { loads++; if (cacheDir !== "/models") fail("model not kept in cacheDir"); return model; },
  });
  if (k.snapshot().state !== "idle" || loads) fail("loaded before anyone asked");
  try {
    await k.speak("hello");
    fail("spoke before it was ready");
  } catch (err) {
    if (err.status !== 409) fail(`not-ready should be a 409, was ${err.status}`);
  }
  const [a, b] = await Promise.all([k.prepare(), k.prepare()]);
  await k.prepare();
  if (!a || !b || loads !== 1) fail(`asked three times, loaded ${loads} times`);
  if (JSON.stringify(events) !== JSON.stringify(["loading", "ready"])) fail(`pages were told ${JSON.stringify(events)}`);

  // --- one line at a time, in the order asked ----------------------------
  const wavs = await Promise.all([k.speak("One."), k.speak("Two."), k.speak("Three.")]);
  if (model.most !== 1) fail(`${model.most} lines were made at once`);
  if (model.made.map((m) => m.text).join(" ") !== "One. Two. Three.") fail("lines came out of order");
  if (!wavs.every((w) => Buffer.isBuffer(w) && w.toString().startsWith("RIFF:bf_isabella:"))) fail("didn't return WAVs in her voice");
  // Younger: made slower by the lift, and marked to play that much faster.
  if (Math.abs(model.made[0].speed - 1 / 1.12) > 1e-9) fail(`made at speed ${model.made[0].speed}, not 1/1.12`);
  if (!wavs[0].toString().startsWith(`RIFF:bf_isabella:${Math.round(24000 * 1.12)}:`)) fail(`not lifted: ${wavs[0]}`);

  // --- nobody waiting any more: not made at all -------------------------
  const before = model.made.length;
  if ((await k.speak("Never mind.", () => true)) !== null || model.made.length !== before) fail("made a line nobody was waiting for");

  // --- the page can't make her read a novel, or nothing -----------------
  await k.speak("x".repeat(MAX_TEXT + 500));
  if (model.made.at(-1).text.length !== MAX_TEXT) fail("text wasn't capped");
  try {
    await k.speak("   ");
    fail("spoke nothing");
  } catch (err) {
    if (err.status !== 400) fail(`empty text should be a 400, was ${err.status}`);
  }

  // --- a line that comes out as NaN is an error, not a silent WAV --------
  await k.speak("Silent.").then(() => fail("a NaN line was passed off as audio"), (err) => {
    if (!/NaN/.test(err.message)) fail(`NaN line failed for the wrong reason: ${err.message}`);
  });

  // --- one failed line doesn't jam the rest ------------------------------
  const real = model.generate;
  model.generate = async () => { throw new Error("boom"); };
  await k.speak("Bad.").then(() => fail("a failing line reported success"), () => {});
  model.generate = real;
  if (!(await k.speak("Good."))) fail("a failure jammed the queue");
}

// --- can't load: failed, says why, and the next ask tries again ------------
{
  let loads = 0;
  const events = [];
  const k = createKokoro({
    broadcast: (e) => events.push(e.voice), cacheDir: "/x", log: quiet,
    load: async () => {
      loads++;
      if (loads === 1) throw Object.assign(new Error("Cannot find package 'kokoro-js'"), { code: "ERR_MODULE_NOT_FOUND" });
      return fakeModel();
    },
  });
  if (await k.prepare() !== false) fail("a failed load reported success");
  const failed = events.at(-1);
  if (failed.state !== "failed" || !/isn't installed/.test(failed.error)) fail(`failure not explained: ${JSON.stringify(failed)}`);
  if (await k.prepare() !== true || loads !== 2) fail("a second ask didn't try again");
}

// --- a lift that makes no sense is replaced, with a word in the log --------
{
  const warned = [];
  const k = createKokoro({ broadcast() {}, cacheDir: "/x", lift: 3, log: { warn: (m) => warned.push(m) }, load: async () => fakeModel() });
  if (k.snapshot().lift !== 1.12 || !warned.length) fail(`lift 3 was let through: ${k.snapshot().lift}`);
  const none = createKokoro({ broadcast() {}, cacheDir: "/x", lift: NaN, log: quiet, load: async () => fakeModel() });
  if (none.snapshot().lift !== 1.12) fail("a lift that isn't a number was let through");
}

// --- a voice it doesn't have: failed, naming the ones it does --------------
{
  const k = createKokoro({ broadcast() {}, cacheDir: "/x", voice: "bf_nobody", log: quiet, load: async () => fakeModel() });
  await k.prepare();
  const s = k.snapshot();
  if (s.state !== "failed" || !/bf_alice/.test(s.error)) fail(`unknown voice not caught: ${JSON.stringify(s)}`);
}

// --- blends: read, weighed, and mixed ------------------------------------
{
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  if (!same(parseVoice("bf_isabella"), [{ id: "bf_isabella", weight: 1 }])) fail("a single voice wasn't read");
  if (!same(parseVoice(" bf_isabella:0.7 , af_heart:0.3 ").map((p) => p.id), ["bf_isabella", "af_heart"])) fail("a blend wasn't read");
  // Weights needn't add up to 1; they're shares.
  const shares = parseVoice("bf_isabella:3,af_heart:1");
  if (Math.abs(shares[0].weight - 0.75) > 1e-9 || Math.abs(shares[1].weight - 0.25) > 1e-9) fail(`shares not scaled: ${JSON.stringify(shares)}`);
  if (Math.abs(parseVoice("bf_isabella,af_heart")[1].weight - 0.5) > 1e-9) fail("no weights didn't mean equal shares");
  for (const bad of ["", ",", "bf_isabella:0", "bf_isabella:-1", "bf_isabella:x", "bf_isabella:", "bf_isabella:1:2",
    "bf_isabella,bf_isabella", "../etc/passwd", "bf_isabella:Infinity"]) {
    if (parseVoice(bad) !== null) fail(`${JSON.stringify(bad)} was taken as a voice`);
  }

  const mixed = mixVoices([Float32Array.of(1, 0, 2), Float32Array.of(0, 1, 4)], [0.75, 0.25]);
  if (!same([...mixed], [0.75, 0.25, 2.5])) fail(`mixed wrong: ${[...mixed]}`);

  // The model is handed the blend, and lines are spoken as its first voice.
  const model = fakeModel({ voices: { bf_isabella: {}, af_heart: {} } });
  let given = null;
  const k = createKokoro({ broadcast() {}, cacheDir: "/x", voice: "bf_isabella:0.7,af_heart:0.3", load: async ({ parts }) => { given = parts; return model; } });
  await k.prepare();
  if (!same(given?.map((p) => p.id), ["bf_isabella", "af_heart"])) fail(`model given ${JSON.stringify(given)}`);
  if (k.snapshot().voice !== "bf_isabella:0.7,af_heart:0.3") fail(`snapshot says ${k.snapshot().voice}`);
  await k.speak("Hello.");
  if (model.made.at(-1).voice !== "bf_isabella") fail(`a blend spoke as ${model.made.at(-1).voice}`);

  // A blend with a voice Kokoro hasn't got fails, naming it.
  const missing = createKokoro({ broadcast() {}, cacheDir: "/x", voice: "bf_isabella:0.5,bf_nobody:0.5", log: quiet, load: async () => fakeModel() });
  await missing.prepare();
  if (missing.snapshot().state !== "failed" || !/bf_nobody/.test(missing.snapshot().error)) fail(`unknown voice in a blend not caught: ${JSON.stringify(missing.snapshot())}`);

  // Nonsense is replaced with the default, with a word in the log.
  const warned = [];
  const odd = createKokoro({ broadcast() {}, cacheDir: "/x", voice: "isabella please", log: { warn: (m) => warned.push(m) }, load: async () => fakeModel() });
  if (odd.snapshot().voice !== "bf_isabella:0.7,bf_lily:0.3" || !warned.length) fail(`nonsense voice let through: ${odd.snapshot().voice}`);
}

// --- Alice's own: Isabella 70 / Lily 30, lifted 12% ------------------------
{
  let given = null;
  const k = createKokoro({ broadcast() {}, cacheDir: "/x", load: async (o) => { given = o; return fakeModel(); } });
  const s = k.snapshot();
  if (s.voice !== "bf_isabella:0.7,bf_lily:0.3" || s.lift !== 1.12 || "phrasing" in s) fail(`default voice is ${JSON.stringify(s)}`);
  await k.prepare();
  if (JSON.stringify(given.parts.map((p) => [p.id, p.weight])) !== JSON.stringify([["bf_isabella", 0.7], ["bf_lily", 0.3]])) fail(`model given ${JSON.stringify(given.parts)}`);
}

console.log("PASS: kokoro — loaded once when asked, one line at a time, refuses when not ready, retries a failed load, blends voices");
