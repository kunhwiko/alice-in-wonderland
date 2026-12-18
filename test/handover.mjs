// The round trip: Wonderland -> terminal -> Wonderland.
//
// Covers the one decision that can corrupt something. A handed-over card whose
// session is missing from `claude agents --json` is ambiguous: either the tab
// has closed (take the session back) or it hasn't opened yet (wait). Getting
// that wrong the wrong way reclaims a session a terminal is about to hold, and
// then Wonderland resumes it underneath them — two processes, one transcript.
//
//   npm test
import { shouldReclaim, adoptionRefusal, HANDOVER_GRACE_MS } from "../server/external.js";

let failures = 0;
function check(label, ok) {
  if (!ok) { console.error(`FAIL: ${label}`); failures++; }
}

const now = 1_000_000_000_000;

// An ordinary external card — a tab someone opened themselves. Wonderland
// never owned it and has no business claiming it.
check("a card that was never handed over is never reclaimed",
  shouldReclaim({ watching: false, seenInTerminal: true, handedOverAt: 0 }, now) === false);
check("watching undefined is not watching",
  shouldReclaim({ status: "gone" }, now) === false);
check("no todo at all is survivable",
  shouldReclaim(null, now) === false);

// The dangerous window: handed over a moment ago, `claude` not yet in the
// agent list. Reclaiming here would undo a handover mid-flight.
check("fresh handover, not yet seen — wait",
  shouldReclaim({ watching: true, seenInTerminal: false, handedOverAt: now - 3_000 }, now) === false);
check("just under the grace period — still wait",
  shouldReclaim({ watching: true, seenInTerminal: false, handedOverAt: now - (HANDOVER_GRACE_MS - 1) }, now) === false);

// Seen in the terminal, now gone from it. That's a closed tab.
check("seen in the terminal and now absent — reclaim",
  shouldReclaim({ watching: true, seenInTerminal: true, handedOverAt: now - 3_000 }, now) === true);
check("seen counts even long afterwards",
  shouldReclaim({ watching: true, seenInTerminal: true, handedOverAt: now - 86_400_000 }, now) === true);

// Never arrived. The tab failed to start, or claude died on launch. Don't
// strand the card as external forever.
check("past the grace period without ever appearing — reclaim",
  shouldReclaim({ watching: true, seenInTerminal: false, handedOverAt: now - (HANDOVER_GRACE_MS + 1) }, now) === true);
check("a missing handedOverAt reads as long ago, not as now",
  shouldReclaim({ watching: true, seenInTerminal: false }, now) === true);

// The other direction: a card Wonderland never started, taken in by hand.
// The failure that matters is the same one — adopting a session a terminal
// still holds, so that the next message lands a second process on it.
const term = (status) => ({ kind: "external", sessionId: "s-1", status });

check("a terminal session still in its tab is refused",
  adoptionRefusal(term("idle")) !== null);
check("so is one that's mid-turn",
  adoptionRefusal(term("working")) !== null);
check("so is one waiting on an answer in its own tab",
  adoptionRefusal(term("needs-you")) !== null);

check("a closed tab can be taken in",
  adoptionRefusal(term("gone")) === null);
check("so can one that was stopped from here",
  adoptionRefusal(term("stopped")) === null);

check("an owned card is already ours",
  adoptionRefusal({ kind: "owned", sessionId: "s-1", status: "interrupted" }) !== null);
check("no session id means nothing to resume",
  adoptionRefusal({ kind: "external", sessionId: null, status: "gone" }) !== null);
check("no todo at all is survivable",
  adoptionRefusal(null) !== null);

if (failures) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("PASS: handover — a card goes out only once the tab is holding it, and comes back only once it isn't");
