# Pibbi

How agent work is shared out on David's machines: what may run at once, and in what order.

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
