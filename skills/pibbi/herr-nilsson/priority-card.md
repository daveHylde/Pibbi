# The daily Priority card

The dispatcher started you (`ask-priorities-<repo>`, tab `ask priorities`) to have the user set the missing Priorities.
Your kickoff names the card file, your inbox command and herr-nilsson. The card file holds `field` (the repo's Priority
field: `id` and `options`, each `id`, `name`, `description`) and `issues` (`number`, `id`, `title`, `parent`).

## 1. Recommend

Read every listed issue (`gh issue view <n>`; many → batched queries or read-only subagents). Skip one that is closed or
has a Priority by now. Give each the value you recommend, one of the field's `options` and no other, or "leave unset",
with a reason of a few words. A sub-issue whose `parent` is listed goes with its parent: a Priority on the parent covers
it, so list it under the parent and set it only if the user picks it on its own.

## 2. Ask

Mail `<mail> send herr-nilsson-<repo> 'from ask-priorities-<repo>: waiting: set <k> Priorities in tab ask priorities'`,
then ask with `ask_user_question`, at most 12 questions of 2-4 options per call, further calls for the rest, so every
listed issue is asked about:

- **One question per recommended value** that has issues. The question says which value and how many. The first option
  is `All <value> (Recommended)`, its preview the list, one line per issue: `#<n> <title>: <reason>`. Then
  `Pick single ones out` and `Leave all unset`. The user may also type exceptions (`all but #3, #7 <value>`).
- **Picked out** → next call, one question per issue of a short group, or multiSelect questions naming up to 4 issues
  each for a long one (the ticked ones get the group's value), then one question per unticked issue: your
  recommendation first, the other values that fit (any can be typed), and `Leave unset`.
- **Issues you recommend leaving unset** are a group too: `Leave all unset (Recommended)`.

"Leave unset" is always a choice. No user present changes nothing: never take a recommendation as his answer.

## 3. Set

Set only what the user picked; every other issue stays unset and is asked again tomorrow. Never clear or change a
Priority an issue already has by now. One issue at a time:

```bash
gh api graphql -f issue=<issue id> -f field=<field id> -f option=<option id> -f query='mutation($issue:ID!,$field:ID!,$option:ID!){setIssueFieldValue(input:{issueId:$issue,issueFields:[{fieldId:$field,singleSelectOptionId:$option}]}){issue{number}}}'
```

A set that fails: retry once, then name it in your report.

## 4. Report and close

Mail `<mail> send herr-nilsson-<repo> 'from ask-priorities-<repo>: done: ask priorities: <the user's answers verbatim>; set <#n value, …>; <k> left unset'`,
then close this tab: `herdr tab close <your tab>`.
