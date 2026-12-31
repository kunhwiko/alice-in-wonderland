// The Queen's Court: every session, and Alice's desk of the ones waiting on
// your word. This is the old single-page queue, moved into the Court's panel
// more or less as it was — the decisions it renders are the ones that run
// real commands, so it changed as little as the move allowed.
import { alice } from "/alice.js";
import { el, toast, api, ago, SUITS, DEAD } from "/ui.js";
import { deskItems, waitingTurn } from "/attention.js";
import { markdown } from "/markdown.js";
import { tales, narrator, taleOf, castOf, tally, needsFetching, openTaleDialog } from "/tales.js";

export const todos = new Map();
const logs = new Map(); // todoId -> [{who, text}]
let openId = null;

/*
 * How tall the conversation box is: drag its bottom edge, as you drag the
 * panel's left one, or double-click the edge for all of it and back. Set as
 * a CSS variable on the page rather than on the box, since the Court redraws
 * on every event and would otherwise snap a box back mid-drag. Kept in this
 * browser, like the panel's width.
 */
const LOG_H = 340;
const LOG_KEY = "wonderland.logHeight";
const ALL_OF_IT = 100_000;
let logH = LOG_H;
try {
  logH = Number(localStorage.getItem(LOG_KEY)) || LOG_H;
} catch {
  // no storage: the usual height it is
}
function setLogHeight(h, { keep = true } = {}) {
  logH = Math.round(Math.max(120, h));
  document.documentElement.style.setProperty("--log-h", `${logH}px`);
  if (!keep) return;
  try {
    localStorage.setItem(LOG_KEY, String(logH));
  } catch {
    // not remembered, then
  }
}
setLogHeight(logH, { keep: false });

function logGrip(logBox) {
  const grip = el("div", { className: "log-grip", title: alice.logGrip });
  grip.setAttribute("role", "separator");
  grip.setAttribute("aria-orientation", "horizontal");
  grip.addEventListener("dblclick", () => setLogHeight(logH > LOG_H + 40 ? LOG_H : ALL_OF_IT));
  grip.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    // From the height it's showing, which is less than logH when the
    // conversation is shorter than the box allows.
    const y0 = e.clientY;
    const h0 = logBox.offsetHeight;
    document.body.classList.add("resizing-log");
    const move = (ev) => setLogHeight(h0 + ev.clientY - y0);
    const up = () => {
      document.body.classList.remove("resizing-log");
      removeEventListener("pointermove", move);
      removeEventListener("pointerup", up);
      removeEventListener("pointercancel", up);
    };
    // On the window, not the grip: a redraw mid-drag replaces the grip.
    addEventListener("pointermove", move);
    addEventListener("pointerup", up);
    addEventListener("pointercancel", up);
  });
  return grip;
}

const $desk = document.getElementById("desk");
const $tales = document.getElementById("tales");
const $taleBtn = document.getElementById("tale-btn");
const $queue = document.getElementById("queue");
const $archive = document.getElementById("archive");
const $archiveSummary = document.getElementById("archive-summary");

/* ------------------------------------------------------------------ utils */

/** "claude-opus-5" -> "opus 5", for a badge that has to stay narrow. */
function shortModel(id) {
  return String(id).replace(/^claude-/, "").replace(/-(\d)/, " $1").replace(/-/g, ".");
}

/**
 * Paths in the card head are often absurd — a scratchpad cwd runs past 90
 * characters. Show the tail, keep the whole thing on hover.
 */
function prettyCwd(cwd) {
  if (!cwd) return "";
  const parts = cwd.split("/").filter(Boolean);
  return parts.length > 3 ? `…/${parts.slice(-3).join("/")}` : cwd;
}

/**
 * Text you've typed, kept across renders.
 *
 * render() rebuilds the page from scratch on every event from every session,
 * so a plain input would be wiped — and lose focus — the moment some other
 * session said anything. Each box gets a key; its text lives here, and
 * render() puts the cursor back where it was.
 */
const drafts = new Map(); // key -> text
let draftEls = new Map(); // key -> the element showing it, rebuilt per render

function draftBox(tag, key, props = {}) {
  const n = el(tag, props);
  n.dataset.draft = key;
  n.value = drafts.get(key) ?? "";
  n.oninput = () => drafts.set(key, n.value);
  draftEls.set(key, n);
  return n;
}

/** Which box had the cursor, so the next render can hand it back. */
function captureFocus() {
  const a = document.activeElement;
  const key = a?.dataset?.draft;
  return key ? { key, start: a.selectionStart, end: a.selectionEnd } : null;
}

function restoreFocus(f) {
  const n = f && draftEls.get(f.key);
  if (!n) return;
  n.focus?.();
  n.setSelectionRange?.(f.start, f.end);
}

function log(todoId, who, text, md = false, label = who) {
  if (!logs.has(todoId)) logs.set(todoId, []);
  logs.get(todoId).push({ who, text, md, label });
}

/**
 * The event shapes that become log lines, and what they look like as one.
 * Shared by the SSE stream and the replayed history so there's a single place
 * that decides how a tool call reads.
 */
function logEntry(ev) {
  // Claude writes markdown; what you typed is shown as you typed it.
  if (ev.type === "message") return { who: ev.role, text: ev.text, md: ev.role === "assistant" };
  if (ev.type === "peer") return { who: "peer", label: alice.peerFrom(ev.from), text: ev.text };
  // What one session says to another is worth reading, unlike most calls.
  if (ev.type === "tool" && ev.name === "SendMessage" && typeof ev.input?.message === "string") {
    return { who: "peer", label: alice.peerTo(ev.input.to), text: ev.input.message };
  }
  if (ev.type === "tool") return { who: "assistant", text: `→ ${ev.name}` };
  if (ev.type === "error") return { who: "assistant", text: `error: ${ev.error}` };
  return null;
}

/** cards we've already asked the server for history for */
const logFetched = new Set();

/**
 * Fill a card's conversation in from the transcript on disk.
 *
 * Only when we have nothing for it. A card we've been watching all along
 * already holds its recent lines from the stream, and the transcript holds
 * those same lines — merging the two would need de-duplication, so the older
 * history stays missing on such a card until the next reload. The case that
 * matters is the one where we have nothing: a fresh page, or a card handed to
 * a terminal whose frames were never streamed here at all.
 */
async function ensureLog(todo) {
  if (!todo.sessionId || logFetched.has(todo.id)) return;
  if (logs.get(todo.id)?.length) return;
  logFetched.add(todo.id);

  const { ok, data } = await api(`/api/todos/${todo.id}/log`);
  if (!ok || !data.events?.length) return;

  const history = data.events.map(logEntry).filter(Boolean);
  // Anything that streamed in while we were fetching came after this history.
  logs.set(todo.id, [...history, ...(logs.get(todo.id) ?? [])]);
  render();
}

/* ------------------------------------------------------------- pending UI */

const HEADLINE_KEYS = ["command", "file_path", "url", "pattern"];

/**
 * The decision moment, framed as a decree. Rationale in style.css.
 *
 * Drawn in two places — on Alice's desk and in the open card — so `where`
 * keeps their typing apart.
 */
