# ADR 0005: heartbeat rations renewals, and land refuses a branch behind main

- Status: proposed (2026-12-15)
- Amends: ADR 0001, "Consequences", the bullet on the push budget; ADR 0002, "The contract" (a
  refusal reason) and "The claim lifecycle" (when `heartbeat` writes)
- Evidence: release checklist step 12, run 2026-12-15 with bmad-lanes 1.0.1 on
  chhudson/lanes-todo, findings F8, F9 and F4. That repository is private, so the numbers this ADR
  rests on are repeated below.

## Context

Step 12 ran two Claude Code lanes, each with the `lanes` plugin, on a real BMAD 7.2.1 project.
Nothing in the contract broke. Three things it allows went wrong or went unsaid.

ADR 0001 budgets claims, renewals and code pushes against GitHub's recommended maximum of 6 pushes a
minute per repository, and says renewals run every 10 minutes or more. GitHub's "Repository limits"
page still gives that figure (checked 2026-12-15), beside 15 git read operations a second. Nothing
enforces the 10 minutes: `heartbeat` pushes a claim commit every time it is called on a held claim,
and only the plugin's hook keeps a timer. Ticket 1's agent claim, held from 00:11:18 to 00:41:18,
was written 20 times: one claim, 18 renewals and the landing. Matched to the second against lane a's
transcripts, 13 renewals came from the lead agent, which read the `bmad-build-auto` rule "at the
start of each step, run `.lanes/lanes heartbeat`" as "before most commands"; 2 came from a subagent
of the build; 3 came from the hook, 10 minutes apart as designed. Four fell within 61 seconds, from
00:31:25 to 00:32:26. Ticket 2, a person's 8-hour claim, was renewed 4 times in 15 minutes. The hook
alone would have renewed ticket 1 three times.

Rewording the rule would not have been enough. The lead agent, its subagents, the hook and a person
each follow their own instructions, and none of them sees the others' calls. Only the command sees
every call.

Ticket 2's pull request merged at about 00:35. At 00:41 lane a ran `land` on a branch cut from the
old main; `land` pushed it and opened pull request #3, whose gate failed on `up-to-date` alone. Lane
a reported the pull request as up for review and said nothing about main. An unattended build ends
there. `land` already fetches main before it pushes, to check the claim against the remote, so it
holds what it needs to see this.

