// Alice's ears: Moonshine, an open speech-recognition model, run here in the
// server, so what you say to her is never sent anywhere.
//
// The page opens the microphone for a few seconds after she announces a
// request, catches what you say, and sends just that here as 16 kHz audio;
// this turns it into words, and the page decides what the words mean
// (public/listen.js). Like her voice, the model (about 60 MB) is fetched
// from Hugging Face the first time it's wanted, kept in data/models, and
// loaded only when a page with listening turned on asks for it.
//
//   WONDERLAND_EARS=off     never load it; the microphone button stays greyed out
//
// Moonshine rather than Whisper: on a quiet room Whisper makes words up
// ("you", "(water running)"), and with a microphone that opens on its own,
// words nobody said are the one thing that mustn't happen. Moonshine hears
// silence as silence, and is ten times quicker: about 30 ms a phrase.

const MODEL = "onnx-community/moonshine-base-ONNX";
// q8: a quarter of the size of fp32 and, on spoken commands, just as right.
// (fp16 doesn't load at all.)
const DTYPE = "q8";
export const RATE = 16000;
/** Longer than any answer to "May it?"; past this it's a mistake, or a speech. */
export const MAX_SECONDS = 15;

/** The real thing. Tests pass their own. */
async function loadMoonshine({ cacheDir }) {
  const { pipeline, env } = await import("@huggingface/transformers");
  env.cacheDir = cacheDir;
  const asr = await pipeline("automatic-speech-recognition", MODEL, { dtype: DTYPE, device: "cpu" });
  return async (audio) => String((await asr(audio))?.text ?? "");
}

/**
 * @param {object} o
 * @param {(ev: object) => void} o.broadcast   tells the pages when her ears are ready
 * @param {string} o.cacheDir                   where the model is kept
 */
export function createEars({
  broadcast,
  cacheDir,
  enabled = process.env.WONDERLAND_EARS !== "off",
  load = loadMoonshine,
  log = console,
}) {
  /** off | idle | loading | ready | failed */
  let state = enabled ? "idle" : "off";
  let error = null;
  let transcribe = null;
  let loading = null;
  // One at a time: they're short, and two at once only makes both slow.
  let chain = Promise.resolve();

  const snapshot = () => ({ state, error });
  const set = (s, err = null) => {
    state = s;
    error = err;
    broadcast({ type: "ears", ears: snapshot() });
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
          transcribe = await load({ cacheDir });
          set("ready");
          return true;
        } catch (err) {
          const missing = err?.code === "ERR_MODULE_NOT_FOUND";
          const why = missing ? "@huggingface/transformers isn't installed (it's optional; npm install brings it)" : String(err?.message ?? err);
          log.warn(`Alice's ears couldn't be loaded, so she can't hear answers: ${why}`);
          set("failed", why);
          loading = null; // the next ask tries again
          return false;
        }
      })();
      return loading;
    },

    /**
     * What was said in `audio` — 16 kHz mono samples — as text; "" for
     * nothing. `gone()` is asked just before the work starts.
     */
    async hear(audio, gone = () => false) {
      if (state !== "ready") throw Object.assign(new Error(`not ready (${state})`), { status: 409 });
      if (!(audio instanceof Float32Array) || !audio.length) throw Object.assign(new Error("no audio"), { status: 400 });
      if (audio.length > MAX_SECONDS * RATE) throw Object.assign(new Error("too long"), { status: 413 });
      if (audio.some((x) => !Number.isFinite(x))) throw Object.assign(new Error("not audio"), { status: 400 });
      const run = chain.then(async () => (gone() ? null : (await transcribe(audio)).trim()));
      chain = run.catch(() => {});
      return run;
    },
  };
}