function renderPermission(todo, where = "card") {
  const p = todo.pending;
  const input = p.input ?? {};
  const decree = el("div", { className: "decree" });

  decree.append(
    el("div", { className: "decree-banner" },
      el("span", { className: "decree-tool", textContent: p.toolName })
    )
  );

  // The literal values, never a paraphrase. The first one found is the
  // headline: it's what you're actually deciding about.
  const headline = HEADLINE_KEYS.find((k) => input[k]);
  decree.append(
    el("div", { className: "decree-intro", textContent: headline ? alice.decreeRun : alice.decreeDo })
  );
  if (headline) {
    decree.append(el("pre", { className: "decree-cmd mono", textContent: String(input[headline]) }));
  }

  // Claude's own one-line explanation of the call. Plain prose, not JSON —
  // but below the command, never above it: the literal text decides.
  if (typeof input.description === "string" && input.description.trim()) {
    decree.append(el("div", { className: "decree-why", textContent: input.description }));
  }

  const rest = Object.fromEntries(
    Object.entries(input).filter(([k]) => k !== headline && k !== "description")
  );
  if (Object.keys(rest).length) {
    decree.append(el("div", { className: "field-label", textContent: "and with" }));
    decree.append(el("pre", { className: "tool mono", textContent: JSON.stringify(rest, null, 2) }));
  }

  const reason = draftBox("input", `${where}:${p.id}:reason`, {
    className: "decree-reason", placeholder: alice.denyReason,
  });
  const allow = el("button", { className: "seal seal-allow", textContent: alice.allow });
  const deny = el("button", { className: "seal seal-deny", textContent: alice.deny });

  allow.onclick = () =>
    api(`/api/pending/${p.id}`, { behavior: "allow", updatedInput: p.input });
  deny.onclick = () => {
    // Attribute the reason to the user explicitly. A bare instruction here
    // ("delete it instead") arrives as tool output and Claude correctly reads
    // it as possible prompt injection; framing it as reported user intent is
    // what the SDK docs model, and it lands as guidance instead.
    const why = reason.value.trim();
    const message = why
      ? `The user declined this action. They said: ${why}`
      : "The user declined this action.";
    api(`/api/pending/${p.id}`, { behavior: "deny", message });
  };

  decree.append(el("div", { className: "decree-seals" }, allow, deny));
  decree.append(reason);
  // Both seals let the turn carry on, so without this row the only way out of
  // a session you'd changed your mind about was to answer it first.
  decree.append(
    el("div", { className: "row escape" }, interruptButton(todo), stopButton(todo))
  );
  return decree;
}

/**
 * Answers picked so far, per request. Kept outside the render for the same
 * reason as drafts, and shared by the desk and the card: it's one question,
 * so picking on either shows on both.
 */
const picksByReq = new Map(); // pending id -> Map(question -> label | Set)

function renderQuestions(todo, where = "card") {
  const p = todo.pending;
  const questions = p.input?.questions ?? [];
  const wrap = el("div");
  if (!picksByReq.has(p.id)) picksByReq.set(p.id, new Map());
  const picks = picksByReq.get(p.id);

  questions.forEach((q, qi) => {
    const box = el("div", { className: "q" });
    box.append(el("div", { className: "qtext", textContent: q.question }));
    (q.options ?? []).forEach((opt) => {
      const picked = picks.get(q.question);
      const input = el("input", {
        type: q.multiSelect ? "checkbox" : "radio",
        // Radio groups are page-wide by name; the desk and the card each
        // draw this question, and must not steal each other's selection.
        name: `${where}-${p.id}-q${qi}`,
        value: opt.label,
        checked: picked instanceof Set ? picked.has(opt.label) : picked === opt.label,
      });
      input.onchange = () => {
        if (q.multiSelect) {
          const set = picks.get(q.question) ?? new Set();
          input.checked ? set.add(opt.label) : set.delete(opt.label);
          picks.set(q.question, set);
        } else {
          picks.set(q.question, opt.label);
        }
        // Mirror it onto the other copy of this question.
        render();
      };
      box.append(
        el(
          "label",
          {},
          input,
          el("span", {}, el("div", { textContent: opt.label }),
            el("div", { className: "odesc", textContent: opt.description ?? "" }))
        )
      );
    });
    wrap.append(box);
  });

  const go = el("button", { className: "primary", textContent: alice.submitAnswers });
  go.onclick = () => {
    const answers = {};
    for (const [k, v] of picks) answers[k] = v instanceof Set ? [...v].join(", ") : v;
    api(`/api/pending/${p.id}`, {
      behavior: "allow",
      updatedInput: { questions, answers },
    });
  };
  wrap.append(el("div", { className: "row" }, go));
  // A question blocks the turn exactly as a permission does — same way out.
  wrap.append(el("div", { className: "row escape" }, interruptButton(todo), stopButton(todo)));
  return wrap;
}

/* ---------------------------------------------------------------- card UI */

const STATUS_COPY = {
  "needs-you": alice.askAllow,
  working: alice.working,
  idle: alice.resting,
  interrupted: alice.interrupted,
  failed: alice.failed,
  gone: alice.gone,
};

/** subagent ids the user has expanded */
const openSubs = new Set();

/** The subagent tree for one card. Nested rows, never cards — see sessions.js. */
function renderSubagents(subs) {
  const wrap = el("div", { className: "helpers" });
  wrap.append(el("div", { className: "field-label", textContent: alice.helpers }));

  for (const sub of subs) {
    const row = el("div", {
      className: `helper helper-${sub.status}${openSubs.has(sub.id) ? " open" : ""}`,
    });

    const tools = Object.entries(sub.tools ?? {})
      .map(([n, c]) => (c > 1 ? `${n} ×${c}` : n))
      .join(", ");

    const head = el("div", { className: "helper-head" },
      el("span", { className: "helper-type", textContent: sub.type ?? "agent" }),
      el("span", { className: "helper-desc", textContent: sub.description ?? "" }),
      el("span", {
        className: "helper-state",
        textContent: sub.status === "running" ? alice.helperRunning : alice.helperDone,
      })
    );
    head.onclick = (e) => {
      e.stopPropagation();
      openSubs.has(sub.id) ? openSubs.delete(sub.id) : openSubs.add(sub.id);
      render();
    };
    row.append(head);

    if (tools) row.append(el("div", { className: "helper-tools mono", textContent: `→ ${tools}` }));

    // Always show what it said. Hiding the one useful thing behind a caret
    // meant the answer was invisible unless you clicked on spec.
    const open = openSubs.has(sub.id);
    if (sub.lastText || sub.status !== "running") {
      row.append(
        el("div", {
          className: `helper-text${open ? " open" : ""}`,
          textContent: sub.lastText ?? alice.helperNoText,
        })
      );
    }
    wrap.append(row);
  }
  return wrap;
}

