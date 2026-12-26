### Changed

- **Breaking: Nothing starts or restarts sessions by itself (#786).** herr-nilsson, tingfinn, the dispatcher, agent mail,
  the rollout, drain, restart and name guards are gone. The merge train and the ready gate queue and land PRs without
  them: no merge mode, holds, merge order or mail, so check a queued PR yourself. Both refuse a draft, so keep an
  unfinished PR a draft; `merge-later` means nothing. The retro runs only by hand. The warning about and stop of a
  command that fills `/tmp` or its session's folder (#577) are gone too. An implementation session asks you
  directly, and CI is waited for with `ci-watch.sh --wait`. The temp cleaner now lives in `tmp-clean/`. Verified by
  `test/ready-gate.test.ts`, `test/forge-merge-train.test.ts` and `test/ci-watch.test.ts`.
- **Breaking: No agent slots, spec slots or limit on unfinished specs (#786).** Agents and specs no longer wait in line;
  only heavy jobs do. `slots.ts claim`, `release` and `agent` are gone, and the machine file's `spec`, `agent` and
  `unfinishedSpecs` numbers are no longer read. Verified by `test/slots.test.ts`, `test/slot-line.test.ts` and
  `test/work-order.test.ts`.
- **Breaking: No approvals, standing orders or pause (#786).** `approvals.ts`, `slots.ts pause`, `work-order.ts pause`
  and `holds`, and the `approved` and `approvals` fields are gone, and `herr-nilsson/<owner_repo>.orders.md` is no longer
  read. Keep an item back with the `on-hold` label or a blocked-by dependency. Verified by `test/work-order.test.ts`.
