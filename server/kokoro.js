// Alice's own voice: Kokoro, an open speech model, run here in the server.
//
// So she sounds the same on every computer, with nothing to download in
// system settings. The model (about 330 MB) is fetched from Hugging Face the
// first time it's wanted and kept in data/models; after that it loads in under
// a second and nothing leaves this machine. Only the model is fetched: what
// she says is never sent anywhere.
//
// Loaded only when a page with her voice turned on asks for it (prepare), not
// at startup: most of the time nobody wants her to speak, and the model holds
// a few hundred MB of memory. If anything goes wrong — kokoro-js not installed
// (it's an optional dependency), no network the first time, an odd platform —
// she says so in the log and the page goes on with the browser's voice.
//
//   WONDERLAND_VOICE=browser       don't use Kokoro at all
//   WONDERLAND_KOKORO_VOICE=bf_emma  which of its voices
//   WONDERLAND_KOKORO_VOICE=bf_isabella:0.7,af_heart:0.3   or a blend of them
//   WONDERLAND_KOKORO_LIFT=1.2       how much younger she sounds (default 1.12)
//
// A Kokoro voice is a table of numbers describing how it sounds, so a blend is
// just the weighted average of the tables. Alice's own is Isabella 70 / Lily
// 30. Pronunciation comes from the first voice named (bf_ is British, af_
// American); the others only change the sound.
//
// Kokoro's voices are all grown-ups, and Alice is seven. So each line is made
// a little slow, then marked to play that much faster: pitch and the size of
// the voice go up, the pace comes back to normal. It costs nothing — only the
// WAV's sample rate changes. Much past 1.25 she starts to sound sped up.

const MODEL = "onnx-community/Kokoro-82M-v1.0-ONNX";
// fp32, though it's the biggest download. fp16 is as quick at half the size,
// but for some voices and some lines it puts out nothing but NaN — silence —
// including bf_alice and bf_emma. q8 is smallest, but twice as slow. fp32 is
// about 4x faster than real time on an M-series Mac.
const DTYPE = "fp32";
/** A lift outside this is either no lift at all or a cartoon. */
const LIFT_RANGE = [1, 1.5];

/** Longer than any briefing; past this it's a mistake, or someone leaning on her. */
export const MAX_TEXT = 2000;

const DEFAULT_VOICE = "bf_isabella:0.7,bf_lily:0.3";
const DEFAULT_LIFT = 1.12;
/** Each voice's table: 510 rows (one per line length, in tokens) of 256. */
const STYLE_WIDTH = 256;
const STYLE_ROWS = 510;

/**
 * "bf_isabella" or "bf_isabella:0.7,af_heart:0.3" → [{ id, weight }], weights
 * adding up to 1. A voice without a weight counts as 1. Null if it can't be
 * read.
 */
export function parseVoice(spec) {
  const parts = String(spec ?? "").split(",").map((p) => p.trim()).filter(Boolean).map((p) => {
    const [id, w, extra] = p.split(":").map((s) => s.trim());
    const weight = w === undefined ? 1 : w === "" ? NaN : Number(w);
    return extra === undefined && /^[a-z]{2}_[a-z]+$/.test(id) && weight > 0 && Number.isFinite(weight) ? { id, weight } : null;
  });
  if (!parts.length || parts.includes(null) || new Set(parts.map((p) => p.id)).size !== parts.length) return null;
  const total = parts.reduce((s, p) => s + p.weight, 0);
  return parts.map((p) => ({ id: p.id, weight: p.weight / total }));
}

/** The weighted average of voice tables (weights already add up to 1). */
export function mixVoices(tables, weights) {
  const out = new Float32Array(tables[0].length);
  tables.forEach((t, k) => {
    if (t.length !== out.length) throw new Error("voice tables differ in size");
    for (let i = 0; i < out.length; i++) out[i] += t[i] * weights[k];
  });
  return out;
}

/**
 * The real thing. Tests pass their own. With a blend, the model is taught to
 * use the mixed table: kokoro-js only knows its own named voices, but every
 * line passes through generate_from_ids with the words already turned into
 * sounds, so that's where the mix goes in.
 */