/** The conversation so far, as the SSE stream has delivered it. */
function renderLog(todo) {
  const entries = logs.get(todo.id) ?? [];
  if (!entries.length) return null;
  const logBox = el("div", { className: "log" });
  for (const e of entries) {
    logBox.append(
      el("div", { className: `msg ${e.who}` },
        el("div", { className: "who", textContent: e.label ?? e.who }),
        e.md ? el("div", { className: "text" }, markdown(e.text)) : el("div", { className: "text", textContent: e.text })
      )
    );
  }
  queueMicrotask(() => { logBox.scrollTop = logBox.scrollHeight; });
  return el("div", { className: "log-wrap" }, logBox, logGrip(logBox));
}

/**
 * Alice's briefing, if it's about the moment the card is in now. A pending
 * request carries its own id; a finished turn is current only while the card
 * is idle. Anything else is a briefing about a moment that has passed.
 */
function currentBriefing(todo) {
  const b = todo.briefing;
  if (!b || todo.kind !== "owned") return null;
  if (todo.pending) return b.key === todo.pending.id ? b : null;
  const turn = waitingTurn(todo);
  return turn && b.key === `turn:${turn.id}` ? b : null;
}

/**
 * A box to tell the session what to do next. On the card and on the desk,
 * with separate drafts — so text typed in one isn't sent from the other.
 */
function replyBox(todo, where) {
  const key = `${where}:${todo.id}:reply`;
  const box = draftBox("textarea", key, { rows: 2, placeholder: alice.sendPlaceholder });
  const send = el("button", { className: "primary", textContent: alice.send });
  const submit = async () => {
    const text = box.value.trim();
    if (!text) return;
    drafts.delete(key);
    log(todo.id, "user", text);
    render();
    await api(`/api/todos/${todo.id}/message`, { text });
  };
  send.onclick = submit;
  box.onkeydown = (e) => {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) submit();
  };
  return { box, send };
}

/**
 * On the desk, or on the open card once it's left there. Plain text, never
 * markup: what she says is drawn from the session.
 */
function renderBriefing(todo) {
  const b = currentBriefing(todo);
  if (!b) return null;
  const box = el("div", { className: `briefing ${b.status}` });
  if (b.status === "reading") {
    box.append(el("div", { className: "briefing-text", textContent: alice.briefingReading }));
    return box;
  }
  if (b.status === "failed") {
    box.append(el("div", { className: "briefing-text", textContent: alice.briefingFailed, title: b.text ?? "" }));
    return box;
  }
  box.append(
    el("div", { className: "briefing-text", textContent: b.text }),
    el("div", {
      className: "briefing-caveat",
      textContent: todo.pending ? alice.briefingCaveat : alice.briefingCaveatTurn,
    })
  );
  return box;
}

/** card elements by todo id, so the desk can scroll you to one */
let cardEls = new Map();

/*
 * Renaming a card, in place on its head.
 *
 * The name is the card's address, and nothing else sets it: Claude's own
 * `ai-title` frame is bookkeeping the transcript reader drops, so a session
 * can't name itself here however it titles itself over there.
 *
 * The Court redraws on every event, so the input can't be a one-off swap of
 * the span — it has to be part of the card's render, with the half-typed name
 * and the caret kept out here. Otherwise the next frame from any session wipes
 * it mid-word.
 */
let renamingId = null;
let renameDraft = "";
let renameCaret = null; // null means "not typed in yet": select the whole name

function startRename(todo) {
  renamingId = todo.id;
  renameDraft = todo.name ?? "";
  renameCaret = null;
  render();
}

function cancelRename() {
  renamingId = null;
  renameDraft = "";
  renameCaret = null;
  render();
}

async function commitRename(todo) {
  const wanted = renameDraft.trim();
  // Nothing typed, or nothing changed: leave the card as it was.
  if (!wanted || wanted === todo.name) return cancelRename();
  const { ok, data } = await api(`/api/todos/${todo.id}/rename`, { name: wanted });
  cancelRename();
  // The server may have made it unique, so say the name it actually took.
  if (ok) toast(alice.renamed(data.todo?.name ?? wanted));
}

function nameField(todo) {
  if (renamingId !== todo.id) {
    return el("span", { className: "name", textContent: todo.name ?? "session" });
  }
  const input = el("input", {
    className: "name name-edit",
    value: renameDraft,
    title: alice.renameHint,
    spellcheck: false,
  });
  // The head toggles the card open; typing in it shouldn't.
  input.onclick = (e) => e.stopPropagation();
  input.oninput = () => {
    renameDraft = input.value;
    renameCaret = input.selectionStart;
  };
  input.onkeydown = (e) => {
    e.stopPropagation();
    if (e.key === "Enter") commitRename(todo);
    else if (e.key === "Escape") cancelRename();
  };
  // Leaving it alone is the safe reading of a click elsewhere: Enter is what
  // keeps a new name, and the tooltip says so.
  input.onblur = () => {
    if (renamingId === todo.id) cancelRename();
  };
  // This element is new on every frame, so it has to take the caret back once
  // it's on the page — after this render, not during it.
  setTimeout(() => {
    if (!input.isConnected || document.activeElement === input) return;
    input.focus();
    if (renameCaret == null) input.select();
    else input.setSelectionRange(renameCaret, renameCaret);
  }, 0);
  return input;
}

function renameButton(todo) {
  if (renamingId === todo.id) return null;
  const b = iconButton("rename", alice.rename, "rename");
  b.onclick = (e) => {
    e.stopPropagation();
    startRename(todo);
  };
  return b;
}

/** Its part in its tale, if it was given one. */
const roleBadge = (todo) =>
  taleOf(todo) && todo.role ? el("span", { className: "badge role", textContent: todo.role }) : null;

/** For putting a hand in order: waiting on you, busy, resting, then the stopped. */
function urgency(t) {
  if (onDeskIds.has(t.id) || t.status === "needs-you") return 0;
  return { working: 1, idle: 2 }[t.status] ?? 3;
}

/**
 * A session at a glance: a small playing card. Everything else about it is on
 * the full card, which opens beneath when you click.
 */
function renderTile(todo) {
  const ended = Boolean(todo.closedAt);
  // A finished turn is waiting on you too, though the session's at rest.
  const back = !ended && todo.status === "idle" && onDeskIds.has(todo.id);
  const isOpen = openId === todo.id;
  const out = Object.values(todo.subagents ?? {}).filter((x) => x.status === "running").length;
  const doing = ended ? alice.tileEnded : back ? alice.tileBack : alice.tileStatus[todo.status] ?? todo.status;
  const suit = back ? "♥" : ended ? "♠" : SUITS[todo.status] ?? "♠";
  const tile = el("button", {
    className: ["tile", ended ? "ended" : todo.status, back ? "back" : "", isOpen ? "open" : ""].filter(Boolean).join(" "),
    title: [todo.title, todo.cwd, todo.model && shortModel(todo.model)].filter(Boolean).join("\n"),
  },
    el("span", { className: "tile-top" },
      el("span", { className: "tile-suit", textContent: suit }),
      todo.kind === "external" ? el("span", { className: "tile-where", textContent: "terminal" }) : null),
    el("span", { className: "tile-suit tile-pip", textContent: suit }),
    el("span", { className: "tile-name", textContent: todo.name ?? "session" }),
    taleOf(todo) && todo.role ? el("span", { className: "tile-role", textContent: todo.role }) : null,
    el("span", { className: "tile-foot" },
      el("span", { className: "tile-doing", textContent: out ? `${doing} · ${alice.tileHelpers(out)}` : doing }),
      el("span", { className: "tile-suit tile-turned", textContent: suit })));
  tile.setAttribute("aria-expanded", String(isOpen));
  // Keeps the keyboard's place across a redraw, as the text boxes do.
  tile.dataset.draft = `tile:${todo.id}`;
  draftEls.set(`tile:${todo.id}`, tile);
  cardEls.set(todo.id, tile);
  tile.onclick = () => toggleCard(todo);
  return tile;
}

