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

Each session is a small playing card whose suit says how it's doing: a heart
needs you, a diamond is busy, a club is resting, and a spade isn't running.
Click one to open it. Sessions that aren't running and aren't in a tale are
tucked into one line beneath the others. Widen the panel (drag its left edge,
or use the « button) to put Alice's desk and the cards side by side.

You can rename any card, and Claude uses the same name for the session (in a
terminal tab, type `/rename` there instead). To pause Claude mid-task, use **That will do**. To end
a session, use **Off with its head!**. Ended sessions go **down the
rabbit-hole**, from where they can be brought back with their history intact.

### Tales: sessions that belong together

When several sessions work on one thing (one experiments, another checks its
results), **Group into a tale** keeps them together. Give the tale a name, say
what it's about, and give each session a part if you like. A session can be in
one tale at a time.

Tales stand on a shelf as books. A red ribbon means someone inside needs you, a
blue one that they're at work. Click a book to open it.

Tales are saved, so after restarting your computer they're where you left
them, including the sessions that have ended. **Bring everyone back** makes
those ready to carry on; none of them starts until you send it a message. It
takes in sessions from closed terminal tabs, but leaves any that are still open
somewhere else.

Sessions in a tale know its goal and who else is in it, so you can tell one
"ask the verifier to check this". What they say to each other shows in both
conversations. A session has to be running to get a message, so after a restart
say something to each one first. These messages don't wait for your approval,
but whatever a session does because of one still does.

Each tale has a **narrator**. It keeps *the story so far*: what's been done and
settled, where the sessions disagree, and what's next. It's retold when one of
them finishes or needs you, and a session that joins late is given it too. Tell
the narrator what you want done, and it picks the session to ask and writes the
message. You can change either, and nothing goes until you send it. It uses the
same small model as Alice's summaries, so check anything that matters.

Ending a tale only removes the grouping. Claude deletes old conversations after
30 days unless you set `cleanupPeriodDays` in `~/.claude/settings.json`, and a
deleted one can't be brought back.

### Alice's desk

At the top of the Court is a desk with everything waiting on you: approvals,
questions, and finished tasks. The oldest is laid out to answer, and the rest
are sealed envelopes you click to open. Each letter comes with a two-sentence
summary from Alice of what the session has been doing and what it wants, plus
any concern she noticed, and you can answer it where it lies. With nothing
waiting, the desk is put away and Alice just says so in a line.

Alice informs but never decides. She won't call a request safe, and the exact
command is always shown beneath her summary. That's what you're approving.

### Alice, aloud

The speaker button at the top right lets Alice speak up when a session is
waiting on you. She says who it is, then reads her summary. She never reads the
command itself, but its letter opens on the desk so you can. She goes quiet if
you answer first. It's off by default,
since anyone nearby can hear her.

Her voice is [Kokoro](https://huggingface.co/hexgrad/Kokoro-82M), an open
speech model that runs on your computer, so nothing she says is sent anywhere.
The first time you turn her on, it downloads the model (about 330 MB) into
`data/models`. Until it's ready, or if it can't load, she uses one of your
browser's built-in voices. On Linux, that needs `speech-dispatcher` and
`espeak-ng`, and Chrome started with `--enable-speech-dispatcher`.

The microphone button lets her hear your answer. After she asks whether a
session may do something, she listens for a few seconds: a short "yes" or "no"
answers it, just like the buttons, and she tells you what she heard. The words
are worked out on your computer too, by
[Moonshine](https://huggingface.co/UsefulSensors/moonshine-base) (a 60 MB
download the first time).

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
        "command": "/Users/kunhwi.ko/Documents/personal/ai/wonderland/hooks/wonderland-notify.sh",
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
| `WONDERLAND_NARRATOR` | on | `off` leaves tales without a narrator |
| `WONDERLAND_BRIEF_MODEL` | Haiku | which model writes the summaries and narrates |
| `WONDERLAND_VOICE` | `kokoro` | `browser` uses only the browser's voices |
| `WONDERLAND_KOKORO_VOICE` | `bf_isabella:0.7,bf_lily:0.3` | which Kokoro voice, or a blend of them |
| `WONDERLAND_KOKORO_LIFT` | `1.12` | how much younger she sounds (`1` to `1.5`) |
| `WONDERLAND_EARS` | on | `off` stops her listening for answers |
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
