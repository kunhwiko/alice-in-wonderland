// narrator.js: keeps a tale's story, and proposes who to ask — never sends.
import { createNarrator, readChoice, material } from "../server/narrator.js";

const fail = (msg) => { console.error(`FAIL: narrator — ${msg}`); process.exit(1); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const card = (id, extra = {}) => ({ id, name: `n-${id}`, sessionId: `s-${id}`, kind: "owned", status: "working", taleId: "T", closedAt: null, title: "t", ...extra });
function setup(todos, run, extra = {}) {
  let tales = [{ id: "T", name: "gp3", goal: "safe?", ...extra }];
  const store = {
    all: () => todos, tales: () => tales, tale: (id) => tales.find((t) => t.id === id) ?? null,
    saveTale: (t) => { tales = tales.map((x) => (x.id === t.id ? t : x)); },
    end: () => { tales = []; },
  };
  const calls = [];
  const narrator = createNarrator({
    store, broadcast() {}, enabled: true, settle: 10,
    read: (t) => [{ kind: "message", role: "user", text: `said-to-${t.id}` }, { kind: "peer", from: "someone", text: "PEER-WORDS" }],
    run: async (o) => { calls.push(o); return run(o, calls.length); },
  });
  narrator.prime();
  return { store, narrator, calls };
}

// --- the story: retold once for a clump of changes, and from the last one ---
{
  const a = card("a"), b = card("b"), other = card("z", { taleId: null });
  const { store, narrator, calls } = setup([a, b, other], (_, n) => `story ${n}`);
  a.lastText = "chatter"; narrator.notice(a); // still working
  other.status = "idle"; narrator.notice(other); // not in it
  await sleep(30);
  if (calls.length) fail("told the story when nothing had come of anything");
  a.status = "idle"; narrator.notice(a);
  b.status = "needs-you"; narrator.notice(b);
  await sleep(40);
  if (calls.length !== 1) fail(`two sessions finishing together made ${calls.length} tellings`);
  if (store.tale("T").story.text !== "story 1" || store.tale("T").story.status !== "ready") fail("the story wasn't kept");
  for (const want of ["said-to-a", "said-to-b", "gp3", "safe?"]) if (!calls[0].prompt.includes(want)) fail(`it wasn't given ${want}`);
  if (calls[0].prompt.includes("said-to-z")) fail("it read a session that isn't in the tale");
  if (/\[owner\] PEER-WORDS/.test(calls[0].prompt)) fail("another session's words were passed off as yours");
  other.taleId = "T"; narrator.notice(other);
  await sleep(40);
  if (calls.length !== 2 || !calls[1].prompt.includes("story 1")) fail("one joining didn't retell it, building on the last");
}

// --- moving on mid-telling means another; failing keeps the last one --------
{
  const a = card("a");
  let n = 0;
  const { store, narrator, calls } = setup([a], async () => {
    n++;
    if (n === 1) { await sleep(30); return "old"; }
    throw new Error("no model");
  });
  const first = narrator.tell("T");
  narrator.tell("T");
  await first;
  if (calls.length !== 1) fail("two tellings ran at once");
  await sleep(40);
  const s = store.tale("T").story;
  if (calls.length !== 2 || s.status !== "failed" || s.text !== "old") fail(`a failed telling should leave the last one up: ${JSON.stringify(s)}`);
}

// --- ended while it was being told: stays ended -----------------------------
{
  const { store, narrator } = setup([card("a")], async () => { store.end(); return "late"; });
  await narrator.tell("T");
  if (store.tales().length) fail("a telling brought an ended tale back");
}

// --- one cut off by a restart isn't still going -----------------------------
{
  const { store } = setup([card("a")], () => "", { story: { status: "reading", text: "kept" } });
  if (store.tale("T").story.status !== "ready") fail("a telling cut off by a restart still says it's reading");
}

// --- asking: a proposal, checked, and nothing else --------------------------
{
  const a = card("a"), tab = card("tab", { kind: "external", status: "idle" }), put = card("put", { closedAt: 1 });
  let say = '```json\n{"to":"n-a","message":" Check it. "}\n```';
  const { narrator, calls } = setup([a, tab, put], () => say);
  const r = await narrator.ask("T", "check it");
  if (!r.ok || r.to !== "a" || r.message !== "Check it.") fail(`the proposal came out as ${JSON.stringify(r)}`);
  const can = calls[0].prompt.split("<can-be-asked>")[1].split("</can-be-asked>")[0];
  if (!can.includes("n-a") || can.includes("n-tab") || can.includes("n-put")) fail(`offered one that can't be written to: ${can}`);
  say = '{"to":null,"message":"Which one?"}';
  const q = await narrator.ask("T", "do the thing");
  if (!q.ok || q.to !== null || q.message !== "Which one?") fail("it couldn't ask you something back");
  for (const bad of ['{"to":"n-tab","message":"x"}', '{"to":"nobody","message":"x"}', "I think n-a", '{"to":"n-a"}', ""]) {
    say = bad;
    if ((await narrator.ask("T", "x")).ok) fail(`took ${JSON.stringify(bad)} for an answer`);
  }
  if ((await narrator.ask("T", "  ")).ok || (await narrator.ask("nope", "x")).ok) fail("asked with nothing to ask, or no tale");
  a.closedAt = 1;
  if ((await narrator.ask("T", "x")).code !== 409) fail("asked when nobody could be written to");
}

console.log("PASS: narrator — retold once per clump, builds on the last, keeps it on failure, proposes but never sends");