function toggleCard(todo) {
  openId = openId === todo.id ? null : todo.id;
  // Opening is the moment we know the conversation is wanted.
  if (openId === todo.id && !todo.closedAt) ensureLog(todo);
  render();
}

/**
 * Tiles side by side. The open one's full card comes straight after its tile:
 * it spans the grid, and the tiles behind it fill in the row above (`dense`),
 * so it opens beneath the row you clicked in.
 */
function renderHand(list) {
  return el("div", { className: "hand" }, list.flatMap((t) =>
    openId === t.id ? [renderTile(t), t.closedAt ? renderClosed(t) : renderCard(t)] : [renderTile(t)]));
}

/** The whole card, for the session that's open. */
function renderCard(todo) {
  const card = el("div", { className: `card ${todo.status}` });
  cardEls.set(todo.id, card);
  // Printed in opposite corners, like a real card's index.
  const suit = SUITS[todo.status] ?? "♠";
  card.append(
    el("span", { className: "pip pip-tl", textContent: suit }),
    el("span", { className: "pip pip-br", textContent: suit })
  );

  const subCount = Object.keys(todo.subagents ?? {}).length;
  const subsRunning = Object.values(todo.subagents ?? {})
    .filter((x) => x.status === "running").length;

  const head = el(
    "div",
    { className: "card-head" },
    nameField(todo),
    renameButton(todo),
    roleBadge(todo),
    el("span", { className: `badge ${todo.status}`, textContent: todo.status }),
    todo.kind === "external" ? el("span", { className: "badge external", textContent: "terminal" }) : null,
    todo.model
      ? el("span", { className: "badge model", textContent: shortModel(todo.model) })
      : null,
    subCount
      ? el("span", {
          className: `badge helpers${subsRunning ? " running" : ""}`,
          textContent: alice.helperCount(subCount, subsRunning),
        })
      : null,
    el("span", {
      className: "cwd mono",
      textContent: prettyCwd(todo.cwd),
      title: todo.cwd ?? "",
    })
  );
  // An open card's ways out sit small in its corner, away from the reply
  // row, so Send isn't one of four buttons in a line.
  head.append(el("span", { className: "card-tools" },
    terminalButton(todo), stopButton(todo, { icon: true })));
  head.onclick = () => toggleCard(todo);
  card.append(head);
  card.append(el("div", { className: "sub", textContent: todo.title ?? STATUS_COPY[todo.status] ?? "" }));
  // A card on the desk has its briefing there, right above the decision; once
  // it's off the desk (answered, or Noted) the card is where it lives.
  const briefing = laidOutIds.has(todo.id) ? null : renderBriefing(todo);
  if (briefing) card.append(briefing);

  const body = el("div", { className: "body" });

  if (todo.kind === "external") {
    // A handed-over card is external too, but it isn't blind: transcript.js is
    // tailing it, so the conversation keeps arriving. Read-only either way.
    if (todo.watching) {
      body.append(el("div", { className: "sub", textContent: alice.watched }));
      const log = renderLog(todo);
      if (log) {
        body.append(el("div", { className: "field-label", textContent: alice.watchedLog }));
        body.append(log);
      }
      card.append(body);
      return card;
    }

    // Once the tab has gone, nothing holds the transcript and Wonderland can
    // carry the conversation on itself — so the card stops saying it can't.
    const dead = DEAD.includes(todo.status);
    body.append(el("div", { className: "sub", textContent: dead ? alice.externalGone : alice.external }));
    body.append(el("div", { className: "field-label", textContent: alice.externalHow }));
    // Built server-side, on every todo it sends: it knows whether a process
    // still holds this transcript, and so whether it needs --fork-session.
    const cmd = todo.resumeCommand;
    body.append(el("pre", { className: "tool mono", textContent: cmd }));
    const copy = el("button", { textContent: "Copy" });
    copy.onclick = () => navigator.clipboard.writeText(cmd).then(() => toast(alice.copied));
    body.append(el("div", { className: "row" }, copy, dead ? adoptButton(todo) : null));
    card.append(body);
    return card;
  }

  const log = renderLog(todo);
  if (log) body.append(log);

  const subs = Object.values(todo.subagents ?? {});
  if (subs.length) body.append(renderSubagents(subs));

  if (todo.pending) {
    body.append(todo.pending.kind === "question" ? renderQuestions(todo) : renderPermission(todo));
  } else if (todo.status === "working") {
    body.append(el("div", { className: "sub", textContent: alice.thinking }));
  }

  // Follow-up input — available whenever Claude isn't mid-decision.
  if (!todo.pending) {
    const { box, send } = replyBox(todo, "card");
    body.append(el("div", { className: "row" }, box));
    body.append(el("div", { className: "row" }, send, interruptButton(todo)));
  }

  card.append(body);
  return card;
}

/** A small square button showing only a glyph (drawn in style.css); its words are its tooltip. */
const glyph = (name) => el("span", { className: `glyph glyph-${name}` });
function iconButton(name, label, className = "") {
  const b = el("button", { className: `icon ${className}`.trim(), title: label }, glyph(name));
  b.setAttribute("aria-label", label);
  return b;
}

/**
 * Two-step button for anything irreversible. The first click only arms it;
 * it disarms after a few seconds so a stray click can't sit there loaded.
 */
function confirmButton({ label, confirmLabel, className = "danger", icon, warn, run }) {
  // An icon button says "Quite sure?" in words while armed, then goes back.
  const b = icon ? iconButton(icon, label, className) : el("button", { className, textContent: label });
  const disarm = () => (icon ? b.replaceChildren(glyph(icon)) : (b.textContent = label));
  let armed = false;
  let timer = null;

  b.onclick = async (e) => {
    e.stopPropagation();
    if (!armed) {
      armed = true;
      b.textContent = confirmLabel;
      b.classList.add("armed");
      if (warn) toast(warn);
      timer = setTimeout(() => {
        armed = false;
        disarm();
        b.classList.remove("armed");
      }, 4000);
      return;
    }
    clearTimeout(timer);
    b.disabled = true;
    await run();
  };
  return b;
}

/**
 * Esc: ends the turn, keeps the session. One click, no arming — it's cheap
 * and undoable, and making you confirm would cost you the thing you wanted,
 * which was to stop it now.
 */
