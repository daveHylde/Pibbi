# Tool schema

The complete programmatic surface of `ask_user_question`: what the model sends, what
validation rejects, what comes back, and the event other extensions can listen to.

## Parameters

```ts
ask_user_question({
  questions: [
    {
      question: string,            // full body, one paragraph per idea, split by "\n\n"
      header: string,              // tab chip: `Q<n>` (Q1, Q2 …), never a title
      options: [
        {
          label: string,           // the option the user selects
          description: string,     // what the choice means / its trade-off
          preview?: string,        // markdown boxed under the option's description
        },
        // … 2-4 options total
      ],
      multiSelect?: boolean,       // default false
    },
    // … 1-12 questions total
  ],
  id?: string                      // the question's mail id (`q17`): `withdraw q<n>` closes only the card carrying it
})
```

### Limits

| Field | Constraint | Enforced by |
| --- | --- | --- |
| `questions` | 1-12 entries | TypeBox schema + `validateQuestionnaire` |
| `questions[].options` | 2-4 entries | TypeBox schema (both bounds) + `validateQuestionnaire` (minimum only) |
| `options[].preview` | single-select questions only | tool description (multi-select tabs render checkbox rows) |

`header` and `label` have no length limit; the card wraps them.

### Reserved option labels

Authoring any of `"Other"`, `"Type something."`, or `"Next"` as an option label is
rejected with `reserved_label`. The last two are the runtime sentinel rows the dialog
appends itself; `"Other"` is reserved because models are conditioned to reach for it.
Reservation is unconditional — a single-select question rejects `"Next"` even though
that row is never appended there.

## Validation errors

Every rejection returns `cancelled: true`, an empty `answers` array, and an `error`
code. The `content[0].text` string is written for the model, not for a log.

| `error` | Cause |
| --- | --- |
| `no_questions` | `questions` was empty |
| `too_many_questions` | more than 4 questions in one call |
| `duplicate_question` | two questions with identical text |
| `empty_options` | a question carried fewer than 2 options |
| `reserved_label` | an option used a reserved label |
| `duplicate_option_label` | two options in one question share a label |
| `no_ui` | the run has no UI (`ctx.hasUI === false`) |
| `no_custom_ui` | the host cannot render custom UI and exposes no `select`/`input` dialogs |
| `session_load_failed` | the dialog module failed to import (dependencies changed on disk mid-session) |
| `stale_module_cache` | the loader cached a broken module after an earlier failed import; needs a Pi restart |

`reserved_label` short-circuits before `duplicate_option_label`.

## Result

```ts
{
  content: [{ type: "text", text: string }], // envelope prose, or the closed-card message
  details: {
    answers: Array<{
      questionIndex: number,
      question: string,
      kind: "option" | "custom" | "multi",
      answer: string | null,       // option label, custom text, or null
      selected?: string[],         // chosen labels, multi-select only; can accompany answer
      notes?: string,              // free-text note, when you wrote one
      preview?: string,            // echoed back when the chosen option carried a preview
    }>,
    cancelled: boolean,
    globalNote?: string,          // Submit-tab note; present even when cancelled is true
    unanswered?: number[],        // indexes of questions left blank on a partial submit
    withdrawn?: { by: string, reason: string, mail?: string }, // the card was withdrawn
    error?: QuestionnaireError,    // one of the codes above
  }
}
```

### Envelope text

On success the text reads `User has answered your questions: "<question>"="<answer>". …
You can now continue with the user's answers in mind.` A chosen option's `preview` is
appended as `selected preview: <markdown>`, a per-question note as `user notes: <text>`,
and the Submit tab's global note as a trailing `global note: <text>` segment. A global
note alone still yields the answered envelope — it counts as an answer even when every
question is blank.

Cancelling, and any result with neither answer segments nor a global note, both collapse
to the single string `The card was closed without an answer. This is neither a yes nor a no:
record no decision, and do nothing that needed the answer.` so the model sees one canonical
signal. Partial submission is allowed: the questions left blank are named in an
`unanswered: "<question>", …` segment after the answers (before any global note), and their
indexes are in `details.unanswered`. Both are absent when every question is answered.
A cancelled result reads as that string in text; its note, if any, survives only
in `details.globalNote`. A withdrawn card is the exception: its result is cancelled with no
answers and no note, its text says who withdrew the question and why and that the user did
not answer (neither a yes nor a no), and `details.withdrawn` holds both.

## Terminal program status

Questionnaires request `blocked` program status with kind `question` through
`ctx.ui.custom()`: supported for inline questionnaires on Pi 1.5.0+ and overlay fallbacks
on Pi 1.5.1+. Pi manages the OSC 7501 record and its cleanup. Overlay status remains blocked
while an unanswered questionnaire is hidden or covered by another overlay; closing one
questionnaire does not clear another pending question's status. The fixed message,
`Waiting for your answer` (translated as `status.blocked`), keeps question and answer text out of
the terminal status record.

