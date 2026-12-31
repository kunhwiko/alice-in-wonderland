// Alice, aloud. Off until you turn her on: she'd be heard by everyone nearby.
//
// She speaks only about sessions stopped on you — a permission, a question,
// or one asking in its terminal — and only when it's news, never the backlog
// already there when the page opens. First the line her speech bubble shows,
// then, once she's read the session, her briefing. Never the command itself:
// that's for reading on screen, where you decide.
//
// Two voices, tried in order:
//
//   kokoro   her own, made by the server (server/kokoro.js). Sounds the same on
//            every computer. Needs a moment to load, and a download the first
//            time ever.
//   browser  the browser's speechSynthesis, if hers can't, or is slow to load.
//            Only voices that run on this computer: some browsers offer online
//            ones (Chrome's "Google UK English Female"), which would send what
//            she reads elsewhere.
//
// Either way nothing she says leaves the machine. No DOM here beyond what's
// passed in, so the tests can drive it with fakes.

/** The kinds of Court news worth saying out loud. */
const SPOKEN = new Set(["permission", "question", "terminal"]);

/** How long to wait for a browser to list its voices before deciding it has none. */
const VOICES_WAIT = 3000;
/**
 * How long a line waits for her own voice while it loads (about a second, once
 * downloaded) before the browser's says it instead: a different voice is more
 * jarring than a moment's pause.
 */
const HOLD = 5000;
/**
 * The longest piece of a line asked for at once. Kokoro says a line best in one
 * go (a sentence on its own comes out pitched and paced as if it were all
 * there was), but it can only take so much at a time: past about 500 sounds it
 * cuts the rest off.
 */
const CHUNK = 300;

/** setTimeout, but one that doesn't keep Node alive for the tests (unref is Node's). */
const later = (f, ms) => {
  const t = setTimeout(f, ms);
  t?.unref?.();
  return t;
};

/**
 * An English voice that runs on this computer, British if there is one (she
 * is a Victorian English girl). Never a network voice — Chrome's "Google UK
 * English Female", Edge's "Online (Natural)" ones — since those send what she
 * reads, briefings included, to someone else's servers. Null if there's none.
 */
export function pickVoice(voices) {
  const lang = (v) => (/^en[-_]GB/i.test(v.lang) ? 0 : /^en\b/i.test(v.lang) ? 1 : 2);
  const liked = /\b(Kate|Serena|Stephanie|Martha|Flo|Sandy|Shelley|Hazel|Susan)\b/;
  const name = (v) => (liked.test(v.name) ? 0 : 1);
  return [...voices].filter((v) => v.localService && lang(v) < 2)
    .sort((a, b) => lang(a) - lang(b) || name(a) - name(b))[0] ?? null;
}

/**
 * A line in sentences. Split only where a stop is followed by a space, so
 * "v1.2" and "./cache" stay whole.
 */