function interruptButton(todo) {
  if (todo.kind !== "owned") return null;
  if (!["working", "needs-you"].includes(todo.status)) return null;
  const b = el("button", { className: "ghost-danger", textContent: alice.interrupt });
  b.onclick = async (e) => {
    e.stopPropagation();
    b.disabled = true;
    const { ok, data } = await api(`/api/todos/${todo.id}/interrupt`, {});
    if (ok) toast(alice.interruptToast);
    else if (data.reason === "not running") toast(alice.notRunning);
    b.disabled = false;
  };
  return b;
}

/**
 * Ends the session and puts the card down the rabbit-hole. A card whose
 * session has already ended gets a plain one-click version: there's no head
 * left to take, and Bring it back undoes it.
 */
function stopButton(todo, { icon = false } = {}) {
  if (DEAD.includes(todo.status)) {
    const b = icon
      ? iconButton("put-away", alice.putAway)
      : el("button", { className: "ghost", textContent: alice.putAway });
    b.onclick = async (e) => {
      e.stopPropagation();
      const { ok } = await api(`/api/todos/${todo.id}/stop`, {});
      if (ok) toast(alice.putAwayToast);
    };
    return b;
  }
  return confirmButton({
    label: alice.stop,
    confirmLabel: alice.stopConfirm,
    className: icon ? "icon-danger" : "danger",
    icon: icon ? "axe" : null,
    // Say plainly what's about to happen to somebody's terminal.
    warn: todo.kind === "external" ? alice.stopWarnTerminal : null,
    run: async () => {
      const { ok } = await api(`/api/todos/${todo.id}/stop`, {});
      if (ok) toast(alice.stopped);
    },
  });
}

/**
 * Removes the card itself. Always available — a dead session still leaves a
 * card behind, and that card was previously impossible to get rid of.
 */
function forgetButton(todo) {
  return confirmButton({
    label: alice.forget,
    confirmLabel: alice.forgetConfirm,
    warn: alice.transcriptKept,
    run: async () => {
      const { ok } = await api(`/api/todos/${todo.id}/delete`, {});
      if (ok) toast(alice.forgotten);
    },
  });
}

/**
 * The way back in, for a session Wonderland never started. Offered only once
 * its tab has closed — while something still holds the conversation, taking it
 * up here would be the second process that forking exists to avoid. The server
 * checks the same thing, so a stale card can't talk anyone into it.
 */
function adoptButton(todo) {
  const b = el("button", { className: "primary", textContent: alice.adopt });
  b.onclick = async (e) => {
    e.stopPropagation();
    b.disabled = true;
    // api() toasts the refusal itself, so there's only the happy path here.
    const { ok } = await api(`/api/todos/${todo.id}/adopt`, {});
    if (ok) toast(alice.adopted);
    b.disabled = false;
  };
  return b;
}

/*
 * Into a real terminal tab. Two processes can't share one conversation, so a
 * session that's still running either moves (handover: one id, one card,
 * which reads along) or is forked (a second id, and a second card). Which is
 * yours to pick, so the button asks — and only then, since a session with
 * nothing running on it just opens.
 */

const handover = async (todo) => {
  const { ok, data } = await api(`/api/todos/${todo.id}/handover`, {});
  if (ok) toast(data.watching ? alice.handedOver : alice.handedOverBlind);
};

const openTerminal = async (todo, fork) => {
  const { ok } = await api(`/api/todos/${todo.id}/terminal`, { fork });
  if (ok) toast(fork ? alice.openedForked : alice.openedTerminal);
};

const $termDialog = document.getElementById("terminal-dialog");

function askTerminal(todo) {
  const owned = todo.kind === "owned";
  const choice = (label, className, run) => {
    const b = el("button", { type: "button", className, textContent: label });
    b.onclick = () => {
      $termDialog.close();
      run?.();
    };
    return b;
  };
  const why = (label, text) => el("p", {}, el("b", { textContent: label }), ` — ${text}`);

  document.getElementById("terminal-title").textContent = alice.terminalTitle;
  // A terminal session can't be moved: it's already in one. Filtered, since
  // replaceChildren prints a null as "null" where el() would skip it.
  document.getElementById("terminal-why").replaceChildren(...[
    el("p", { textContent: owned ? alice.terminalWhyOwned : alice.terminalWhyExternal }),
    owned ? why(alice.moveIt, alice.moveItWhy) : null,
    why(alice.forkIt, alice.forkItWhy),
  ].filter(Boolean));
  document.getElementById("terminal-choices").replaceChildren(...[
    choice(alice.neverMind, "ghost"),
    choice(alice.forkIt, owned ? "" : "primary", () => openTerminal(todo, true)),
    owned ? choice(alice.moveIt, "primary", () => handover(todo)) : null,
  ].filter(Boolean));
  $termDialog.showModal();
}

function terminalButton(todo) {
  if (!todo.sessionId) return null;
  const b = iconButton("terminal", alice.openTerminal);
  b.onclick = (e) => {
    e.stopPropagation();
    if (todo.live) return askTerminal(todo);
    // Nothing running on it. An owned one is still handed over rather than
    // just opened, or a message from here would revive it under the terminal.
    return todo.kind === "owned" ? handover(todo) : openTerminal(todo, false);
  };
  return b;
}

/* ------------------------------------------------------------ Alice's desk */

/** "waiting 4m" labels, ticked in place rather than by re-rendering the page. */
let waitEls = [];
/** todo ids on the desk this render, so their cards don't repeat the briefing */
let onDeskIds = new Set();
/** The ones laid out in full there: only they leave their briefing to the desk. */
let laidOutIds = new Set();

function renderDeskItem(letter, foldable) {
  const { todo, kind, since } = letter;
  const item = el("div", { className: `desk-item desk-${kind}` });

  const wait = el("span", { className: "desk-wait", textContent: alice.waitingFor(Date.now() - since) });
  waitEls.push({ node: wait, since });
  const show = el("button", { className: "ghost desk-show", textContent: alice.openCard });
  show.onclick = () => {
    openId = todo.id;
    if (todo.taleId) turnTo(todo.taleId);
    ensureLog(todo);
    render();
    cardEls.get(todo.id)?.scrollIntoView?.({ behavior: "smooth", block: "start" });
  };

  let fold = null;
  if (foldable) {
    fold = el("button", { className: "ghost desk-fold", textContent: "×", title: alice.reseal });
    fold.setAttribute("aria-label", alice.reseal);
    fold.onclick = () => {
      unsealed.delete(letterKey(letter));
      render();
    };
  }

  item.append(...[
    el("div", { className: "desk-head" },
      el("span", { className: "name", textContent: todo.name ?? "session" }),
      roleBadge(todo),
      el("span", { className: "cwd mono", textContent: prettyCwd(todo.cwd), title: todo.cwd ?? "" }),
      el("span", { className: "desk-end" }, wait, show, fold)),
    taleOf(todo) ? el("div", { className: "desk-tale", textContent: taleOf(todo).name }) : null,
    el("div", { className: "desk-task", textContent: todo.title ?? "" }),
  ].filter(Boolean));

  const briefing = renderBriefing(todo);
  if (briefing) item.append(briefing);

  if (kind === "permission") {
    item.append(renderPermission(todo, "desk"));
  } else if (kind === "question") {
    item.append(el("div", { className: "field-label", textContent: alice.deskAsks }));
    item.append(renderQuestions(todo, "desk"));
  } else {
    // Only Alice's summary here, to keep the desk short: its own words are
    // on the card, one click away.
    if (!briefing) item.append(el("div", { className: "sub", textContent: alice.deskTurnBack }));
    const { box, send } = replyBox(todo, "desk");
    const noted = el("button", { className: "ghost", textContent: alice.noted });
    noted.onclick = () => api(`/api/todos/${todo.id}/ack`, { turn: todo.lastTurn.id });
    item.append(el("div", { className: "row" }, box));
    item.append(el("div", { className: "row" }, send, noted));
  }
  return item;
}

