# Issue tracker: GitHub

Issues and specs for this repo are GitHub issues. Use the `gh` CLI.

## Priority

Priority is the single-select field `Priority` (`Urgent`, `High`, `Medium`, `Low`; unset means unranked) of Pibbi's board: a private user project, `daveHylde` number 2, linked to this repo. It is a project field, not an issue field, so `field.priority:` search does not work. Order by Priority, then oldest first. Priority is the user's call: set it only when asked.

- **Add a new issue to the board**: `gh project item-add 2 --owner daveHylde --url <issue-url>`.
- **Read** an issue's Priority (empty output: unset, or not on the board):

  ```sh
  gh api graphql -F n=<number> -f query='query($n:Int!){repository(owner:"daveHylde",name:"Pibbi"){issue(number:$n){projectItems(first:10){nodes{project{number} fieldValueByName(name:"Priority"){... on ProjectV2ItemFieldSingleSelectValue{name}}}}}}}' --jq '.data.repository.issue.projectItems.nodes[] | select(.project.number == 2) | .fieldValueByName.name // empty'
  ```

- **List a level**: `gh project item-list 2 --owner daveHylde --limit 500 --query 'priority:High is:open'`.
- **Set**: `gh project item-edit --id <item-id> --project-id <project-id> --field-id <field-id> --single-select-option-id <option-id>`. The item id comes from `gh project item-add 2 --owner daveHylde --url <issue-url> --format json`, the project id from `gh project view 2 --owner daveHylde --format json`, the field and option ids from `gh project field-list 2 --owner daveHylde --format json`.
