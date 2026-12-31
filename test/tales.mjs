// tales.js: sessions grouped into tales, and brought back together — but
// never one that something else has open.
import { createTales, taleNote, storyNote } from "../server/tales.js";

const fail = (msg) => { console.error(`FAIL: tales — ${msg}`); process.exit(1); };
const same = (got, want, msg) => {
  if (JSON.stringify(got) !== JSON.stringify(want)) fail(`${msg}: got ${JSON.stringify(got)}, not ${JSON.stringify(want)}`);
};

/** A store that keeps nothing on disk: the real one writes to data/. */
function setup(todos, { live = [], held = [], gone = [] } = {}) {
  let list = [];
  let n = 0;
  const events = [];
  const store = {
    all: () => todos,
    get: (id) => todos.find((t) => t.id === id) ?? null,
    update: (id, patch) => Object.assign(store.get(id), patch),
    tales: () => list,
    tale: (id) => list.find((t) => t.id === id) ?? null,
    newTale: (f) => ({ id: `tale${++n}`, ...f }),
    saveTale: (t) => { list = [...list.filter((x) => x.id !== t.id), t]; },
    removeTale: (id) => { list = list.filter((t) => t.id !== id); },
  };
  const tales = createTales({
    store, broadcast: (e) => events.push(e),
    isLive: (id) => live.includes(id),
    held: async () => held && new Set(held),
    onDisk: (sid) => !gone.includes(sid),
  });
  return { store, tales, events };
}
const card = (id, extra = {}) => ({ id, sessionId: `s-${id}`, kind: "owned", status: "idle", closedAt: null, ...extra });

// --- making, changing and ending one ---------------------------------------
{
  const { store, tales, events } = setup([card("a"), card("b"), card("c")]);
  const r = tales.create({ name: "  gp3   volumes ", goal: "is it safe?", members: [{ id: "a", role: " experimenter " }, { id: "b" }] });
  if (!r.ok || r.tale.name !== "gp3 volumes") fail(`wasn't made, or its name wasn't tidied: ${JSON.stringify(r)}`);
  const id = r.tale.id;
  same([store.get("a").taleId, store.get("a").role, store.get("b").role], [id, "experimenter", null], "who's in it");
  if (events[0].type !== "tale") fail("a card said it was in a tale before the page had heard of the tale");
  if (events.some((e) => e.todo?.id === "c")) fail("a card that isn't in it was touched");

  tales.edit(id, { name: "gp3", members: [{ id: "b", role: "verifier" }] });
  same([store.get("a").taleId, store.get("a").role], [null, null], "one taken out");
  same([store.tale(id).name, store.get("b").role], ["gp3", "verifier"], "the change");

  // One tale each: joining another leaves the first.
  const other = tales.create({ name: "another", members: [{ id: "b" }] }).tale.id;
  same([store.get("b").taleId, store.get("b").role], [other, null], "one moved to another tale");

  tales.end(other);
  same([store.tale(other), store.get("b").taleId, store.get("b").status], [null, null, "idle"], "ending it left its session alone");
}

// --- refusals change nothing ------------------------------------------------
{
  const { store, tales, events } = setup([card("a")]);
  const bad = [{}, { name: "  " }, { name: "x".repeat(81) }, { name: "x", goal: "x".repeat(301) }, { name: "x", members: "a" },
    { name: "x", members: [{ id: "a" }, { id: "nobody" }] }, { name: "x", members: [{ id: "a", role: "x".repeat(41) }] }];
  for (const b of bad) if (tales.create(b).ok) fail(`took ${JSON.stringify(b).slice(0, 60)}`);
  if (tales.edit("nope", { name: "x" }).ok || tales.end("nope").ok || (await tales.gather("nope")).ok) fail("acted on a tale that isn't there");
  if (store.tales().length || events.length || store.get("a").taleId) fail("a refusal still changed something");
}

// --- bringing everyone back -------------------------------------------------
{
  const put = { closedAt: 1 };
  const { store, tales } = setup([
    card("running"),
    card("stopped", { status: "stopped", ...put }),
    card("tumbled", { status: "interrupted" }),
    card("tabgone", { kind: "external", status: "gone" }),
    card("tabopen", { kind: "external", status: "idle" }),
    // Put away as gone, then resumed by hand in a terminal: the card's own
    // status says it's free, and it isn't.
    card("reopened", { kind: "external", status: "gone", ...put }),
    card("ownedheld", { status: "stopped", ...put }),
    card("nodisk", { kind: "external", status: "gone" }),
    card("outsider", { kind: "external", status: "gone" }),
  ], { live: ["running"], held: ["s-running", "s-tabopen", "s-reopened", "s-ownedheld"], gone: ["s-nodisk"] });
  const ids = store.all().map((t) => t.id).filter((id) => id !== "outsider");
  const { tale } = tales.create({ name: "all", members: ids.map((id) => ({ id })) });
  const r = await tales.gather(tale.id);
  same([r.ready, r.elsewhere, r.lost, r.unsure], [4, 3, 1, 0], "the count");
  const is = (id) => { const t = store.get(id); return [t.kind, t.status, Boolean(t.closedAt)]; };
  same(is("stopped"), ["owned", "idle", false], "one that was stopped");
  same(is("tumbled"), ["owned", "interrupted", false], "one lost in a restart");
  same(is("tabgone"), ["owned", "idle", false], "one whose tab has closed");
  same(is("tabopen"), ["external", "idle", false], "one still in its tab");
  if (store.get("reopened").kind !== "external") fail("took over a session a terminal has open");
  same(is("ownedheld"), ["owned", "stopped", true], "an owned one open elsewhere");
  same(is("nodisk"), ["external", "gone", false], "one with no conversation left");
  same(is("outsider"), ["external", "gone", false], "one that isn't in the tale");
}

// If what's running can't be told, nobody is taken over.
{
  const { store, tales } = setup([card("a", { kind: "external", status: "gone" })], { held: null });
  const { tale } = tales.create({ name: "t", members: [{ id: "a" }] });
  const r = await tales.gather(tale.id);
  if (r.unsure !== 1 || r.ready || store.get("a").kind !== "external") fail("took one over without knowing whether it was open");
}

// --- what a session is told --------------------------------------------------
{
  const { store, tales } = setup([card("a", { name: "trial" }), card("b", { name: "check" }), card("c", { name: "old" }),
    card("d", { name: "tab", kind: "external" }), card("z", { name: "stranger" })]);
  const about = { store, isLive: (id) => id !== "c" };
  if (taleNote(store.get("a"), about) !== null) fail("a session in no tale was told of one");
  tales.create({ name: "gp3", goal: "is it safe?", members: [{ id: "a", role: "experimenter" }, { id: "b", role: "verifier" }, { id: "c" }, { id: "d" }] });
  const note = taleNote(store.get("a"), about);
  for (const want of ["gp3", "is it safe?", "part: experimenter", '"check", the verifier: running', '"old": not running', '"tab": in a terminal']) {
    if (!note.includes(want)) fail(`the note doesn't say ${want}:\n${note}`);
  }
  if (storyNote({}) !== "" || !storyNote({ story: { text: "It broke." } }).includes("It broke.")) fail("the story isn't passed on");
  if (note.includes("stranger")) fail("told of a session that isn't in the tale");
}

console.log("PASS: tales — grouped, one tale each, ended without touching sessions, never takes one that's open elsewhere");