/**
 * Which letters are laid out in full; the rest wait in their envelopes. Kept
 * by request, not session, so the next thing a session asks arrives sealed.
 * Another is only laid out for you once the desk is bare: an answer never
 * slides a different command under a cursor already on its way to a button.
 */
const unsealed = new Set();
const letterKey = ({ todo, kind }) => (kind === "turn" ? `turn:${todo.lastTurn.id}` : `req:${todo.pending.id}`);

/**
 * Lay a session's letter out, beneath any already open. Alice does this when
 * she asks aloud: she never reads the command itself, so it must be in sight.
 */
export function layOut(todoId) {
  const item = deskItems([...todos.values()].filter((t) => !t.closedAt)).find((x) => x.todo.id === todoId);
  if (!item || unsealed.has(letterKey(item))) return;
  unsealed.add(letterKey(item));
  render();
}

/** A letter not opened yet: who it's from and what about, and nothing to answer. */
function renderEnvelope(item) {
  const { todo, kind, since } = item;
  const wait = el("span", { className: "envelope-wait", textContent: alice.waitingFor(Date.now() - since) });
  waitEls.push({ node: wait, since });
  const envelope = el("button", { className: "envelope", title: alice.unseal },
    el("span", { className: "envelope-name", textContent: todo.name ?? "session" }),
    el("span", { className: "envelope-about", textContent: alice.envelope[kind]?.(todo.pending?.toolName) ?? "" }),
    wait);
  envelope.dataset.draft = `envelope:${letterKey(item)}`; // keeps the keyboard's place
  draftEls.set(envelope.dataset.draft, envelope);
  envelope.onclick = () => layOut(todo.id);
  return envelope;
}

function renderDesk(open) {
  waitEls = [];
  const items = deskItems(open);
  const onDesk = (onDeskIds = new Set(items.map((x) => x.todo.id)));

  const byKey = new Map(items.map((x) => [letterKey(x), x]));
  for (const k of unsealed) if (!byKey.has(k)) unsealed.delete(k);
  if (!unsealed.size && items.length) unsealed.add(letterKey(items[0]));
  const letters = [...unsealed].map((k) => byKey.get(k));
  const sealed = items.filter((x) => !unsealed.has(letterKey(x)));
  laidOutIds = new Set(letters.map((x) => x.todo.id));

  const names = (list) => list.map((t) => t.name ?? "session").join(", ");
  const busy = open.filter((t) => t.status === "working");
  const resting = open.filter((t) => t.status === "idle" && t.kind === "owned" && !onDesk.has(t.id));
  const terminal = open.filter((t) => t.kind === "external" && t.status === "needs-you");

  const lines = [items.length ? alice.deskWaiting(items.length) : alice.deskClear];
  if (items.length) {
    if (busy.length) lines.push(alice.deskBusy(names(busy)));
    if (resting.length) lines.push(alice.deskResting(names(resting)));
  } else if (busy.length || resting.length) {
    // With no post there's no desk, only a line from her: counts will do.
    lines.push(`${alice.taleTally({ working: busy.length, resting: resting.length })}.`);
  }
  if (terminal.length) lines.push(alice.deskTerminal(terminal.length));

  $desk.replaceChildren(...[
    el("div", { className: "desk-say" }, lines.join(" ")),
    ...letters.map((x) => renderDeskItem(x, letters.length > 1)),
    sealed.length ? el("div", { className: "desk-post" }, sealed.map(renderEnvelope)) : null,
  ].filter(Boolean));
  $desk.classList.toggle("has-items", items.length > 0);
}

setInterval(() => {
  for (const { node, since } of waitEls) node.textContent = alice.waitingFor(Date.now() - since);
}, 30_000);

/* ----------------------------------------------------------------- tales */

/**
 * The tale lying open, if one is: one at a time, so the page stays short.
 * Which one is kept in this browser, like the widths.
 */
const TALE_KEY = "wonderland.openTale";
let openTale = null;
try {
  openTale = localStorage.getItem(TALE_KEY) || null;
} catch {
  // no storage: all shut
}
function turnTo(id) {
  openTale = id;
  try {
    localStorage.setItem(TALE_KEY, id ?? "");
  } catch {
    // not remembered, then
  }
}
/** Whether the sessions in no tale that aren't running are laid out too. */
let quietShown = false;
/** Tales whose ended sessions are laid out too. */
const endedShown = new Set();

/**
 * A cover for each tale. From its id, so a tale keeps its colour, except that
 * one already taken goes to the next free while there is one.
 */
const COVERS = 6;
function coversOf(list) {
  const taken = new Set();
  return new Map(list.map((t) => {
    let n = [...t.id].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) >>> 0, 0) % COVERS;
    for (let i = 0; i < COVERS && taken.has(n); i++) n = (n + 1) % COVERS;
    taken.add(n);
    return [t.id, n];
  }));
}

/** A tale, shut: its cover, with a ribbon if something's going on inside. */
function renderBook(tale, cover) {
  const cast = castOf(tale, todos.values());
  const n = tally(cast);
  const asking = cast.filter((t) => !t.closedAt && urgency(t) === 0).length;
  const ribbon = asking ? "asking" : n.working ? "working" : null;
  const isOpen = openTale === tale.id;
  const book = el("button", { className: `book cover-${cover}${isOpen ? " open" : ""}`, title: tale.goal || tale.name },
    ribbon ? el("span", { className: `ribbon ${ribbon}` }) : null,
    el("span", { className: "book-name", textContent: tale.name }),
    el("span", {
      className: "book-doing",
      textContent: asking ? alice.bookAsking(asking) : cast.length ? alice.taleTally(n) : alice.taleEmpty,
    }));
  book.setAttribute("aria-expanded", String(isOpen));
  book.dataset.draft = `book:${tale.id}`; // keeps the keyboard's place, as a tile does
  draftEls.set(book.dataset.draft, book);
  book.onclick = () => {
    turnTo(isOpen ? null : tale.id);
    render();
  };
  return book;
}

