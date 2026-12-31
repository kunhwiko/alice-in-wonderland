// Wonderland — a localhost queue for your Claude sessions.
//
// Binds to 127.0.0.1 only, and deliberately so: this process can approve
// arbitrary tool calls, so it must never be reachable off this machine.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, dirname, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";
import { store } from "./store.js";
import { createSessionManager, uniqueName } from "./sessions.js";
import { createBriefer } from "./briefing.js";
import {
  ingestHook, pollAgents, listAgents, stopExternal, adoptionRefusal,
  startWatching, stopWatching, stopAllWatching, resumeWatching,
} from "./external.js";
import { openInTerminal, resumeCommandFor, isSessionLive, DEAD_STATUSES } from "./terminal.js";
import { findTranscript, readEvents } from "./transcript.js";
import { createTales } from "./tales.js";
import { createNarrator } from "./narrator.js";
import { createSlackWatcher } from "./slack.js";
import { createHall } from "./hall.js";
import { createKokoro } from "./kokoro.js";
import { createEars, RATE as EARS_RATE, MAX_SECONDS as EARS_MAX } from "./ears.js";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const PUBLIC = join(ROOT, "public");
// three.js, served straight from node_modules: still no build step, and no CDN.
const VENDOR = { "/vendor/three/": join(ROOT, "node_modules", "three") };
const HOST = "127.0.0.1";
const PORT = Number(process.env.PORT ?? 7777);

/* ---------------------------------------------------------------- SSE hub */

const clients = new Set();

/**
 * A todo as the browser gets it: with the resume command built here, because
 * only the server knows whether a process still holds the transcript, and so
 * whether the command needs --fork-session. Attached to every todo that goes
 * out, not just the first load — a card that has changed since is the one
 * most likely to have changed liveness.
 */
function present(todo) {
  const ownedIsLive = sessions.isLive(todo.id);
  return {
    ...todo,
    // Whether opening it in a terminal would fork it, so the page can ask first.
    live: isSessionLive(todo, { ownedIsLive }),
    resumeCommand: resumeCommandFor(todo, { ownedIsLive }),
  };
}

function broadcast(event) {
  const out = event.type === "todo" ? { ...event, todo: present(event.todo) } : event;
  const frame = `data: ${JSON.stringify(out)}\n\n`;
  for (const res of clients) res.write(frame);
  if (event.type === "todo") narrator.notice(event.todo);
}

const narrator = createNarrator({ broadcast });
narrator.prime();
const briefer = createBriefer({ broadcast });
const sessions = createSessionManager({ broadcast, briefer });
const tales = createTales({
  store, broadcast, stopWatching,
  isLive: (id) => sessions.isLive(id),
  held: async () => {
    const agents = await listAgents();
    return agents && new Set(agents.map((a) => a.sessionId));
  },
  onDisk: (sessionId) => Boolean(findTranscript(sessionId)),
});
const slack = createSlackWatcher({ broadcast });
const hall = createHall({ broadcast, sessions });
// data/ is already out of git, so the model never ends up in a commit.
const kokoro = createKokoro({ broadcast, cacheDir: join(ROOT, "data", "models") });
const ears = createEars({ broadcast, cacheDir: join(ROOT, "data", "models") });

/* ------------------------------------------------------------------ utils */

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".md": "text/markdown; charset=utf-8",
  ".glb": "model/gltf-binary",
};

function json(res, code, body) {
  const text = JSON.stringify(body);
  res.writeHead(code, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(text),
  });
  res.end(text);
}

async function readBody(req) {
  const chunks = [];
  let total = 0;
  for await (const c of req) {
    chunks.push(c);
    // A hook payload is tiny; anything huge is a mistake or an attack.
    total += c.length;
    if (total > 1_000_000) throw new Error("body too large");
  }
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    return {};
  }
}

