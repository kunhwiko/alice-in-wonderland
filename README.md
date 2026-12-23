# Wonderland

One place on your own computer for everything waiting on you: Claude Code
sessions that need a decision, Slack conversations that need a reply, and tools
that need signing into. Instead of cycling through terminal tabs and Slack, you
open one page and Alice tells you what needs you.

It's drawn as a small 3D storybook garden with three districts:

- **The Queen's Court**: your Claude Code sessions, shown as card soldiers.
  Those waiting on you stand before the throne.
- **The Tea Party**: Slack messages waiting on your reply, as letters over the
  Mad Hatter's table.
- **The Hall of Doors**: the tools Claude can connect to (open, locked, or
  stuck), and your saved skills.

When something new turns up, Alice walks to that district and lets you know.
Click it, and a panel opens where you deal with it.

## How it fits together

```mermaid
flowchart LR
  you(["You, in the browser"])
  subgraph W["Wonderland (runs on your computer)"]
    court["Queen's Court<br/>Claude sessions"]
    tea["Tea Party<br/>Slack"]
    hallD["Hall of Doors<br/>connected tools"]
    alice["Alice<br/>summaries and alerts"]
  end
  claudeW["Sessions Wonderland runs"]
  claudeT["Sessions in terminal tabs"]
  slack["Slack"]
  tools["Connected tools<br/>(sign-ins)"]

  you <--> court & tea & hallD
  alice -. tells you what's new .-> you
  court <-- "full control:<br/>chat, approve, deny" --> claudeW
  court -- "watch only,<br/>until you take it over" --- claudeT
  tea -- "checks every 5 min" --> slack
  hallD -- "checks every minute" --> tools
```

## Getting started

```bash
npm install
npm start            # opens on http://127.0.0.1:7777
```

To run it in the background, link the command once with
`ln -s "$PWD/bin/wonderland" ~/.local/bin/wonderland`, and then:

```bash
wonderland start | status | open | logs | restart | stop
```

**Never run it with `sudo`.** That breaks your Claude login everywhere else.

## The Queen's Court: Claude sessions

This is the heart of it. A session Wonderland starts (**Shall we begin?**) is
fully run from the page: you chat with it, and whenever Claude wants to run a
command or asks a question, the session pauses and waits for you to approve or
deny it. It will wait as long as it takes.

Sessions you start yourself in a terminal show up too, so nothing is invisible,
but Wonderland can only watch them, because there's no way to reach into a
terminal tab from outside. You can:

- **Move a session to a terminal** if you'd rather work there. Wonderland keeps
  following along.
- **Fork it**, making a copy that carries on separately.
- **Take one in** (**Let me take it**) once its terminal tab is closed.
  Wonderland picks up the same conversation where it left off. From then on it
  answers in Alice's voice and asks before every action, so this only happens
  when you choose it.

You can rename any card. To pause Claude mid-task, use **That will do**. To end
a session, use **Off with its head!**. Ended sessions go **down the
rabbit-hole**, from where they can be brought back with their history intact.

### Alice's desk

At the top of the Court is a single list of everything waiting on you, oldest
first: approvals, questions, and finished tasks. Each comes with a two-sentence
summary from Alice of what the session has been doing and what it wants, plus
any concern she noticed. You can answer each one where it stands.

Alice informs but never decides. She won't call a request safe, and the exact
command is always shown beneath her summary. That's what you're approving.

### Alice, aloud

The speaker button at the top right lets Alice speak up when a session stops to
wait on you: a request to approve, a question, or a terminal session asking.
She says who it is, then reads her summary once she has one. She never reads the
command itself; you read that on screen before deciding. If you answer before
she gets to it, she skips it, and she stops mid-sentence if needed.

It's off by default, since anyone nearby can hear her. The choice is remembered
in your browser. Browsers won't play sound until a page has been clicked, so
after a reload she saves her news until your first click.