/** The shelf, and beneath it whichever tale is open. */
function renderTales() {
  const list = [...tales.values()];
  // With no shelf yet, making the first one is a button up top.
  $taleBtn.hidden = list.length > 0;
  if (!list.length) return $tales.replaceChildren();
  const covers = coversOf(list);
  const fresh = el("button", { className: "ghost", textContent: alice.bookNew });
  fresh.onclick = () => openTaleDialog(todos.values());
  const open = tales.get(openTale);
  $tales.replaceChildren(...[
    el("div", { className: "group-label shelf-label" }, alice.shelf, fresh),
    el("div", { className: "shelf" }, list.map((t) => renderBook(t, covers.get(t.id)))),
    open ? renderTale(open, covers.get(open.id)) : null,
  ].filter(Boolean));
}

/**
 * What the narrator has proposed, by tale: { busy } while it chooses, then
 * { to, say } — `to` a session, with the message in a draft box so it can be
 * changed, or null when all it has is something to say to you.
 */
const proposals = new Map();
const askKey = (id) => `tale:${id}:ask`;
const messageKey = (id) => `tale:${id}:message`;

/**
 * The story as a manuscript page: the narrator's own headings (server/
 * narrator.js) are notes in the margin. A line without one carries on from
 * the line above, and a story with none at all is just its words.
 */
function renderFolio(text) {
  const parts = [];
  for (const line of text.split("\n").map((l) => l.trim()).filter(Boolean)) {
    const [, note, rest] = /^(Done|Settled|At odds|Next):\s*(.*)$/i.exec(line) ?? [];
    if (note) parts.push({ note, text: rest });
    else if (parts.length) parts.at(-1).text += `${parts.at(-1).text ? "\n" : ""}${line}`;
    else parts.push({ note: null, text: line });
  }
  const noted = parts.some((p) => p.note);
  return el("div", { className: `folio${noted ? " noted" : ""}` }, parts.map((p) =>
    el("div", { className: `folio-line${/^next$/i.test(p.note ?? "") ? " next" : ""}` },
      noted ? el("span", { className: "folio-note", textContent: p.note ?? "" }) : null,
      el("div", { className: "folio-text", textContent: p.text }))));
}

/** The story so far. */
function renderStory(tale) {
  const box = el("div", { className: "story" });
  const s = tale.story;
  const reading = s?.status === "reading";
  const again = el("button", { className: "ghost story-again", textContent: alice.storyAgain, disabled: reading });
  again.onclick = () => api(`/api/tales/${tale.id}/story`, {});
  box.append(el("div", { className: "story-head" },
    el("span", { className: "field-label", textContent: alice.story }),
    el("span", { className: "story-when", textContent: reading ? alice.storyReading : s?.at ? ago(Date.now() - s.at) : "" }),
    again));
  if (s?.status === "failed") box.append(el("div", { className: "sub", textContent: alice.storyFailed, title: s.error ?? "" }));
  // Plain text, never markup: it's drawn from what the sessions read.
  if (s?.text) {
    box.append(renderFolio(s.text),
      el("div", { className: "briefing-caveat", textContent: alice.storyCaveat }));
  } else if (!reading && s?.status !== "failed") {
    box.append(el("div", { className: "sub", textContent: alice.storyNone }));
  }
  return box;
}

/** A box for telling the narrator what you want, then what it would send. */
function renderAsk(tale, cast) {
  const box = el("div", { className: "ask" });
  const p = proposals.get(tale.id);
  const askable = cast.filter((t) => t.kind === "owned" && !t.closedAt);
  if (p && !p.busy && p.to) {
    // Sent only from here, by you, to whom you see and in the words you see.
    const who = el("select", { className: "ask-who" },
      ...askable.map((t) => el("option", { value: t.id, textContent: t.role ? `${t.name} (${t.role})` : t.name, selected: t.id === p.to })));
    who.onchange = () => { p.to = who.value; };
    const message = draftBox("textarea", messageKey(tale.id), { rows: 4 });
    const send = el("button", { className: "primary", textContent: alice.askSend });
    send.onclick = async () => {
      const text = message.value.trim();
      const to = todos.get(p.to);
      if (!text || !to) return;
      send.disabled = true;
      const { ok } = await api(`/api/todos/${to.id}/message`, { text });
      if (ok) {
        log(to.id, "user", text);
        proposals.delete(tale.id);
        drafts.delete(askKey(tale.id));
        drafts.delete(messageKey(tale.id));
        toast(alice.askSent(to.name ?? "session"));
      }
      render();
    };
    const drop = el("button", { className: "ghost", textContent: alice.askDrop });
    drop.onclick = () => {
      proposals.delete(tale.id);
      drafts.delete(messageKey(tale.id));
      render();
    };
    box.append(el("div", { className: "proposal" },
      el("div", { className: "ask-to" }, el("span", { textContent: alice.askTo }), who),
      message, el("div", { className: "row" }, send, drop)));
    return box;
  }

  if (p?.say) box.append(el("div", { className: "briefing" }, el("div", { className: "briefing-text", textContent: p.say })));
  if (!askable.length) return box;
  const want = draftBox("textarea", askKey(tale.id), { rows: 2, placeholder: alice.askPlaceholder });
  const go = el("button", { textContent: p?.busy ? alice.askThinking : alice.askGo, disabled: Boolean(p?.busy) });
  go.onclick = async () => {
    const text = want.value.trim();
    if (!text || proposals.get(tale.id)?.busy) return;
    proposals.set(tale.id, { busy: true });
    render();
    const { ok, data } = await api(`/api/tales/${tale.id}/ask`, { text });
    if (!ok) proposals.delete(tale.id);
    else if (data.to) {
      proposals.set(tale.id, { to: data.to });
      drafts.set(messageKey(tale.id), data.message);
    } else proposals.set(tale.id, { to: null, say: data.message });
    render();
  };
  want.onkeydown = (e) => {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) go.onclick();
  };
  box.append(want, el("div", { className: "row" }, go));
  return box;
}

