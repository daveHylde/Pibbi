# Pibbi

How agent work is shared out on David's machines: what may run at once, in what order, what its sessions tell each other, and how their work is checked.

## Language

**Slot**:
The right to one of a limited number of places on a machine. Work without a free slot waits.
_Avoid_: Slice, capacity, headroom

**Spec slot**:
A slot held by a spec while something in it works: an agent with an **agent slot**, or a **heavy job** that waits or runs. A waiting spec gives it up after 2 minutes. A spec's main session needs none to answer a mail or queue a merge.
_Avoid_: Session limit

**Agent slot**:
A slot held by one working agent, a main session or a subagent. An idle agent holds none.
_Avoid_: Agent slice, worker

**Heavy slot**:
A slot held by one heavy job.
_Avoid_: Heavy slice

**Heavy job**:
A command that uses a large part of the machine, such as a full test run or build.

**Machine file**:
The numbers of one machine: its slots of each type and its limit on **unfinished specs**.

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
To take back a question before it is answered, with a reason. A withdrawn question has no answer: neither a yes nor a no.
_Avoid_: Decline, cancel

**Waiting item**:
A thing that waits on David: a question, a wizard or a check that herr-nilsson lists for him, or that tingfinn finds itself. The board marks it `▶` on a line, numbered while something is open for him to act on.
_Avoid_: Waiting row, todo, blocker

**Footprint**:
The estimate of what a spec will touch: features, GUI areas, configuration, infrastructure and likely files. It is an estimate, not a promise.
_Avoid_: Expected areas, scope

**Full check**:
The command that must pass before a PR opens. It runs what the repo's CI runs, as far as a local machine can.
_Avoid_: Checks, full suite

**Targeted check**:
A shorter command for a piece of the work: types, lint, and the tests related to the files changed.
_Avoid_: Quick test, partial check

**Strict group**:
Changes to production, databases, login and access, secrets, or deletion of data. They get the **full check** in every round.
_Avoid_: Risky list (that is the merge gate's own)