export function sentences(text) {
  return String(text).split(/(?<=[.!?…]["'”’)\]]?)\s+/).map((s) => s.trim()).filter(Boolean);
}

/**
 * A line in as few pieces as Kokoro can take, each up to `max` characters and
 * broken only between sentences. Most lines are one piece. A single sentence
 * longer than `max` stays whole: the server caps it.
 */
export function chunks(text, max = CHUNK) {
  const out = [];
  for (const s of sentences(text)) {
    const last = out.length - 1;
    if (last >= 0 && out[last].length + 1 + s.length <= max) out[last] += ` ${s}`;
    else out.push(s);
  }
  return out;
}

/*
 * A voice is { name, state, lacking, speak(text, done) }:
 *   state    "ready", "waiting" (may be ready soon) or "none"
 *   speak    starts saying `text`, calls done(err, started) once when it's over,
 *            and returns { cancel() } — after which done is never called
 */

/** The browser's own speech. */
export function browserVoice({ synth, Utterance, onChange = () => {} }) {
  const present = Boolean(synth && Utterance);
  /**
   * The voice to use; undefined until the browser has listed its voices
   * (Chrome does that a moment after the page loads), null if none will do.
   */
  let chosen;

  /** Look again at what the browser has: on load, and whenever it changes. */
  function listVoices({ final = false, tell = true } = {}) {
    const voices = synth.getVoices?.() ?? [];
    // An empty list may only mean "not yet" — unless we've waited long enough.
    if (!voices.length && !final) return;
    const was = chosen;
    chosen = pickVoice(voices);
    if (chosen !== was && tell) onChange();
  }
  if (present) {
    synth.addEventListener?.("voiceschanged", () => listVoices());
    // Not told: whoever is creating it can't be listening yet.
    listVoices({ tell: false });
    if (chosen === undefined) later(() => chosen === undefined && listVoices({ final: true }), VOICES_WAIT);
  }

  return {
    name: "browser",
    get state() { return !present || chosen === null ? "none" : chosen ? "ready" : "waiting"; },
    get lacking() { return !present ? "speech" : chosen === null ? "voice" : null; },

    speak(text, done) {
      const u = new Utterance(text);
      // Always set: left unset, the browser picks its default, which on Linux
      // Chrome is a Google network voice.
      u.voice = chosen;
      u.lang = chosen.lang;
      u.rate = 1.02;
      u.pitch = 1.15;
      let over = false;
      const finish = () => {
        if (over) return;
        over = true;
        clearTimeout(guard);
        done(null, true);
      };
      u.onend = u.onerror = finish;
      // Chrome has been known to drop onend; don't let one lost line mute her.
      const guard = later(finish, 4000 + text.length * 90);
      synth.speak(u);
      return {
        cancel() {
          if (over) return;
          over = true;
          clearTimeout(guard);
          synth.cancel();
        },
      };
    },
  };
}

/** Her own voice, made by the server. */
export function kokoroVoice({ fetch, Audio, toUrl, revoke, onChange = () => {} }) {
  const present = Boolean(fetch && Audio && toUrl);
  /** what the server last said about it: { state: off|idle|loading|ready|failed } */
  let server = null;
  const STATES = { ready: "ready", idle: "waiting", loading: "waiting" };

  return {
    name: "kokoro",
    get state() { return present ? STATES[server?.state] ?? "none" : "none"; },
    get lacking() { return this.state === "none" ? "kokoro" : null; },
    /** Whether asking the server to load it would do any good. */
    get preparable() { return present && server?.state === "idle"; },

    /** The server's word on it, from the hello or a "voice" event. */
    hear(s) {
      const was = this.state;
      server = s ?? null;
      if (this.state !== was) onChange();
    },

    speak(text, done) {
      const stop = new AbortController();
      let over = false;
      let started = false;
      let audio = null;
      const finish = (err = null) => {
        if (over) return;
        over = true;
        audio?.pause();
        stop.abort();
        done(err, started);
      };
      // Usually one piece. A long line's pieces are all asked for at once: the
      // server makes them one at a time, in order, so the first is back
      // soonest and the rest arrive while it plays.
      const clips = chunks(text).map((part) =>
        fetch("/api/speak", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ text: part }),
          signal: stop.signal,
        }).then((r) => {
          if (!r.ok) throw new Error(`her voice failed (${r.status})`);
          return r.blob();
        })
      );
      for (const c of clips) c.catch(() => {}); // the loop below reports the first
      (async () => {
        for (const clip of clips) {
          const blob = await clip;
          if (over) return;
          const url = toUrl(blob);
          try {
            audio = new Audio(url);
            await new Promise((resolve, reject) => {
              audio.onended = resolve;
              audio.onerror = () => reject(new Error("her voice couldn't be played"));
              audio.play().then(() => { started = true; }, reject);
            });
          } finally {
            revoke?.(url);
          }
          if (over) return;
        }
        finish();
      })().catch((err) => finish(err));
      return {
        cancel() {
          if (over) return;
          over = true;
          audio?.pause();
          stop.abort();
        },
      };
    },
  };
}

/**
 * @param {object} o
 * @param {object[]} o.voices                    in order of preference (kokoroVoice, browserVoice)
 * @param {object} o.lines                       Alice's words (alice.js)
 * @param {() => boolean} o.mayStart             whether the page has been clicked yet
 * @param {(on: boolean) => void} [o.remember]   keep the choice for next time
 * @param {boolean} [o.on]                       the choice kept last time
 * @param {number} [o.hold]                      how long a line waits for a better voice that's loading
 * @param {(item: object) => void} [o.onSaid]    a line was said to the end: { text, key, todoId }
 */