async function loadKokoro({ cacheDir, parts }) {
  const [{ KokoroTTS }, { env, Tensor, RawAudio }] = await Promise.all([
    import("kokoro-js"),
    // The same copy kokoro-js uses (package.json pins it to the same range),
    // so this is where its downloads go.
    import("@huggingface/transformers"),
  ]);
  env.cacheDir = cacheDir;
  const tts = await KokoroTTS.from_pretrained(MODEL, { dtype: DTYPE, device: "cpu" });
  if (parts.length === 1) return tts;

  for (const { id } of parts) {
    if (!(id in tts.voices)) throw new Error(`Kokoro has no voice called ${id} (try bf_alice, bf_emma, bf_lily or bf_isabella)`);
  }
  // kokoro-js keeps its voice tables in its package, beside its code.
  const { createRequire } = await import("node:module");
  const { readFile } = await import("node:fs/promises");
  const { dirname, join } = await import("node:path");
  const dir = join(dirname(createRequire(import.meta.url).resolve("kokoro-js")), "..", "voices");
  const tables = await Promise.all(parts.map(async ({ id }) => {
    const b = await readFile(join(dir, `${id}.bin`));
    const t = new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length));
    if (t.length !== STYLE_ROWS * STYLE_WIDTH) throw new Error(`Kokoro's ${id} isn't the size expected`);
    return t;
  }));
  const style = mixVoices(tables, parts.map((p) => p.weight));
  // Just as kokoro-js does it, but from the mix: the row is picked by how
  // long the line is.
  tts.generate_from_ids = async function (ids, { speed = 1 } = {}) {
    const row = STYLE_WIDTH * Math.min(Math.max(ids.dims.at(-1) - 2, 0), STYLE_ROWS - 1);
    const { waveform } = await this.model({
      input_ids: ids,
      style: new Tensor("float32", style.slice(row, row + STYLE_WIDTH), [1, STYLE_WIDTH]),
      speed: new Tensor("float32", [speed], [1]),
    });
    return new RawAudio(waveform.data, 24000);
  };
  return tts;
}

/**
 * @param {object} o
 * @param {(ev: object) => void} o.broadcast   tells the pages when her voice is ready
 * @param {string} o.cacheDir                   where the model is kept
 */
export function createKokoro({
  broadcast,
  cacheDir,
  voice = process.env.WONDERLAND_KOKORO_VOICE || DEFAULT_VOICE,
  lift = Number(process.env.WONDERLAND_KOKORO_LIFT || DEFAULT_LIFT),
  enabled = process.env.WONDERLAND_VOICE !== "browser",
  load = loadKokoro,
  log = console,
}) {
  /** off | idle | loading | ready | failed */
  let state = enabled ? "idle" : "off";
  let error = null;
  let tts = null;
  let loading = null;
  // One at a time: two at once only makes both slow, and the page asks for a
  // line's sentences in order, so this keeps them in order too.
  let chain = Promise.resolve();

  if (!(lift >= LIFT_RANGE[0] && lift <= LIFT_RANGE[1])) {
    log.warn(`WONDERLAND_KOKORO_LIFT should be between ${LIFT_RANGE[0]} and ${LIFT_RANGE[1]}; using ${DEFAULT_LIFT}`);
    lift = DEFAULT_LIFT;
  }
  let parts = parseVoice(voice);
  if (!parts) {
    log.warn(`WONDERLAND_KOKORO_VOICE should be a voice like bf_isabella, or a blend like bf_isabella:0.7,af_heart:0.3; using ${DEFAULT_VOICE}`);
    voice = DEFAULT_VOICE;
    parts = parseVoice(voice);
  }
  // Pronunciation, and kokoro-js's own check, go by the first voice named.
  const speaker = parts[0].id;
  const snapshot = () => ({ engine: "kokoro", state, voice, lift, error });
  const set = (s, err = null) => {
    state = s;
    error = err;
    broadcast({ type: "voice", voice: snapshot() });
  };

  return {
    snapshot,

    /** Load the model if it isn't already. Safe to call as often as you like. */
    prepare() {
      if (state === "off" || state === "ready") return Promise.resolve(state === "ready");
      if (loading) return loading;
      set("loading");
      loading = (async () => {
        try {
          const t = await load({ cacheDir, parts });
          const unknown = t.voices && parts.find((p) => !(p.id in t.voices));
          if (unknown) {
            throw new Error(`Kokoro has no voice called ${unknown.id} (try bf_alice, bf_emma, bf_lily or bf_isabella)`);
          }
          tts = t;
          set("ready");
          return true;
        } catch (err) {
          const missing = err?.code === "ERR_MODULE_NOT_FOUND";
          const why = missing ? "kokoro-js isn't installed (it's optional; npm install brings it)" : String(err?.message ?? err);
          log.warn(`Alice's own voice couldn't be loaded, so the page will use the browser's: ${why}`);
          set("failed", why);
          // A page that asks again (a reload, say) gets another try: the network
          // may be back.
          loading = null;
          return false;
        }
      })();
      return loading;
    },

    /**
     * A WAV of `text`, in her voice. `gone()` is asked just before the work
     * starts, so a line nobody's waiting for any more isn't made.
     */
    async speak(text, gone = () => false) {
      if (state !== "ready") throw Object.assign(new Error(`not ready (${state})`), { status: 409 });
      const words = String(text ?? "").trim().slice(0, MAX_TEXT);
      if (!words) throw Object.assign(new Error("nothing to say"), { status: 400 });
      const run = chain.then(async () => {
        if (gone()) return null;
        // Slower by `lift` here, faster by `lift` when played: see the top.
        const audio = await tts.generate(words, { voice: speaker, speed: 1 / lift });
        // Silence dressed up as a WAV is worse than an error: an error lets the
        // page say the line in the browser's voice instead.
        if (audio.audio.some(Number.isNaN)) throw new Error("her voice came out as silence (NaN)");
        audio.sampling_rate = Math.round(audio.sampling_rate * lift);
        return Buffer.from(audio.toWav());
      });
      chain = run.catch(() => {});
      return run;
    },
  };
}
