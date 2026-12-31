// server/ears.js: loaded only when asked, once; one clip at a time; refuses
// what isn't a short clip of audio. A fake model stands in for Moonshine.
import { createEars, RATE, MAX_SECONDS } from "../server/ears.js";

const fail = (msg) => { console.error(`FAIL: ears — ${msg}`); process.exit(1); };
const quiet = { warn() {} };

function fakeModel() {
  const m = { heard: [], running: 0, most: 0 };
  m.transcribe = async (audio) => {
    m.running++;
    m.most = Math.max(m.most, m.running);
    await new Promise((r) => setTimeout(r, 5));
    m.running--;
    m.heard.push(audio.length);
    return `  heard ${audio.length}  `;
  };
  return m;
}

// --- off: never loads -----------------------------------------------------
{
  let loads = 0;
  const e = createEars({ broadcast() {}, cacheDir: "/x", enabled: false, load: async () => { loads++; } });
  if (e.snapshot().state !== "off" || (await e.prepare()) !== false || loads) fail("WONDERLAND_EARS=off still loaded");
}

// --- loaded once, when asked; then hears, one clip at a time ---------------
{
  let loads = 0;
  const events = [];
  const model = fakeModel();
  const e = createEars({
    broadcast: (ev) => events.push(ev.ears.state), cacheDir: "/models",
    load: async ({ cacheDir }) => { loads++; if (cacheDir !== "/models") fail("model not kept in cacheDir"); return model.transcribe; },
  });
  if (e.snapshot().state !== "idle" || loads) fail("loaded before anyone asked");
  await e.hear(new Float32Array(10)).then(() => fail("heard before it was ready"), (err) => {
    if (err.status !== 409) fail(`not-ready should be a 409, was ${err.status}`);
  });
  await Promise.all([e.prepare(), e.prepare()]);
  if (loads !== 1 || JSON.stringify(events) !== JSON.stringify(["loading", "ready"])) fail(`loaded ${loads} times, told ${JSON.stringify(events)}`);

  const texts = await Promise.all([e.hear(new Float32Array(100)), e.hear(new Float32Array(200))]);
  if (model.most !== 1) fail("two clips were heard at once");
  if (texts.join("|") !== "heard 100|heard 200") fail(`heard ${JSON.stringify(texts)}`);
  if ((await e.hear(new Float32Array(5), () => true)) !== null || model.heard.length !== 2) fail("heard a clip nobody was waiting for");

  // Not a short clip of audio: refused, and the model never sees it.
  for (const [what, audio, status] of [
    ["nothing", new Float32Array(0), 400],
    ["not samples", [0.1, 0.2], 400],
    ["NaN", Float32Array.of(0, NaN), 400],
    ["too long", new Float32Array(MAX_SECONDS * RATE + 1), 413],
  ]) {
    await e.hear(audio).then(() => fail(`${what} was heard`), (err) => {
      if (err.status !== status) fail(`${what}: ${err.status}, not ${status}`);
    });
  }
  if (model.heard.length !== 2) fail("the model was given something refused");

  // One failure doesn't jam the rest.
  const real = model.transcribe;
  const broken = createEars({ broadcast() {}, cacheDir: "/x", load: async () => async (a) => { if (a.length === 1) throw new Error("boom"); return real(a); } });
  await broken.prepare();
  await broken.hear(new Float32Array(1)).then(() => fail("a failing clip reported words"), () => {});
  if ((await broken.hear(new Float32Array(3))) !== "heard 3") fail("a failure jammed the queue");
}

// --- can't load: failed, says why, and the next ask tries again ------------
{
  let loads = 0;
  const events = [];
  const e = createEars({
    broadcast: (ev) => events.push(ev.ears), cacheDir: "/x", log: quiet,
    load: async () => {
      loads++;
      if (loads === 1) throw Object.assign(new Error("Cannot find package"), { code: "ERR_MODULE_NOT_FOUND" });
      return async () => "";
    },
  });
  if ((await e.prepare()) !== false) fail("a failed load reported success");
  if (events.at(-1).state !== "failed" || !/isn't installed/.test(events.at(-1).error)) fail(`failure not explained: ${JSON.stringify(events.at(-1))}`);
  if ((await e.prepare()) !== true || loads !== 2) fail("a second ask didn't try again");
}

console.log("PASS: ears — loaded once when asked, one clip at a time, refuses what isn't a short clip");