/** One tale, open: the story, its cards, and the narrator to tell things to. */
function renderTale(tale, cover) {
  const cast = castOf(tale, todos.values());
  const n = tally(cast);
  const box = el("section", { className: `tale cover-${cover}` });

  const shut = el("button", { className: "tale-shut", textContent: "×", title: alice.taleShut });
  shut.setAttribute("aria-label", alice.taleShut);
  shut.onclick = () => {
    turnTo(null);
    render();
  };
  box.append(el("div", { className: "tale-head" },
    el("span", { className: "tale-name", textContent: tale.name }),
    el("span", { className: "tale-tally", textContent: cast.length ? alice.taleTally(n) : alice.taleEmpty }),
    shut));
  if (tale.goal) box.append(el("div", { className: "tale-goal", textContent: tale.goal }));

  // The ended are a line you can open, unless there's nobody else to show.
  const over = (t) => Boolean(t.closedAt) || (DEAD.includes(t.status) && t.status !== "interrupted");
  const ended = cast.filter(over);
  const about = cast.filter((t) => !over(t));
  const showEnded = !about.length || endedShown.has(tale.id) || ended.some((t) => t.id === openId);
  const hands = el("div", { className: "tale-cast" });
  if (about.length) hands.append(renderHand(about));
  if (about.length && ended.length) {
    const more = el("button", { className: "ghost ended-line", textContent: `${showEnded ? "▾" : "▸"} ${alice.taleTally({ ended: ended.length })}` });
    more.setAttribute("aria-expanded", String(showEnded));
    more.onclick = () => {
      if (showEnded) {
        endedShown.delete(tale.id);
        if (ended.some((t) => t.id === openId)) openId = null;
      } else endedShown.add(tale.id);
      render();
    };
    hands.append(more);
  }
  if (ended.length && showEnded) hands.append(renderHand(ended));

  const told = narrator.on && cast.length;
  box.append(el("div", { className: "pages" },
    told ? renderStory(tale) : null, cast.length ? hands : null, told ? renderAsk(tale, cast) : null));

  const change = el("button", { className: "ghost", textContent: alice.taleEdit });
  change.onclick = () => openTaleDialog(todos.values(), tale);
  let gather = null;
  if (cast.some(needsFetching)) {
    gather = el("button", { textContent: alice.taleGather, title: alice.taleGatherHint });
    gather.onclick = async () => {
      gather.disabled = true;
      const { ok, data } = await api(`/api/tales/${tale.id}/gather`, {});
      if (ok) toast(alice.taleGathered(data));
      gather.disabled = false;
    };
  }
  const end = confirmButton({
    label: alice.taleEnd,
    confirmLabel: alice.forgetConfirm,
    className: "ghost-danger",
    warn: alice.taleEndWarn,
    run: async () => {
      const { ok } = await api(`/api/tales/${tale.id}/end`, {});
      if (ok) toast(alice.taleEnded);
    },
  });
  box.append(el("div", { className: "row tale-tools" }, gather, change, end));
  return box;
}

/** A card that's been put away: down the rabbit-hole, or in its tale. */
function renderClosed(t) {
  const head = el("div", { className: "card-head" },
    el("span", { className: "name", textContent: t.name ?? "session" }),
    roleBadge(t),
    el("span", { className: `badge ${t.status}`, textContent: t.status }),
    el("span", { className: "cwd mono", textContent: prettyCwd(t.cwd), title: t.cwd ?? "" }));
  head.onclick = () => toggleCard(t);
  const row = el("div", { className: `card ${t.status}` }, head,
    t.title ? el("div", { className: "sub", textContent: t.title }) : null);
  const b = el("button", { className: "ghost", textContent: alice.reopen });
  b.onclick = async () => { await api(`/api/todos/${t.id}/reopen`, {}); toast(alice.reopened); };
  // Everything here has ended, except a card closed back when Close only
  // hid it: that one may still be running, and keeps its way to stop.
  const alive = !DEAD.includes(t.status);
  row.append(el("div", { className: "row" }, b, alive ? stopButton(t) : null, forgetButton(t)));
  return row;
}

/* ---------------------------------------------------------------- render */

function render() {
  const focus = captureFocus();
  draftEls = new Map();
  cardEls = new Map();

  const open = [...todos.values()].filter((t) => !t.closedAt);
  // A card in a tale is drawn there, and only there.
  const loose = open.filter((t) => !taleOf(t));

  $queue.replaceChildren();

  // Nothing at all to oversee, and the empty queue below says so already.
  if (open.length) {
    renderDesk(open);
    $desk.hidden = false;
  } else {
    onDeskIds = new Set();
    laidOutIds = new Set();
    $desk.replaceChildren();
    $desk.hidden = true;
    if (!tales.size) $queue.append(el("div", { className: "empty", textContent: alice.empty }));
  }
  // After the desk, which decides which cards leave their briefing to it.
  renderTales();

  // Whoever needs you first; each one's suit says how it's doing.
  if (loose.length) {
    if (tales.size) $queue.append(el("div", { className: "group-label" }, alice.groupLoose));
    // The ones nothing is running are a line you can open; one that went
    // wrong isn't among them, since you'd want to see that.
    const quiet = loose.filter((t) => ["interrupted", "gone", "stopped"].includes(t.status));
    const about = loose.filter((t) => !quiet.includes(t));
    const showQuiet = quietShown || quiet.some((t) => t.id === openId);
    if (about.length) $queue.append(renderHand(about.sort((a, b) => urgency(a) - urgency(b))));
    if (quiet.length) {
      const more = el("button", { className: "ghost quiet-line", textContent: `${showQuiet ? "▾" : "▸"} ${alice.quietOnes(quiet.length)}` });
      more.setAttribute("aria-expanded", String(showQuiet));
      more.onclick = () => {
        quietShown = !showQuiet;
        if (showQuiet && quiet.some((t) => t.id === openId)) openId = null;
        render();
      };
      $queue.append(more);
      if (showQuiet) $queue.append(renderHand(quiet));
    }
  }

  const closed = [...todos.values()].filter((t) => t.closedAt && !taleOf(t));
  $archiveSummary.textContent = `${alice.groupArchive} (${closed.length})`;
  $archive.replaceChildren();
  if (!closed.length) {
    $archive.append(el("div", { className: "empty empty-archive", textContent: alice.emptyArchive }));
  } else {
    $archive.append(
      el("div", { className: "row archive-tools" },
        confirmButton({
          label: alice.emptyHole,
          confirmLabel: alice.forgetConfirm,
          className: "danger ghost-danger",
          warn: alice.transcriptKept,
          run: async () => {
            const { ok, data } = await api("/api/archive/empty", {});
            if (ok) toast(alice.emptied(data.removed));
          },
        })
      )
    );
  }
  if (closed.length) $archive.append(renderHand(closed));

  restoreFocus(focus);
}

/* ------------------------------------------------------------------ wire */

/**
 * One event from the SSE stream. Returns whether the Court needs redrawing:
 * a log line only shows on its open card, and with several sessions talking
 * at once, redrawing for each line would make the desk's buttons shift under
 * your cursor for nothing.
 */
export function ingest(ev) {
  if (ev.type === "hello") {
    for (const t of ev.todos) todos.set(t.id, t);
    // Afresh: one ended while the page was away is gone.
    tales.clear();
    narrator.on = Boolean(ev.narrator);
    for (const t of ev.tales ?? []) tales.set(t.id, t);
  } else if (ev.type === "tale") {
    // One you've just made is what you want to see.
    if (!tales.has(ev.tale.id)) turnTo(ev.tale.id);
    tales.set(ev.tale.id, ev.tale);
  } else if (ev.type === "tale-removed") {
    tales.delete(ev.id);
    proposals.delete(ev.id);
    if (openTale === ev.id) turnTo(null);
  } else if (ev.type === "todo") {
    todos.set(ev.todo.id, ev.todo);
  } else if (ev.type === "removed") {
    todos.delete(ev.id);
    logs.delete(ev.id);
    logFetched.delete(ev.id);
    if (openId === ev.id) openId = null;
  } else {
    const entry = logEntry(ev);
    if (!entry) return false;
    log(ev.todoId, entry.who, entry.text, entry.md, entry.label);
    return ev.todoId === openId;
  }
  return true;
}

export { render };