/** A body as raw bytes, refused past `limit`. */
async function readRaw(req, limit) {
  const chunks = [];
  let total = 0;
  for await (const c of req) {
    total += c.length;
    if (total > limit) throw Object.assign(new Error("body too large"), { status: 413 });
    chunks.push(c);
  }
  return Buffer.concat(chunks);
}

async function serveStatic(res, urlPath) {
  let base = PUBLIC;
  let rel = urlPath === "/" ? "index.html" : urlPath.replace(/^\/+/, "");
  for (const [prefix, dir] of Object.entries(VENDOR)) {
    if (urlPath.startsWith(prefix)) {
      base = dir;
      rel = urlPath.slice(prefix.length);
    }
  }
  const file = normalize(join(base, rel));
  if (!file.startsWith(base)) return json(res, 403, { error: "nope" });
  try {
    const buf = await readFile(file);
    res.writeHead(200, { "content-type": MIME[extname(file)] ?? "application/octet-stream" });
    res.end(buf);
  } catch {
    json(res, 404, { error: "not found" });
  }
}

/* ----------------------------------------------------------------- routes */

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://${HOST}:${PORT}`);
  const path = url.pathname;
  const method = req.method;

  try {
    // A web page you visit can send a POST to 127.0.0.1 too, and a POST here
    // can start a session or rewrite a skill. Browsers say where a request
    // came from; anything from another origin is refused. Hooks and curl
    // send no Origin at all, and are let through.
    const origin = req.headers.origin;
    if (method !== "GET" && origin && origin !== `http://${HOST}:${PORT}` && origin !== `http://localhost:${PORT}`) {
      return json(res, 403, { error: "not from this page" });
    }

    // --- live event stream -------------------------------------------------
    if (path === "/api/events") {
      res.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
        connection: "keep-alive",
      });
      // Everything the page needs to draw itself, so it needs no fetch of its own.
      // `home` is where a new session works unless told otherwise.
      const hello = {
        type: "hello", home: homedir(), todos: store.all().map(present), tales: store.tales(), narrator: narrator.enabled,
        slack: slack.snapshot(), hall: hall.snapshot(), voice: kokoro.snapshot(), ears: ears.snapshot(),
      };
      res.write(`data: ${JSON.stringify(hello)}\n\n`);
      clients.add(res);
      const keepAlive = setInterval(() => res.write(": ping\n\n"), 25_000);
      req.on("close", () => {
        clearInterval(keepAlive);
        clients.delete(res);
      });
      return;
    }

    // For looking at the state from a terminal: the page itself gets all of
    // this from the event stream's hello. Likewise GET /api/slack below.
    if (path === "/api/todos" && method === "GET") {
      return json(res, 200, { todos: store.all().map(present) });
    }

    if (path === "/api/sessions" && method === "POST") {
      const { cwd, prompt, name, model, taleId } = await readBody(req);
      if (!cwd || !prompt) return json(res, 400, { error: "cwd and prompt are required" });
      if (taleId && !store.tale(taleId)) return json(res, 404, { error: "no such tale" });
      const todo = sessions.start({ cwd, prompt, name, model, taleId: taleId || null });
      return json(res, 200, { todo });
    }

    // --- tales: sessions that belong together (server/tales.js) ------------
    if (path === "/api/tales" && method === "GET") {
      return json(res, 200, { tales: store.tales() });
    }
    const tale = path.match(/^\/api\/tales(?:\/([^/]+)(?:\/(gather|end|ask|story))?)?$/);
    if (tale && method === "POST") {
      const [, id, action] = tale;
      const r = !id ? tales.create(await readBody(req))
        : action === "gather" ? await tales.gather(id)
        : action === "end" ? tales.end(id)
        : action === "ask" ? await narrator.ask(id, (await readBody(req)).text)
        // Answers at once; the story arrives over the event stream.
        : action === "story" ? (narrator.tell(id), { ok: true })
        : tales.edit(id, await readBody(req));
      return json(res, r.ok ? 200 : r.code, r.ok ? r : { error: r.reason });
    }

    // --- the Tea Party: Slack conversations waiting on you -----------------
    if (path === "/api/slack" && method === "GET") {
      return json(res, 200, slack.snapshot());
    }
    if (path === "/api/slack/check" && method === "POST") {
      // Answers at once; the result arrives over SSE like everything else.
      slack.check();
      return json(res, 200, { ok: true });
    }
    const done = path.match(/^\/api\/slack\/([0-9a-f]+)\/done$/);
    if (done && method === "POST") {
      return slack.done(done[1])
        ? json(res, 200, { ok: true })
        : json(res, 404, { error: "no such conversation" });
    }

    // --- Alice's own voice (server/kokoro.js) -------------------------------
    if (path === "/api/voice" && method === "GET") {
      return json(res, 200, kokoro.snapshot());
    }
    // Asked by a page with her voice on. Answers at once; the page hears over
    // the event stream when the model is ready.
    if (path === "/api/voice/prepare" && method === "POST") {
      kokoro.prepare();
      return json(res, 200, kokoro.snapshot());
    }
    // A POST, not a GET, so the origin check above covers it: another site
    // could otherwise make this machine read out whatever it liked.
    if (path === "/api/speak" && method === "POST") {
      const { text } = await readBody(req);
      try {
        const wav = await kokoro.speak(text, () => req.socket.destroyed);
        if (!wav) return res.end(); // the page stopped waiting; nothing was made
        res.writeHead(200, { "content-type": "audio/wav", "content-length": wav.length, "cache-control": "no-store" });
        return res.end(wav);
      } catch (err) {
        return json(res, err.status ?? 500, { error: String(err?.message ?? err) });
      }
    }

    // --- Alice's ears (server/ears.js) ---------------------------------------
    if (path === "/api/ears" && method === "GET") {
      return json(res, 200, ears.snapshot());
    }
    if (path === "/api/ears/prepare" && method === "POST") {
      ears.prepare();
      return json(res, 200, ears.snapshot());
    }
    // 16 kHz mono float32 samples, little-endian, as the page records them.
    // Only words come back: what they mean, and whether to act on them, is
    // decided on the page, through the same POST /api/pending as the buttons.
    if (path === "/api/hear" && method === "POST") {
      try {
        const raw = await readRaw(req, EARS_MAX * EARS_RATE * 4);
        if (raw.length % 4) return json(res, 400, { error: "not float32 samples" });
        const audio = new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length));
        const text = await ears.hear(audio, () => req.socket.destroyed);
        if (text === null) return res.end();
        return json(res, 200, { text });
      } catch (err) {
        return json(res, err.status ?? 500, { error: String(err?.message ?? err) });
      }
    }

    // --- the Hall of Doors: MCP servers and skills -------------------------
    if (path === "/api/hall" && method === "GET") {
      return json(res, 200, hall.snapshot());
    }
    if (path === "/api/hall/check" && method === "POST") {
      hall.look();
      return json(res, 200, { ok: true });
    }
    let m = path.match(/^\/api\/mcp\/([^/]+)\/(reconnect|auth)$/);
    if (m && method === "POST") {
      const name = decodeURIComponent(m[1]);
      const result = m[2] === "auth" ? await hall.authenticate(name) : await hall.reconnect(name);
      return json(res, 200, result);
    }
    if (path === "/api/skills" && method === "POST") {
      const r = hall.createSkill(await readBody(req));
      return json(res, r.ok ? 200 : r.code, r.ok ? r : { error: r.reason });
    }
    m = path.match(/^\/api\/skills\/([0-9a-f]{12})(?:\/(reveal))?$/);
    if (m && method === "GET" && !m[2]) {
      const found = hall.readSkill(m[1]);
      return found ? json(res, 200, found) : json(res, 404, { error: "no such skill" });
    }
    if (m && method === "POST" && !m[2]) {
      const r = hall.saveSkill(m[1], await readBody(req));
      return json(res, r.ok ? 200 : r.code, r.ok ? r : { error: r.reason });
    }
    if (m && method === "POST" && m[2] === "reveal") {
      return hall.revealSkill(m[1]) ? json(res, 200, { ok: true }) : json(res, 404, { error: "no such skill" });
    }

    // --- empty the archive in one go ---------------------------------------
    if (path === "/api/archive/empty" && method === "POST") {
      // Not the ones in a tale: they're shown there, not down the hole, and
      // forgetting them is what a tale is for preventing.
      const ids = store.all().filter((t) => t.closedAt && !t.taleId).map((t) => t.id);
      for (const id of ids) {
        const t = store.get(id);
        if (t?.kind === "owned" && sessions.isLive(id)) await sessions.stop(id);
        store.remove(id);
        broadcast({ type: "removed", id });
      }
      return json(res, 200, { ok: true, removed: ids.length });
    }

    // --- hook ingest from terminal sessions --------------------------------
    if (path === "/api/hook" && method === "POST") {
      const payload = await readBody(req);
      ingestHook(payload, broadcast);
      return json(res, 200, { ok: true });
    }

    // --- answer an outstanding permission / question -----------------------
    m = path.match(/^\/api\/pending\/([^/]+)$/);
    if (m && method === "POST") {
      const decision = await readBody(req);
      if (decision.behavior !== "allow" && decision.behavior !== "deny") {
        return json(res, 400, { error: "behavior must be allow or deny" });
      }
      const ok = sessions.respond(m[1], decision);
      return json(res, ok ? 200 : 409, ok ? { ok: true } : { error: "no longer pending" });
    }

    // --- the conversation so far, from the transcript on disk ---------------
    //
    // The browser keeps its log in memory, so a reload loses it. Fetched per
    // card on opening rather than pushed to every client on connect: most
    // cards are never opened, and some transcripts run to megabytes.
    m = path.match(/^\/api\/todos\/([^/]+)\/log$/);
    if (m && method === "GET") {
      const todo = store.get(m[1]);
      if (!todo) return json(res, 404, { error: "no such todo" });
      const file = todo.sessionId ? findTranscript(todo.sessionId) : null;
      // No transcript is not an error — a session may not have written one yet.
      if (!file) return json(res, 200, { events: [] });

      // Re-shaped into the events the SSE hub broadcasts, so the client turns
      // history and live frames into log lines with the same one converter.
      const events = readEvents(file, { limit: 200 }).map((e) =>
        e.kind === "tool"
          ? { type: "tool", todoId: todo.id, name: e.name, input: e.input }
          : e.kind === "peer"
          ? { type: "peer", todoId: todo.id, from: e.from, text: e.text }
          : { type: "message", todoId: todo.id, role: e.role, text: e.text }
      );
      return json(res, 200, { events });
    }

    // --- per-todo actions ---------------------------------------------------
    m = path.match(/^\/api\/todos\/([^/]+)\/([a-z]+)$/);
    if (m && method === "POST") {
      const [, id, action] = m;
      const todo = store.get(id);
      if (!todo) return json(res, 404, { error: "no such todo" });

      // The card's name, which is also its address. Nothing reads it back from
      // the transcript: Claude's own `ai-title` frame is bookkeeping that
      // transcript.js drops, so this route is the only way to change it.
      // Allowed on external cards too — a terminal tab's card is named here
      // like any other, and renaming it touches nothing in that tab.
      if (action === "rename") {
        const { name } = await readBody(req);
        const wanted = (name ?? "").trim().replace(/\s+/g, " ");
        if (!wanted) return json(res, 400, { error: "a name is required" });
        if (wanted.length > 80) return json(res, 400, { error: "that name is too long" });
        // namedByYou keeps the external poller from putting the agent's own
        // name back on its next tick. See external.js.
        const t = store.update(id, { name: uniqueName(wanted, id), namedByYou: true });
        broadcast({ type: "todo", todo: t });
        // Claude's name for it too. Not a terminal's: that takes /rename there.
        await sessions.rename(id);
        return json(res, 200, { ok: true, todo: t });
      }

      if (action === "message") {
        if (todo.kind !== "owned") {
          return json(res, 409, { error: "external sessions can't be messaged" });
        }
        const { text } = await readBody(req);
        if (!text?.trim()) return json(res, 400, { error: "text is required" });
        // It's stopped mid-turn, and wouldn't hear this until you'd answered.
        if (todo.pending) return json(res, 409, { error: "It's waiting on your answer. Give it that first." });
        const ok = sessions.send(id, text);
        return json(res, ok ? 200 : 409, ok ? { ok: true } : { error: "could not resume" });
      }

      // Esc, not death. Owned only — there's no IPC into a terminal tab, and
      // signalling one would kill it rather than interrupt it.
      if (action === "interrupt") {
        if (todo.kind !== "owned") {
          return json(res, 409, { error: "external sessions can't be interrupted" });
        }
        // No status update here on purpose: drive() sets it when the
        // aborted turn's result frame arrives, and it is the one that knows
        // whether the session survived.
        const result = await sessions.interrupt(id);
        return json(res, result.ok ? 200 : 409, result);
      }

      // Off with its head: end the session and put the card down the
      // rabbit-hole, in one go. There's no putting a card away while its
      // session runs on, because a hidden session that stops to ask you
      // something would wait forever.
      if (action === "stop") {
        // One that has already ended is only put away. A dead terminal
        // session's pid may belong to something else by now.
        const ended = DEAD_STATUSES.includes(todo.status);
        let result = { ok: true, how: "already ended" };
        if (!ended) {
          result = todo.kind === "owned" ? await sessions.stop(id) : await stopExternal(todo);
          // An owned process that exited on its own, or a terminal session
          // with no id or pid to reach: nothing to stop, so it just goes.
          const nothingToStop = ["not running", "nothing left to stop"].includes(result.reason);
          if (!result.ok && !nothingToStop) return json(res, 409, result);
        }

        // Nothing will be appended to that transcript again.
        stopWatching(id);
        const t = store.update(id, {
          status: ended ? todo.status : "stopped",
          pending: null,
          watching: false,
          closedAt: Date.now(),
        });
        broadcast({ type: "todo", todo: t });
        return json(res, 200, { ...result, ok: true, todo: t });
      }

      // A fork only when asked for one: the page asks you first, and this
      // keeps any other caller from making one by accident.
      if (action === "terminal") {
        const { fork } = await readBody(req);
        const ownedIsLive = sessions.isLive(id);
        const live = isSessionLive(todo, { ownedIsLive });
        if (live && !fork) {
          return json(res, 409, { error: "It's still running, so that would fork it." });
        }
        // Resumed in a tab behind Wonderland's back, an owned session's next
        // message here would put a second process on it. Handover is the
        // route that lets go of it first.
        if (todo.kind === "owned" && !live) {
          return json(res, 409, { error: "Hand it over instead: it isn't running here." });
        }
        const result = await openInTerminal(todo, { ownedIsLive });
        return json(res, result.ok ? 200 : 409, result);
      }

      // --- hand the session to a terminal, keeping the one card -------------
      //
      // Not a fork. Wonderland lets go of the session entirely, the terminal
      // resumes that same id, and the card stays put and watches the
      // transcript. One id, one history, one card.
      if (action === "handover") {
        if (todo.kind !== "owned") {
          return json(res, 409, { error: "that one's already in a terminal" });
        }
        if (!todo.sessionId) {
          return json(res, 409, { error: "that session has no id to resume" });
        }

        // Held across both steps below: between the stop and the terminal
        // taking hold, this is an owned card with no process, which is exactly
        // what send() revives. See sessions.js.
        sessions.latchForHandover(id);
        try {
          if (sessions.isLive(id)) await sessions.stop(id);

          // Re-read: stop() moved the status, and openInTerminal decides
          // whether to fork from it. Nothing holds the transcript now, so it
          // builds a plain --resume.
          const stopped = store.get(id);
          const opened = await openInTerminal(stopped, { ownedIsLive: false });
          if (!opened.ok) {
            // The session is already stopped, so the turn is lost either way,
            // but the card stays owned and can be revived from here.
            return json(res, 409, { error: opened.reason });
          }
          if (opened.forked) {
            // Belt and braces: a fork here would mean the liveness check
            // disagreed with us and we'd be creating the second card again.
            return json(res, 500, { error: "refused: that would have forked the session" });
          }

          // handedOverAt/seenInTerminal are what let pollAgents tell "the tab
          // hasn't opened yet" from "the tab has closed" — see external.js.
          const t = store.update(id, {
            kind: "external", status: "idle", pending: null,
            watching: true, handedOverAt: Date.now(), seenInTerminal: false,
          });
          const watch = startWatching(t, broadcast);
          const final = watch.ok ? t : store.update(id, { watching: false });
          broadcast({ type: "todo", todo: final });
          return json(res, 200, { ok: true, watching: watch.ok, reason: watch.reason, app: opened.app });
        } finally {
          sessions.releaseHandover(id);
        }
      }

      // --- take in a session Wonderland didn't start ------------------------
      //
      // The mirror of handover. The card stops being a read-only record of
      // somebody else's tab and becomes one Wonderland drives, resuming the
      // same id — one conversation, carried on, not a fork of it.
      //
      // A handed-over card doesn't come through here: pollAgents gives those
      // back on its own, because it knows whether the tab it was handed to has
      // really gone. See external.js.
      if (action === "adopt") {
        const refusal = adoptionRefusal(todo);
        if (refusal) return json(res, 409, { error: refusal });

        // `interrupted` is the shape this card is in: owned, with no process,
        // resumable by id. It's what the poller's reclaim settles on too.
        stopWatching(id);
        const t = store.update(id, {
          kind: "owned", status: "interrupted",
          watching: false, seenInTerminal: false, pending: null,
        });
        broadcast({ type: "todo", todo: t });
        return json(res, 200, { ok: true, todo: t });
      }

      if (action === "delete") {
        // A card can be deleted while its session is still running, so stop
        // it first rather than orphaning the process.
        if (todo.kind === "owned" && sessions.isLive(id)) await sessions.stop(id);
        stopWatching(id);
        store.remove(id);
        broadcast({ type: "removed", id });
        return json(res, 200, { ok: true });
      }

      // "Noted": a finished turn you've read and have nothing to say to. It
      // leaves Alice's desk; the card stays where it is.
      if (action === "ack") {
        const { turn } = await readBody(req);
        if (!turn) return json(res, 400, { error: "turn is required" });
        const t = store.update(id, { ackedTurn: turn });
        broadcast({ type: "todo", todo: t });
        return json(res, 200, { todo: t });
      }

      if (action === "reopen") {
        let t = store.reopen(id);
        // You stopped it, so it didn't take a tumble: it's resting, and the
        // next message resumes it by id.
        if (t.kind === "owned" && t.sessionId && t.status === "stopped") {
          t = store.update(id, { status: "idle" });
        }
        broadcast({ type: "todo", todo: t });
        return json(res, 200, { todo: t });
      }
    }

    if (path.startsWith("/api/")) return json(res, 404, { error: "no such route" });
    return serveStatic(res, path);
  } catch (err) {
    json(res, 500, { error: String(err?.message ?? err) });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Wonderland is listening at http://${HOST}:${PORT}`);
  console.log(`Alice is minding ${store.all().filter((t) => !t.closedAt).length} thing(s).`);
});

// Keep external session names and liveness fresh.
const poller = setInterval(() => pollAgents(broadcast).catch(() => {}), 5_000);
pollAgents(broadcast).catch(() => {});

// A handed-over session carries on in its terminal across a restart of this
// process, so the cards that were following one pick the thread back up.
resumeWatching(broadcast);

slack.start();
hall.start();

for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => {
    clearInterval(poller);
    slack.stop();
    hall.stop();
    stopAllWatching();
    sessions.shutdown();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
  });
}
