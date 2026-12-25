# Pibbi

How agent work is shared out on David's machines: what may run at once, in what order, what its sessions tell each other, how their work is checked, and where its repositories live.

## Language

**Forge**:
The service a repository lives on, with its issues, pull requests and CI: GitHub or a Gitea. `forge` is also the command that talks to whichever it is.
_Avoid_: Host, provider, platform

**Slot**:
The right to one of a limited number of places on a machine. Work without a free slot waits.
_Avoid_: Slice, capacity, headroom

**Spec slot**:
A slot held by a spec while something in it works: an agent with an **agent slot**, or a **heavy job** that waits or runs. A waiting spec gives it up after 2 minutes. A spec's main session needs none to answer a mail or queue a merge.
_Avoid_: Session limit

**Agent slot**:
A slot held by one working agent, a main session or a subagent. An idle agent holds none.
_Avoid_: Agent slice, worker

**Heavy job**:
A test run, a build or another command that uses much of the machine, however short. It waits until its **size** fits.
_Avoid_: Heavy slot

**Away**:
The other machine a waiting **heavy job** may run on, named in the **machine file**.
_Avoid_: Remote, worker

**Size**:
What a heavy job counts for in cores and memory: S, M, L, XL or XXL. It comes from the job's earlier runs; an unknown job is L.
_Avoid_: Weight, class

**Smallest size**:
The size a command states for itself because part of its work cannot be measured. Its earlier runs may raise it, never lower it.
_Avoid_: Minimum, override

**Largest size**:
The most a command lets its job count for, whatever its earlier runs say. For a job known to be light.
_Avoid_: Maximum, override

**Cap**:
The most processes and memory one command may use. A command that reaches it is stopped, with everything it started.
_Avoid_: Size (what a heavy job is given to start), quota

**Room**:
The cores and memory all heavy jobs of a machine may use together. It is a fixed number, not what happens to be free.
_Avoid_: Capacity, headroom, budget

**Room for S**:
The part of the **room** that only S jobs may use.
_Avoid_: Reserve (a **reserved slot** is something else)

**Machine file**:
The numbers of one machine: its spec and agent slots, its **room** and its limit on **unfinished specs**.

**Unfinished spec**:
A spec that has started and whose pull request is neither merged nor closed, whether it holds a **spec slot** or waits.
_Avoid_: Running spec, active spec

**Order**:
The one calculated sequence of all waiting work, followed for every type of **slot**.
_Avoid_: Plan, queue

**Inherited Priority**:
The highest Priority among an issue's parent and everything the issue blocks. The highest of it and the issue's own counts.

**Next**:
A mark by David or herr-nilsson that puts one item at the front of the **order** until it starts.
_Avoid_: Pin, bump

**Applied**:
That an issue's change has been carried out on a live system, in staging or prod, and recorded. A merged or closed issue is not applied by that.
_Avoid_: Deployed, rolled out

**Runaway command**:
A session's command that fills the temp directory (from 80%) or its session's folder (from 50 GB) and still writes. Its session is warned and it is stopped; the session never is. A session folder of 50 GB or more is warned about also when no command writes in it.
_Avoid_: Rogue process, leak

**Lock**:
A named right to change something alone, such as a live system. One spec holds it until its pull request is merged or closed.
_Avoid_: Reservation, freeze

**Lend**:
What a session does with its **agent slot** when it waits for its subagents: the first of them uses it.

**Reserved slot**:
The **agent slot** that belongs to a herr-nilsson alone, outside the machine's number.

**Instruction**:
A mail from herr-nilsson that tells a session to do, stop or wait with something, with its reason. It may point to what comes first, but never sets it.
_Avoid_: Order (that is the calculated sequence of all waiting work), directive

**Withdraw**:
To take back a question before it is answered, or an instruction, with a reason. A withdrawn question has no answer: neither a yes nor a no. Work closed as not planned withdraws all of its session's questions at once. A withdrawn instruction no longer applies.
_Avoid_: Decline, cancel

**Waiting item**:
A thing that waits on David: a question, a wizard or a check that herr-nilsson lists for him, or that tingfinn finds itself. The board marks it `▶` on a line, numbered while something is open for him to act on.
_Avoid_: Waiting row, todo, blocker

**Quiet hours**:
The daily window, set by the user, in which the board pings only about a production incident. Cards and the board go on as ever.
_Avoid_: Do not disturb, night mode, mute

**Production incident**:
Production is down, losing data or leaking it, or is about to, and the user must act. herr-nilsson marks the waiting item as one, and only such an item pings in quiet hours.
_Avoid_: Incident (the board's: a problem herr-nilsson has not solved after three mails)

**Wizard**:
A plan a session runs by itself, asking the user only for what only they can do or should sign off.

**Go**:
The user's answer that lets the one thing on the card happen now.
_Avoid_: Approval

**Sign-off**:
A Go to a change of production or one that cannot be undone.
_Avoid_: Risky, plan approval

**Footprint**:
The estimate of what a spec will touch: features, GUI areas, configuration, infrastructure and likely files. It is an estimate, not a promise.
_Avoid_: Expected areas, scope

**Session folder**:
A session's own temp folder on disk, its `TMPDIR`, which its commands and subagents use. It records the session and the process that own it.
_Avoid_: Scratch dir, sandbox, temp directory (that is whatever `TMPDIR` names)

**Full check**:
The command that must pass before a PR opens. It runs what the repo's CI runs, as far as a local machine can.
_Avoid_: Checks, full suite

**Targeted check**:
A shorter command for a piece of the work: types, lint, and the tests related to the files changed.
_Avoid_: Quick test, partial check

**Strict group**:
Changes to production, databases, login and access, secrets, or deletion of data. They get the **full check** in every round.
_Avoid_: Risky list (that is the merge gate's own)

**Setup**:
Everything that shapes how agents work: tools, skills, rules, prompts, agent types, extensions, settings, MD files and the workflow.
_Avoid_: Configuration, harness

**Part**:
One item of the **setup**.
_Avoid_: Component, element

**Setup report**:
The counted numbers about the **setup**. No model writes any of it.
_Avoid_: Telemetry review, usage report

**Close reading**:
A model reading one area of the **setup** (workflow, rules and system prompts, MD files, skills, tools or settings) for what numbers cannot show.
_Avoid_: Audit, deep review

**Protected part**:
A **part** that is never suggested for removal because it is little used.
_Avoid_: Essential, pinned