`lanes ready` lists blocked tickets without what they wait on. `tickets.py next` reports that as
`waiting_on`, written the way the plan writes `after`: a ticket in the same epic by its bare id. On
lanes-todo, a standalone epic, those ids are the refs. In an initiative they are not: in the
suite's plan, story 1.2 waits on `[1]`, and the ticket it means is `1.1` everywhere else in the
contract (`tickets.py next` at BMAD 7.2.1, run on the suite's fixture).

## Decision

### heartbeat renews only when the claim needs it

`heartbeat` checks the claim against the remote as before, then writes a renewal only when the claim
has less than two-thirds of its lease left. The lease is the one the call would set: `--ttl` when
given, else the claim's own. For an agent's 30-minute claim that is at most one renewal every 10
minutes, ADR 0001's budget; for a person's 8 hours, one every 2 hours 40 minutes. A call that finds
the claim fresher than that writes nothing and returns the claim as it stands.

Its output gains `renewed`: true when the call wrote a renewal, false when it left the claim alone.
`heartbeat` on a `landing` claim already wrote nothing, since that claim does not lapse; it now says
`renewed: false`.

What a caller can rely on: after `heartbeat` exits 0 on a held claim, the claim runs for at least
two-thirds of the asked lease. `heartbeat` never shortens a claim. A `--ttl` longer than what is
left renews at once, so a person can still lengthen their claim.

A call that writes nothing still fetches, which is how it reports `lost`. Fetches count against
GitHub's 15 reads a second, not its 6 pushes a minute.

`lanes events` keeps recording what was written, so a renewal that was not written is not an event,
and the log counts pushes. A 30-minute agent claim shows at most three renewals.

`claim` on a ticket the lane already holds still renews at once. It is an explicit request, and it
can change `--human` and the lease.

### The rules and the hook follow

- `bmad-build-auto`'s persistent fact says to run `heartbeat` at least every 10 minutes while
  working, for example at the start of a step, and not before every command. AGENTS.md's Lanes
  section already says "at least every 10 minutes".
- The activation checks of `bmad-build-auto` and `bmad-build` keep calling `heartbeat`. Finding F8
  proposed reading the claim there instead of renewing it. With rationing, `heartbeat` is that read
  whenever the claim is fresh, as it is right after `/lanes:claim`, and it renews only a claim a
  third of the way through its lease, which a build about to start needs anyway.
- The plugin's renewal hook keeps asking every 10 minutes, and asks again after 5 when `heartbeat`
  answers `renewed: false`. Another caller may have renewed just before the hook asked, so a hook
  that waited a full 10 minutes after a skipped renewal could leave 20 minutes between renewals.
  With the shorter wait, renewals are at most 15 minutes apart while the session uses tools, and the
  claim keeps at least 15 minutes. A reply without `renewed`, from a project still pinned to 1.0.1,
  keeps the 10 minutes, so that project's pushes do not double.
- The session-start hook says the claim was renewed only when `renewed` is true.

### land refuses a branch that is behind main

Before it pushes, `land` runs the gate's `up-to-date` check: the lane's HEAD must contain origin/main
as `land` has just fetched it. If it does not, `land` refuses with a new reason, `behind` (exit 3).
Nothing is pushed, no pull request is opened or changed, and the claim stays as it was. The message
names the fix that applies: merge origin/main into the branch, rerun the tests and land again; or,
when origin's copy of the branch already contains main because the owner pressed GitHub's "Update
branch", pull it with `--ff-only` first.

The `bmad-build-auto` rule's `on_complete` acts on `behind`: it merges origin/main, resolves any
conflict as part of the story, reruns the tests, commits and lands again. If the conflict or a
failing test is beyond it, it reports that and leaves the claim held. The `bmad-build` rule and
`/lanes:land` tell the person what `land` said.

The gate stays the control. Main can move between `land` and the gate's run, and the gate still
fails that branch. This only saves a red run and a round trip through the owner.

### ready says what a blocked ticket waits on

Each ticket in `ready.blocked` gains `waiting_on`: BMAD's `waiting_on`, each ticket in it named by
the ref the contract uses everywhere else, so that a reader can find it in `ready` and `lanes claim`
accepts it. A bare id is looked up within the ticket's own epic among the rows `tickets.py next`
returned, by their `epic`, `id` and `ref` fields. Refs into other epics, and the epic folders BMAD
lists for an epic gate, pass through, as does an id with no row to match. The list is empty when
BMAD blocks a ticket for another reason, such as a recorded blocker. `lanes` copies no rule of
BMAD's: it matches fields of BMAD's own output.

### The contract stays version 1

All three changes are additions: a field on `heartbeat`, a refusal reason on `land`, a field on
blocked tickets. A consumer written for 1.0 reads every output it read before, and exit 3 still
means "refused, nothing changed" whatever the reason. `CONTRACT_VERSION` stays 1, and the
conformance suite requires the new fields from every provider.

## Consequences

- At most one renewal per claim per third of its lease, however many callers ask. Four agent lanes
  renewing at that rate push 0.4 times a minute between them.
- A project pinned to 1.0.1 keeps renewing on every call until `npx bmad-lanes@1.0.2 update` moves
  its `.lanes/lanes`, whatever version of the plugin its lanes run.
- An agent that still calls `heartbeat` before every command now costs a fetch per call and no
  push.
- A test that renews straight after claiming now sees `renewed: false`. Tests whose subject is the
  renewal itself wait a third of a short lease first, or pass a longer `--ttl`. The suite's agent
  stand-in renews every 500 ms on a 3-second lease, so it writes about once a second.
- `land` refuses where 1.0.1 pushed. A lane that wants a pull request up for early review while main
  moves must merge main first.

## Alternatives considered

| Alternative | Outcome |
|---|---|
| ration in the rules alone | rejected: step 12's extra renewals came from callers following their own instructions |
| a fixed interval, such as 5 minutes since the last write | rejected: a person's 8-hour claim would still renew every 5 minutes; a fraction of the lease scales with it |
| a third of the lease measured from the record's `at` | the same for an unchanged lease; measuring what is left also handles a longer `--ttl` |
| a read-only verb, or `heartbeat --check`, for the activation checks | rejected: a rationed `heartbeat` is that read whenever the claim is fresh |
| a `renew_after` time in `heartbeat`'s output, for the hook to schedule by | rejected: one more field to save the hook at most one extra fetch every 5 minutes |
| the hook asking every 5 minutes regardless | rejected: against a project pinned to 1.0.1 it doubles the pushes |
| `land` pushes anyway and reports `behind: true` | rejected: the gate still runs red, and the owner still sees a failing pull request |
| `land` merges or rebases main itself | rejected: a merge can conflict and needs the tests rerun, which is the lane's work; a rebase needs a force push of a branch under review |
| `waiting_on` exactly as `tickets.py` prints it | rejected: in an initiative a bare id names no ticket of the contract's, and `lanes claim 1` fails |
| contract version 2 | rejected: every change is an addition that older consumers can ignore |