She has her own voice: [Kokoro](https://huggingface.co/hexgrad/Kokoro-82M), an
open speech model that Wonderland runs itself, so she sounds the same on every
computer with nothing to set up. The first time you turn her on, the server
downloads the model (about 330 MB, from Hugging Face) into `data/models`. After
that it loads in about a second, whenever a page with her voice on asks for it.
Only the model is downloaded; what she says never leaves your computer. While
the model loads she waits for it, for up to five seconds. If it takes longer,
or can't load at all (no internet on that first run, say), she uses the
browser's own voice instead.

Kokoro's voices are all adults, and Alice is seven. So each line is generated a
little slower, then played back 12% faster. That raises the pitch and makes the
voice sound smaller, while the pace comes back to normal.

Her voice is a blend of two of Kokoro's voices: Isabella 70% and Lily 30%
(`bf_isabella:0.7,bf_lily:0.3`), with that 12% lift. Both can be changed (see
Settings). Pronunciation comes from the first voice in the list (`bf_` is
British, `af_` American); the others change only how she sounds.

The browser voice also only uses voices that run on your computer. Some
browsers offer online voices, such as Chrome's "Google UK English Female",
which send the text elsewhere to be spoken. She never uses those. On Linux
that may mean the browser has no usable voice: install `speech-dispatcher` and
`espeak-ng`, and start Chrome with `--enable-speech-dispatcher` (Firefox needs
no flag). If neither voice is available, the speaker button is greyed out and
its tooltip says why.

Kokoro is an optional dependency, so `npm install` still succeeds where it
can't be installed. It brings `@huggingface/transformers`, which pulls in two
packages Wonderland never uses. `package.json` replaces them with empty
stand-ins (see `stubs/README.md`), and makes sure the `tar` version used is one
with the security fixes.

## The Tea Party: Slack

Every five minutes, Wonderland looks for direct messages whose last word isn't
yours and threads where someone is waiting on you. Alice then reads each one
and sets aside the ones that are just chatter ("thanks!", "approved"). Those
aren't hidden, just tucked into a separate list. **Done with it** clears a
conversation until someone writes again.

Checking Slack doesn't use the AI, so it costs nothing. Only Alice's reading
does, and that's a small, cheap model. It's off by default, because Slack limits
how often it can be checked and that limit is shared with other tools.

## The Hall of Doors: connected tools and skills

Shows which of Claude's connected tools are working, which need you to sign in,
and which are failing. You can sign in or reconnect from the page, and the
sign-in carries over to every session. Your skills are listed too, and your own
can be edited in place.

## Safety

- It only accepts connections from your own computer, because it can approve
  actions on your behalf.
- It refuses requests made by other websites.
- Everything Alice reads is treated as information, never as instructions.
- Nothing is approved without you, except actions you've already allowed in
  your Claude settings (see Known limits).

## Setup: seeing terminal sessions

So that sessions started in a terminal show up, add this to
`~/.claude/settings.json`:

```json
{
  "hooks": {
    "Notification": [
      { "hooks": [ { "type": "command",
        "command": "/Users/kunhwi.ko/code/wonderland/hooks/wonderland-notify.sh",
        "timeout": 5 } ] }
    ]
  }
}
```

It never slows Claude down, even when Wonderland isn't running.

## Settings

| Setting | Default | What it does |
|---|---|---|
| `WONDERLAND_SLACK` | off | `on` turns on the Tea Party |
| `WONDERLAND_SLACK_MCP_URL` | — | required with Slack on: where Slack is reached |
| `WONDERLAND_SLACK_MCP` | `conduit` | the name of that connection |
| `WONDERLAND_SLACK_POLL_MS` | 300000 | how often to check Slack |
| `WONDERLAND_SLACK_DAYS` | 7 | how far back to look |
| `WONDERLAND_SLACK_BOTS` | off | `on` includes messages from bots |
| `WONDERLAND_BRIEFINGS` | on | `off` turns off Alice's summaries |
| `WONDERLAND_VOICE` | `kokoro` | `browser` keeps Alice to the browser's voices, and never loads Kokoro |
| `WONDERLAND_KOKORO_VOICE` | `bf_isabella:0.7,bf_lily:0.3` | which Kokoro voice, or blend of voices: `bf_isabella`, `bf_emma`, `af_heart`, and others, or a blend like `bf_isabella:0.7,af_heart:0.3` |
| `WONDERLAND_KOKORO_LIFT` | `1.12` | how much younger she sounds, from `1` (as recorded) to `1.5`; past about `1.25` she sounds sped up |
| `WONDERLAND_BRIEF_MODEL` | Haiku | which model writes them |
| `WONDERLAND_HALL` | on | `off` stops checking connected tools |
| `WONDERLAND_HALL_POLL_MS` | 60000 | how often to check them |

## Known limits

- **Restarting Wonderland interrupts its sessions.** Conversations survive and
  pick up with your next message, but an action in progress is lost.
- **Actions you've pre-approved in your Claude settings skip Wonderland**, and
  run without appearing on the page.
- **Denying something you explicitly asked Claude to do can confuse it.** It
  may treat the denial as suspicious. Denying something Claude suggested on its
  own works fine.
- A watched session's conversation is only shown from the moment you open the
  page, and empties if you reload.

## Under the hood

For engineers: the server is in `server/` (`sessions.js` is the core) and the
page in `public/`. There's no database and no build step. Wonderland stores only
a little state in `data/`, and Claude's own transcripts stay the record of each
conversation. The code comments explain the design decisions.
