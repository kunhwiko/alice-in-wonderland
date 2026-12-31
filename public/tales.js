// Tales, on the page: which there are, who's in them, how they're doing, and
// the dialog for making or changing one. The Court draws them (court.js),
// since what's in a tale is its cards.
import { alice } from "/alice.js";
import { el, toast, api, DEAD } from "/ui.js";

export const tales = new Map();
/** Whether tales have a narrator at all (WONDERLAND_NARRATOR). */
export const narrator = { on: false };

/** The tale a session is in, if it's in one. */
export const taleOf = (todo) => (todo.taleId ? tales.get(todo.taleId) ?? null : null);

/** Who's in it: those still about first, then the ended; each in the order they began. */
export function castOf(tale, todos) {
  return [...todos]
    .filter((t) => t.taleId === tale.id)
    .sort((a, b) => Boolean(a.closedAt) - Boolean(b.closedAt) || (a.createdAt ?? 0) - (b.createdAt ?? 0));
}

/** Has it ended, so that it would have to be fetched before it could carry on? */
export const needsFetching = (t) => Boolean(t.closedAt) || (t.kind === "external" && DEAD.includes(t.status));

/** How many are waiting on you, working, resting, paused and ended. */
export function tally(cast) {
  const n = { waiting: 0, working: 0, resting: 0, paused: 0, ended: 0 };
  for (const t of cast) {
    if (!t.closedAt && t.status === "interrupted") n.paused++;
    else if (t.closedAt || DEAD.includes(t.status)) n.ended++;
    else if (t.status === "needs-you") n.waiting++;
    else if (t.status === "working") n.working++;
    else n.resting++;
  }
  return n;
}

/* ------------------------------------------------------------ the dialog */

const $dialog = document.getElementById("tale-dialog");
const $form = document.getElementById("tale-form");
const $cast = document.getElementById("tale-cast");
let editing = null; // the tale being changed, or null for a new one
let rows = []; // { id, box, role }

document.getElementById("tale-name-label").textContent = alice.taleName;
document.getElementById("tale-goal-label").textContent = alice.taleGoal;
document.getElementById("tale-cast-label").textContent = alice.taleCast;
document.getElementById("tale-save").textContent = alice.taleSave;
document.getElementById("tale-dismiss").onclick = () => $dialog.close();

/**
 * Drawn once, when it opens, and left alone until it's closed: unlike the
 * Court it isn't rebuilt on every event, so nothing you've ticked is lost.
 */
export function openTaleDialog(todos, tale = null) {
  editing = tale;
  document.getElementById("tale-title").textContent = tale ? alice.taleEditTitle : alice.taleNew;
  $form.taleName.value = tale?.name ?? "";
  $form.taleGoal.value = tale?.goal ?? "";
  // Those in it, then those about, then those down the rabbit-hole; newest first.
  const rank = (t) => (tale && t.taleId === tale.id ? 0 : t.closedAt ? 2 : 1);
  const list = [...todos].sort((a, b) => rank(a) - rank(b) || (b.createdAt ?? 0) - (a.createdAt ?? 0));
  rows = [];
  $cast.replaceChildren(...list.map((t) => {
    const mine = Boolean(tale) && t.taleId === tale.id;
    const other = mine ? null : taleOf(t);
    const name = t.name ?? "session";
    const box = el("input", { type: "checkbox", checked: mine });
    const role = el("input", {
      className: "tale-role", value: mine ? t.role ?? "" : "", placeholder: alice.talePart,
      title: alice.talePartFor(name), maxLength: 40,
    });
    // Giving it a part puts it in the tale.
    role.oninput = () => { if (role.value.trim()) box.checked = true; };
    rows.push({ id: t.id, box, role });
    return el("div", { className: "tale-pick" },
      el("label", {}, box,
        el("span", { className: "tale-pick-name", textContent: name, title: t.cwd ?? "" }),
        el("span", { className: "tale-pick-note", textContent: other ? alice.taleMoves(other.name) : t.closedAt ? "ended" : t.status })),
      role);
  }));
  if (!list.length) $cast.replaceChildren(el("p", { className: "sub", textContent: alice.taleNobody }));
  $dialog.showModal();
}

$form.onsubmit = async (e) => {
  // Closed only once it's saved, so a refusal doesn't cost you what you typed.
  e?.preventDefault?.();
  const name = $form.taleName.value.trim();
  if (!name) return;
  const members = rows.filter((r) => r.box.checked).map((r) => ({ id: r.id, role: r.role.value.trim() }));
  const { ok } = await api(editing ? `/api/tales/${editing.id}` : "/api/tales", {
    name, goal: $form.taleGoal.value.trim(), members,
  });
  if (!ok) return;
  $dialog.close();
  toast(editing ? alice.taleChanged : alice.taleBegun(name));
};
