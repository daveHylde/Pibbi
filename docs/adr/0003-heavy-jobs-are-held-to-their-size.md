# Heavy jobs have a size and are held to its cores

A fixed number of equal slots let one job use the whole machine, while others held a slot and used almost nothing. Tests then timed out and ran again. Each heavy job now has a size, a fixed cost in cores and memory taken from its earlier runs, and starts only when that fits the machine's room. While it runs it cannot use more cores than its size, so it takes about as long on a full machine as on a quiet one, and its timeout means something. The price is that it cannot borrow idle cores.

[ADR 0001](0001-slots-decide-not-machine-load.md) still holds: sizes and room are fixed numbers, and CPU load decides nothing. Memory can hold a start back since #780.

## Considered Options

- **Sizes that only decide when a job starts.** Faster on a quiet machine, but one job with a wrong size slows all the others into timeouts.
- **Hold memory too.** Dropped because a job over a memory limit is killed and must run again. Its memory is recorded instead, and its next run gets a larger size.
- **More equal slots, or fewer.** More overload the machine; fewer make a 3-second test wait behind long runs.

## Consequences

- Work in containers and virtual machines is neither measured nor held. Such a command states a smallest size.
- Every job, whatever its size, has one high limit on memory and processes (24 GB, 4,096), so that a runaway job cannot take down the machine. It is far above any real job, so it does not bring back what was rejected above: a job killed because its size was guessed too low.
