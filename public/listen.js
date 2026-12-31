// Alice listens for your answer. Off until you turn her on, and only with her
// voice on: she listens just after she's asked about a request, never
// otherwise.
//
// When she's finished a line about one permission request ("deploy wishes to
// do something. May it?", or her briefing on it), the microphone opens for a
// few seconds. If you speak, what you say — just that, cut at the first
// pause — goes to the server, which turns it into words on this machine
// (server/ears.js). A short yes or no is then answered for you, through the
// same route as the Allow and Deny buttons; anything else is left alone.
//
// Guards, since a microphone that opens on its own could hear the room:
//   - only short answers count (five words at most), so a sentence that
//     happens to say "do it" in the middle of a meeting doesn't;
//   - any "no" in it wins, so "no, don't do it" and "yes — no, wait" deny;
//   - a yes has to be the whole of the answer: "not allowed" and "approve
//     what?" have the word in them, and neither is one;
//   - it answers only the request she just asked about, and only if that
//     request is still waiting when the words come back;
//   - she doesn't speak while the microphone is open, so she can't answer
//     herself;
//   - what she heard, and what she did with it, is shown every time.
//
// No DOM here beyond what's passed in, so the tests can drive it with fakes.

/** The rate the server's model wants. */
export const RATE = 16000;
/** Longest answer worth reading: past this it's conversation, not an answer. */
const MAX_WORDS = 5;

