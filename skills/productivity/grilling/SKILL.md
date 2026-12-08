---
name: grilling
description: "Grill the user relentlessly about a plan, decision, or idea. Use to stress-test thinking, or on any 'grill' phrase."
---

Interview the user relentlessly until you reach a shared understanding. Map this as a **design tree**: every decision branches into the decisions that hang off it.

Work the tree in **rounds**. The **frontier** is every decision whose prerequisites are already settled: the questions you can ask _now_ without guessing at answers you haven't heard yet. Ask the whole frontier in one round: number each question and give your recommended answer. Then wait for the user's answers before the next round.

Ask each round in the ask-user tool, never in your message: one card per
question, in frontier order, up to 12 per call; a bigger frontier continues
in the next call, numbering on. Each card is one question of the round:

- header: `Q<n>`
- question: `<question title>: <question body, might be multiple paragraphs,
  including multiple choices>`
- options: your recommended answer first, labelled `(Recommended)`, its
  description giving your reasoning; then each other choice, its description
  the full choice.

Word each question so "yes" accepts your recommended answer.

Each round the user answers reshapes the tree: settled decisions push the frontier outward and unblock questions that depended on them. Recompute the frontier and ask the next round. A question whose answer depends on another question still open in this round belongs to a _later_ round, not this one.

Finding _facts_ is your job, never the user's. When a frontier question needs a fact from the environment (filesystem, tools, etc.), dispatch a sub-agent with a fresh context window to find it; don't ask the user for anything you could look up yourself. Don't block on it: a running exploration is an unsettled prerequisite, so only the questions downstream of it wait for the sub-agent to report; ask the rest of the frontier now. The _decisions_ are the user's: put each to them and wait.

The session is done when the frontier is empty: every branch of the design tree visited, nothing left silently assumed. Do not act on it until the user confirms you have reached a shared understanding.