Older Pi versions still render questionnaires but ignore unsupported `blocked` metadata.
`rpiv:ask-user:blocked` remains available for status integrations on all presentation paths.
Beside it, `herdr:blocked` (`{ active, label }`, the same translated message) brackets the same
wait, because Herdr's Pi integration reads only that event, not OSC 7501.
Progress reporting is not exposed by Pi's `blocked` option.

## Event contract

Everything here imports from the `/events` subpath.

### Outbound

`rpiv:ask-user:prompt` carries the questionnaire, emitted after validation passes and
before the dialog is shown:

```ts
import { ASK_USER_PROMPT_EVENT, type AskUserPromptEventPayload } from "@juicesharp/rpiv-ask-user-question/events";

pi.events.on(ASK_USER_PROMPT_EVENT, (payload: AskUserPromptEventPayload) => {
  // payload.toolCallId — names this questionnaire on the events below
  // payload.questions[].{ question, header, multiSelect, options[] }
  // payload.questions[].options[].{ label, description, hasPreview }
});
```

Preview *content* is deliberately not shipped in the payload — only `hasPreview: boolean` —
so listeners forwarding the event across a process or network boundary stay cheap.

`rpiv:ask-user:blocked` brackets the wait for input: `{ active: true, toolCallId }` before the
dialog opens, `{ active: false, toolCallId }` in a `finally` when it closes for any reason, so
a listener can tell blocked-on-human apart from working. Several questionnaires can be open
at once (Pi runs tool calls in parallel), so match `active: false` to its prompt by
`toolCallId` — that is also how a remote mirror learns a question was answered elsewhere.

### Inbound

`rpiv:ask-user:answer` answers or cancels one open questionnaire without synthesizing
keystrokes — for programs driving Pi from outside: a pane supervisor, a phone or web
bridge, a test harness. Name the questionnaire by the `toolCallId` from its prompt event:

```ts
import {
  ASK_USER_ANSWER_EVENT,
  ASK_USER_ANSWER_RESULT_EVENT,
  ASK_USER_PROMPT_EVENT,
  type AskUserAnswerResultEventPayload,
  type AskUserPromptEventPayload,
} from "@juicesharp/rpiv-ask-user-question/events";

pi.events.on(ASK_USER_PROMPT_EVENT, ({ toolCallId }: AskUserPromptEventPayload) => {
  pi.events.emit(ASK_USER_ANSWER_EVENT, {
    toolCallId,
    requestId: "r1", // optional, echoed on the verdict
    answers: [
      { questionIndex: 0, optionIndexes: [1] },                 // single-select: one index…
      { questionIndex: 1, text: "something else" },             // …or custom text
      { questionIndex: 2, optionIndexes: [0, 2], text: "and" }, // multi-select: either or both
    ],
    globalNote: "optional, like the Submit tab's note",
  });
  // or close it unanswered, as Esc does: { toolCallId, cancel: true }
});

pi.events.on(ASK_USER_ANSWER_RESULT_EVENT, (v: AskUserAnswerResultEventPayload) => {
  // { ok, code?, reason?, requestId?, toolCallId? }
});
```

Indexes are 0-based into the prompt's `questions` and each question's `options`. Per-question
`notes` are accepted too; notes are trimmed and dropped when blank, as in the dialog.

A withdrawal names the card by the question `id` it was opened with, and needs no
`toolCallId`: `{ id: "q17", withdrawn: { by, reason, mail? } }` (`mail`: the whole message
when it says more, added to the result). The verdict carries the closed card's `toolCallId`.
The id `all` closes one open card,
with any id or none, per event: emit it until the verdict refuses it.
Pibbi's `nilsson-inbox` sends it for a `withdraw q<n>: <reason>` mail, and `all` for a
`withdraw all:` one.

- **When:** from the moment the prompt event is emitted — answering straight from the
  prompt listener works, and no dialog is shown — until the questionnaire closes.
- **First answer wins**, typed in the terminal or sent here. A later one is refused.
- **All or nothing.** Every question must be answered once, indexes in range and distinct,
  custom text not blank. Otherwise nothing is applied and the dialog stays open — a partly
  applied answer would reach the model indistinguishable from one the user gave. Unknown
  fields are ignored.
- **One verdict per attempt** on `rpiv:ask-user:answer-result`. Branch on `code`; `reason`
  is for logs and its wording may change:

| `code` | Meaning |
|---|---|
| `not_found` | No open questionnaire has that `toolCallId` or question `id` — never opened, or already answered or closed. |
| `invalid_payload` | A field is missing or has the wrong type. |
| `invalid_answer` | Well-formed, but does not fit the questions: a question unanswered or answered twice, an index out of range or repeated, blank text, two options or option plus text on single-select. |
| `unsupported_host` | An RPC/ACP host shows the questions in its own dialogs ([Hosts and runtime behavior](./hosts.md)); those cannot be answered from here. |

The bus is per session: questions asked inside a `/lanes` workflow child run on that child's
own bus, so an emitter on the parent session's bus cannot see or answer them.

### Stability

Stability policy for the `rpiv:*` namespace: channel names are immutable, payload changes
are append-only and always optional, payloads stay JSON-safe, and any breaking change ships
as a new channel (e.g. `rpiv:ask-user:prompt.v2`) rather than a version field.