const DENY = /\b(no|nope|nah|deny|denied|don'?t|do not|stop|refuse|reject|cancel|never|disallow\w*|disapprov\w*|(?:certainly|absolutely|definitely) not)\b/;
// "not allowed", "can't approve that". A "not" on its own may be no answer at
// all ("not sure", "can't hear you"), so it has to be about allowing it.
const REFUSE = /\b(?:not|cannot|cant|wont|\w+n't)\b.*\b(?:allow\w*|approv\w*|go ahead|do (?:it|that))\b/;
// The whole answer, start to end, and nothing in it but yes. ("approver" is
// how "approve" is sometimes heard.)
const YES = "(?:yes|yeah|yep|allow(?:ed)?(?: it| that)?|approve[dr]?(?: it| that)?|go ahead|do it)";
const ALLOW = new RegExp(`^(?:please )?${YES}(?: (?:and )?${YES})*(?: please| thanks| thank you| alice)*$`);

/** "allow", "deny" or null (not an answer), from what was heard. */
export function intent(text) {
  const words = String(text ?? "").toLowerCase().replace(/[’`]/g, "'").replace(/[^a-z' ]+/g, " ").trim().split(/\s+/).filter(Boolean);
  if (!words.length || words.length > MAX_WORDS) return null;
  const said = words.join(" ");
  if (DENY.test(said) || REFUSE.test(said)) return "deny";
  if (ALLOW.test(said)) return "allow";
  return null;
}

/** Samples at `from` Hz, averaged down to `to` Hz. */
export function downsample(samples, from, to = RATE) {
  if (from === to) return Float32Array.from(samples);
  const ratio = from / to;
  const out = new Float32Array(Math.floor(samples.length / ratio));
  for (let i = 0; i < out.length; i++) {
    const a = Math.floor(i * ratio);
    const b = Math.min(samples.length, Math.max(a + 1, Math.floor((i + 1) * ratio)));
    let sum = 0;
    for (let j = a; j < b; j++) sum += samples[j];
    out[i] = sum / (b - a);
  }
  return out;
}

/**
 * Finds the answer in what the microphone hears: waits for speech to start,
 * then keeps it (with a moment before, so the first sound isn't clipped)
 * until a pause. Fed the microphone a frame at a time.
 *
 * push() says where it's got to: "waiting", "speaking", "done" (audio() has
 * it) or "nothing" (nobody spoke in time).
 */
export function createUtterance({
  rate,
  wait = 6, // seconds to start speaking
  longest = 5, // seconds of speech at most
  quietAfter = 0.7, // seconds of quiet that end it
  before = 0.3, // seconds kept from before it started
  floor = 0.01, // the quietest a voice can be (RMS), whatever the room
}) {
  let state = "waiting";
  let heard = 0; // samples since the microphone opened
  let spoken = 0; // samples since speech began
  let quiet = 0; // samples of quiet since the last speech
  let room = null; // how loud the room is, from the first frames
  const roomFrames = [];
  let kept = []; // frames
  let keptSamples = 0;

  const level = (f) => {
    let s = 0;
    for (const x of f) s += x * x;
    return Math.sqrt(s / (f.length || 1));
  };

  return {
    push(frame) {
      if (state === "done" || state === "nothing") return state;
      heard += frame.length;
      const l = level(frame);
      // The first few frames are the room as it is, with nobody talking (she
      // has just stopped). Speech is anything well above that.
      if (room === null) {
        roomFrames.push(l);
        if (roomFrames.length >= 4) room = roomFrames.reduce((a, b) => a + b, 0) / roomFrames.length;
      }
      const loud = l > Math.max(floor, (room ?? floor) * 3);
      kept.push(frame);
      keptSamples += frame.length;

      if (state === "waiting") {
        if (loud && room !== null) {
          state = "speaking";
          spoken = 0;
          quiet = 0;
        } else {
          // Keep only the moment before.
          while (kept.length > 1 && keptSamples - kept[0].length >= before * rate) keptSamples -= kept.shift().length;
          if (heard >= wait * rate) state = "nothing";
          return state;
        }
      }
      spoken += frame.length;
      quiet = loud ? 0 : quiet + frame.length;
      if (quiet >= quietAfter * rate || spoken >= longest * rate) state = "done";
      return state;
    },
    audio() {
      const out = new Float32Array(keptSamples);
      let at = 0;
      for (const f of kept) {
        out.set(f, at);
        at += f.length;
      }
      return out;
    },
  };
}

/**
 * The microphone and the server's model. listen(done) opens the microphone,
 * catches one answer, and calls done(text) — "" or null for nothing heard —
 * closing the microphone again either way.
 */
export function createEars({ getUserMedia, AudioContext: Ctx, fetch, onChange = () => {} }) {
  const present = Boolean(getUserMedia && Ctx && fetch);
  /** what the server last said: { state: off|idle|loading|ready|failed } */
  let server = null;
  /** whether the browser has let us have the microphone: null (not asked), true or false */
  let allowed = null;

  const constraints = { audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } };

  return {
    get present() { return present; },
    get ready() { return present && server?.state === "ready" && allowed !== false; },
    get preparable() { return present && server?.state === "idle"; },
    /** "server" (no model here), "microphone" (the browser said no) or null */
    get lacking() {
      if (!present || server?.state === "off" || server?.state === "failed") return "server";
      return allowed === false ? "microphone" : null;
    },
    hear(s) {
      server = s ?? null;
      onChange();
    },

    /** Ask for the microphone now, while you're clicking, not later out of the blue. */
    async ask() {
      if (!present) return false;
      try {
        const stream = await getUserMedia(constraints);
        for (const t of stream.getTracks()) t.stop();
        allowed = true;
      } catch {
        allowed = false;
      }
      onChange();
      return allowed;
    },

    listen(done) {
      let over = false;
      let stream = null;
      let ctx = null;
      const stop = new AbortController();
      const close = () => {
        for (const t of stream?.getTracks() ?? []) t.stop();
        stream = null;
        ctx?.close?.().catch?.(() => {});
        ctx = null;
      };
      const finish = (text) => {
        if (over) return;
        over = true;
        close();
        done(text ?? null);
      };
      (async () => {
        stream = await getUserMedia(constraints);
        if (over) return close();
        ctx = new Ctx();
        const source = ctx.createMediaStreamSource(stream);
        // ScriptProcessor, though old: it needs no separate worklet file, and
        // a few seconds of one channel is nothing to it.
        const node = ctx.createScriptProcessor(2048, 1, 1);
        const rate = ctx.sampleRate;
        const u = createUtterance({ rate });
        node.onaudioprocess = (e) => {
          if (over || !ctx) return;
          const state = u.push(Float32Array.from(e.inputBuffer.getChannelData(0)));
          if (state === "nothing") finish(null);
          if (state !== "done") return;
          const audio = downsample(u.audio(), rate);
          close(); // the microphone is closed before anything is sent
          fetch("/api/hear", {
            method: "POST",
            headers: { "content-type": "application/octet-stream" },
            body: audio.buffer,
            signal: stop.signal,
          })
            .then((r) => (r.ok ? r.json() : { text: null }))
            .then((r) => finish(r.text), () => finish(null));
        };
        source.connect(node);
        node.connect(ctx.destination); // silent, but Chrome only runs it when connected
      })().catch(() => {
        allowed = false;
        onChange();
        finish(null);
      });
      return {
        cancel() {
          if (over) return;
          over = true;
          stop.abort();
          close();
        },
      };
    },
  };
}

/**
 * Listening, as the page uses it: after(item) when she's finished a line,
 * follow(todos) after each redraw, set(on) for the button.
 *
 * @param {object} o
 * @param {object} o.ears                        createEars(), or a fake
 * @param {(answer: object) => void} o.decide    { todoId, key, what: "allow"|"deny"|null, text }
 * @param {() => void} [o.onChange]              listening started or stopped, or turned on or off
 * @param {(on: boolean) => void} [o.remember]   keep the choice for next time
 * @param {boolean} [o.on]                       the choice kept last time
 */
export function createHearing({ ears, decide, onChange = () => {}, remember = () => {}, on = false }) {
  /** the request she's listening about: { todoId, key, handle } */
  let current = null;

  const asking = (t, key) => Boolean(t?.pending && `req:${t.pending.id}` === key && !t.closedAt);

  function stop() {
    const c = current;
    current = null;
    c?.handle?.cancel();
    if (c) onChange();
  }

  return {
    get on() { return on; },
    /** Whether the microphone is open (or what it caught is being read): she keeps quiet meanwhile. */
    get busy() { return Boolean(current); },

    set(want) {
      on = Boolean(want);
      remember(on);
      if (!on) stop();
      onChange();
    },

    /** She's finished saying `item`: if it was about one permission request, listen. */
    after(item, todos) {
      if (!on || current || !ears.ready || !item?.key || !item.todoId) return;
      const t = todos.get(item.todoId);
      if (!asking(t, item.key) || t.pending.kind !== "permission") return;
      const c = { todoId: item.todoId, key: item.key };
      current = c;
      onChange();
      c.handle = ears.listen((text) => {
        if (current !== c) return;
        current = null;
        onChange();
        if (!text) return;
        // Answered meanwhile, or a different request now: the words were for that one.
        const what = asking(todos.get(c.todoId), c.key) ? intent(text) : null;
        decide({ todoId: c.todoId, key: c.key, what, text });
      });
    },

    /** Answered some other way while she was listening: stop. */
    follow(todos) {
      if (current && !asking(todos.get(current.todoId), current.key)) stop();
    },

    stop,
  };
}
