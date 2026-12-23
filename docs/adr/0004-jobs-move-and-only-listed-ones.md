# A waiting job moves to the other machine, not a session, and only a listed one

David has two machines, and one often waits for room while the other idles. A heavy job that waits now runs on the other machine, and its session stays where it is. A job takes a commit of the working tree with it and brings back output, an exit code and a few result files, so nothing of the session has to move. Only jobs on a list move, because a moved command runs where nobody watches it and its changes to the checkout are thrown away: a command that fixes, deploys or migrates would do harm or seem to work and change nothing.

## Considered Options

- **Start or move sessions on the other machine.** A session holds a transcript, a checkout, credentials and open mail, and would have to stay in step with both machines. The time is spent in the jobs.
- **Move every heavy job except listed ones.** A forgotten entry then runs a command that must not move. A forgotten entry on a list of allowed ones only means the job waits.
- **A shared filesystem.** Tests read many small files and would be slow over the network, and both machines would see half-written work.

## Consequences

- A new kind of job waits until it is added to `scripts/away-jobs.ts`.
- A job whose connection is lost runs again here. That is safe because listed jobs change nothing outside their checkout.