export function createVoice({ voices, lines, mayStart, remember = () => {}, on = false, hold = HOLD, onSaid = () => {} }) {
  /**
   * what's still to be said: { text, key, todoId, heldAt } — the request it's
   * about, whose, and since when it's been waiting for a voice
   */
  const queue = [];
  /** to try again once a line has waited long enough for a voice still loading */
  let reminder = null;
  /** the line being said: { item, voice, handle } */
  let current = null;
  /** requests she's announced and not yet briefed: key -> { todoId, alone } */
  const announced = new Map();

  const ready = () => voices.find((v) => v.state === "ready") ?? null;
  const able = () => voices.some((v) => v.state !== "none");

  function next() {
    current = null;
    if (!able()) {
      queue.length = 0;
      announced.clear();
      return;
    }
    // Held, not dropped, while a voice is still on its way.
    if (!on || !queue.length || !mayStart()) return;
    const voice = choose(queue[0]);
    if (voice) play(queue.shift(), voice);
  }

  /**
   * The first voice that's ready, unless one before it is still loading and
   * the line hasn't waited `hold` for it yet. Null to keep waiting.
   */
  function choose(item) {
    item.heldAt ??= Date.now();
    for (const v of voices) {
      if (v.state === "ready") return v;
      if (v.state !== "waiting") continue;
      const left = item.heldAt + hold - Date.now();
      if (left > 0) {
        remind(left);
        return null;
      }
    }
    return null;
  }

  function remind(ms) {
    clearTimeout(reminder);
    reminder = later(() => {
      reminder = null;
      if (!current) next();
    }, ms + 1);
  }

  function play(item, voice) {
    const c = { item, voice };
    current = c;
    const done = (err, started) => {
      if (current !== c) return;
      // Her own voice failed before a word was heard: say it the other way.
      const other = err && !started && voices.find((v) => v !== voice && v.state === "ready");
      if (other) play(item, other);
      else {
        // Told before the next line starts, so a listener can hold it back.
        if (!err) onSaid(item);
        next();
      }
    };
    try {
      c.handle = voice.speak(item.text, done);
    } catch (err) {
      done(err, false);
    }
  }

  function say(text, key = null, todoId = null) {
    if (!on || !able() || !text) return;
    queue.push({ text, key, todoId });
    if (!current) next();
  }

  function hush() {
    const c = current;
    current = null;
    c?.handle?.cancel();
  }

  /** Forget what's no longer true: a request answered mustn't be read out. */
  function drop(key) {
    for (let i = queue.length - 1; i >= 0; i--) if (queue[i].key === key) queue.splice(i, 1);
    announced.delete(key);
    if (key && current?.item.key === key) {
      hush();
      next();
    }
  }

  return {
    /** Whether she can speak here at all, now or soon. */
    get able() { return able(); },
    /** Why not, for the button: "speech" (no speech at all) or "voice" (none of this computer's own). */
    get lacking() { return able() ? null : voices.find((v) => v.name === "browser")?.lacking ?? "speech"; },
    /** Which voice she'd use right now, if any. */
    get using() { return ready()?.name ?? null; },
    get on() { return able() && on; },

    set(want) {
      on = Boolean(want);
      remember(on);
      if (!able()) return;
      if (on) say(lines.voiceHello);
      else {
        queue.length = 0;
        announced.clear();
        hush();
      }
    },

    /** Say something of her own: a reply, say. Only if she's on. */
    tell(text) {
      say(text);
    },

    /** Something changed — the page was clicked, a voice became ready: carry on. */
    wake() {
      if (!current) next();
    },

    /** Fresh news, as app.js hands it to her errands. */
    news(fresh) {
      const court = fresh.filter((n) => n.district === "court" && SPOKEN.has(n.kind));
      if (!court.length) return;
      // One request, one line — keyed to it, so answering it hushes her.
      if (court.length === 1) say(lines.errandCourt(court), court[0].key, court[0].todo.id);
      else say(lines.errandCourt(court));
      for (const n of court) {
        if (n.kind !== "terminal") announced.set(n.key, { todoId: n.todo.id, alone: court.length === 1 });
      }
    },

    /**
     * After each redraw: brief what she's announced, once she's read it, and
     * drop anything that's been answered in the meantime.
     */
    follow(todos) {
      const stillAsking = (todoId, key) => {
        const t = todos.get(todoId);
        return Boolean(t?.pending && `req:${t.pending.id}` === key && !t.closedAt);
      };
      // Lines already queued, or being said, about a request since answered.
      const said = [current?.item, ...queue].filter((i) => i?.key && i.todoId);
      for (const i of said) if (!stillAsking(i.todoId, i.key)) drop(i.key);

      for (const [key, { todoId, alone }] of [...announced]) {
        if (!stillAsking(todoId, key)) {
          drop(key);
          continue;
        }
        const t = todos.get(todoId);
        const b = t.briefing;
        if (b?.key !== t.pending.id || b.status === "reading") continue;
        announced.delete(key);
        if (b.status !== "ready" || !b.text) continue;
        say(alone ? b.text : lines.voiceAbout(t.name ?? "A session", b.text), key, todoId);
      }
    },
  };
}
