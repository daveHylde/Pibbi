# Slots decide what runs, not CPU, memory or AI usage

**Partly superseded.** Spec and agent slots are gone (#786), and a heavy job now starts when its size fits the machine's room, not in one of a fixed number of slots ([ADR 0003](0003-heavy-jobs-are-held-to-their-size.md)). Machine load and AI usage still decide nothing.

New work used to be held back by CPU pressure, free memory, waiting heavy jobs and AI usage. That stopped work on a machine with plenty of room, and the reasons changed from minute to minute. We now let each machine define fixed numbers of spec, agent and heavy slots, and only free slots decide. The gain is in ordering the work well, and David has several accounts, so AI usage says nothing about what may run.

## Considered Options

- **Measure the load and adapt.** This is what we did. It is dropped because a short peak stopped all new work, and nobody could predict when something would start.
- **Slots, with a stop at very low memory.** Dropped to keep one rule. The operating system's limits are the safety net.

## Consequences

- A number that is too high slows the machine down without the scheduler noticing. The remedy is to lower it in the machine file.
