# Mistral Vibe allowance in Pi: ACP bridges

> **Superseded in part.** This is the state on 2026-12-26. Pibbi's `mistral` profile has since been built on the `vibe` provider of `pi-vibe-acp`, against the advice below, which was about the unmodified releases of that day. The findings were not re-checked against later versions.

Research checked 2026-12-26. This follow-up distinguishes Pi's built-in HTTP provider from extensions that launch Mistral's official `vibe-acp` agent.

## Bottom line

- **Native Pi cannot select the Vibe allowance with its built-in Mistral provider.** That provider calls `https://api.mistral.ai` directly with `MISTRAL_API_KEY`; Mistral classifies direct third-party tool/harness calls as API usage.
- **Yes, third-party Pi bridges exist.** They spawn the official `vibe-acp` process and speak Agent Client Protocol (ACP), rather than calling the model HTTP API themselves.
- **Do not set up either current Pi bridge yet.** A read-only audit found model-selectable auto-approval/edit behavior and provider-mode message or tool-result loss risks. Neither has verified Vibe metering.
- **If you want a bridge, the preferred candidate is a patched ANierbeck AskVibe delegation-only fork.** Exact npm 0.5.1 cannot be made ask-only by configuration; no unmodified artifact is approved for a trial.
- **Vibe-allowance metering for a Pi-driven ACP session is not unambiguous from public documentation.** Mistral officially supports Vibe in other ACP clients, while its subscription page says non-Mistral products and third-party harnesses count toward API usage. One bridge author quotes a support email saying `vibe-acp` stays on the Vibe allowance; that email is not independently published here.
- **Do not use a bridge that spoofs Vibe request headers.** The ACP route is materially different from directly calling the API with a forged Vibe user agent or metadata.

## Official evidence

1. [Use Vibe in other IDEs](https://docs.mistral.ai/vibe/code/use-vibe-in-other-ides) says Vibe implements ACP and can run in ACP-compatible clients outside the CLI, VS Code and Vibe Code Web. It names Xcode and JetBrains IDEs and describes pointing a client at `vibe-acp`.
2. [Choose CLI, VS Code, web, or Desktop sessions](https://docs.mistral.ai/vibe/code/choose-cli-vscode-web-sessions) also documents ACP and the ACP registry.
3. [Subscription](https://docs.mistral.ai/admin/billing-usage/subscriptions) says: “Usage made through non-Mistral products, such as third-party coding tools and harnesses, counts toward the API monthly usage.”
4. [API keys and profiles](https://docs.mistral.ai/vibe/code/cli/api-keys-profiles) describes separate Vibe and API allowances and says Vibe Code uses the Vibe allowance first. It does not expressly classify every third-party ACP client.
5. The installed Pi documentation has no ACP provider implementation. Pi's custom-provider API can register an extension provider, which is what the bridges' provider modes use; AskVibe-style delegation instead exposes a tool.

The official pages therefore establish that the ACP route exists, but not a definitive Pi-specific billing exception.

## Public projects found

| Project | What it does | Metering evidence and caveat |
| --- | --- | --- |
| [`huaxel/pi-vibe-acp`](https://github.com/huaxel/pi-vibe-acp) | Pi provider models plus a Vibe delegation tool; spawns `vibe-acp`; npm package `@juanbenjumea/pi-vibe-acp` | [metering notes](https://github.com/huaxel/pi-vibe-acp/blob/main/docs/metering.md) quotes a 2026-11-25 support email saying an ACP session served by `vibe-acp` remains on Vibe allowance regardless of editor. This is a third-party quotation, not an official published rule. |
| [`ANierbeck/pi-mistral-bridge`](https://github.com/ANierbeck/pi-mistral-bridge) | Pi-native provider mode and AskVibe delegation; spawns `vibe-acp`; npm package `@anierbeck/pi-mistral-bridge` | Its README claims Vibe metering. Its own [ADR-0002](https://github.com/ANierbeck/pi-mistral-bridge/blob/main/docs/adr/0002-provider-mode-pi-owns-the-agent-loop.md) records an accepted risk that provider mode with Vibe's built-in tools disabled may be treated differently; AskVibe delegation is described as the unambiguous mode. |
| [`sirmacik/pi-acp-harness`](https://github.com/sirmacik/pi-acp-harness) | General Pi ACP orchestration for Vibe and other agents; delegation/worker model rather than a normal Pi model provider | Uses each agent's own CLI sign-in. It does not by itself prove which allowance Mistral assigns to a Pi-launched session. |
| [`PVLPM/opencode-vibe-agent`](https://github.com/PVLPM/opencode-vibe-agent) | OpenCode, not Pi; official `vibe-acp` over ACP | Useful independent evidence that the same bridge pattern exists elsewhere, not evidence about Pi compatibility. |
| [`dumbzombies/mistral-vibe-pi`](https://github.com/dumbzombies/mistral-vibe-pi) | Direct OpenAI-compatible HTTP surface with Vibe user-agent and `metadata.call_source` markers | **Avoid.** This is client-identity spoofing, not the official ACP agent route, and conflicts with the public third-party-harness billing rule. |

No project was installed or executed. npm metadata, public CI and repository history were inspected. The read-only audit below was selective, not a line-by-line security certification; presence on npm is not a safety or Mistral endorsement signal.

## Practical interpretation

- Use Pi's built-in `mistral/*` provider when direct API billing is intended.
- An ACP extension's delegation tool is the preferred trial route. A separate `vibe/*` or `mistral-bridge/*` provider is another possible route, with additional synchronization and metering risks.
- Do not use either current version unattended or as a default. Re-audit fixed releases and the exact npm artifacts before any isolated, interactive delegation trial.
- Treat every third-party extension and each new artifact as untrusted code with access to the local workspace and whichever credentials the extension can reach; selective audits are not certification.

## Verify before relying on the larger allowance

1. Record both API and Vibe balances in Mistral Admin shortly after a billing reset.
2. Only after the hardening and separate approval below, run one small, uniquely sized prompt through the ACP bridge; do not use a fully cached repeat.
3. Wait for usage to settle, then compare both dashboard balances. The dashboard, not the extension's token counter, is the billing record.
4. If the API balance moves, stop using that route for Vibe-allowance purposes and ask Mistral Support to classify the exact client and mode in writing.
5. Recheck after Vibe, bridge or Mistral policy changes.

No spend test was run for this research.

## Read-only audit result, 2026-12-26

Audits covered huaxel HEAD `3d2650ab7523cb50b8597c7b565f866b7478b683` and ANierbeck HEAD `9e026cf8d61cb41bd2505bb56ca74bcf43e34f63`. Both clones remained unchanged. No project code, tests, builds or `vibe-acp` were run; CI and issue history were read remotely. These were selective audits, not proof that no other issues exist.

### huaxel/pi-vibe-acp

- **Delegation has dangerous defaults.** The calling model can select `auto-approve`, any working directory and the permission mode; the tool defaults to `approve`, so Vibe's own shell/file actions need not pass through Pi approval. See [tool schema and defaults](https://github.com/huaxel/pi-vibe-acp/blob/3d2650ab7523cb50b8597c7b565f866b7478b683/extensions/index.ts#L50-L79) and [execution](https://github.com/huaxel/pi-vibe-acp/blob/3d2650ab7523cb50b8597c7b565f866b7478b683/extensions/index.ts#L306-L337). This is unsuitable for unattended use or untrusted prompts.
- **Provider mode can permanently skip a mid-run user message.** The resume path sets no new prompt, while the sync point records all input messages as sent; later deltas slice past the skipped message. The code paths are [resume](https://github.com/huaxel/pi-vibe-acp/blob/3d2650ab7523cb50b8597c7b565f866b7478b683/extensions/lib/provider-session.ts#L1022-L1028), [sync](https://github.com/huaxel/pi-vibe-acp/blob/3d2650ab7523cb50b8597c7b565f866b7478b683/extensions/lib/provider-session.ts#L1447-L1467) and [delta](https://github.com/huaxel/pi-vibe-acp/blob/3d2650ab7523cb50b8597c7b565f866b7478b683/extensions/lib/provider-session.ts#L1122-L1125). [Open PR #44](https://github.com/huaxel/pi-vibe-acp/pull/44) reports a live reproduction and proposes a fix; it is not merged.
- Offline fake-agent CI was green, but the audited live evidence did not cover bridged MCP calls or prove bridge-only blocks native tools. Actual billing remains unconfirmed.

### ANierbeck/pi-mistral-bridge

- **Delegation exposes edit auto-approval.** The calling model can select `edit`; it maps to Vibe `accept-edits`, and AskVibe is enabled by default. See [mode selection](https://github.com/ANierbeck/pi-mistral-bridge/blob/9e026cf8d61cb41bd2505bb56ca74bcf43e34f63/src/ask-vibe.ts#L323-L330), [mode mapping](https://github.com/ANierbeck/pi-mistral-bridge/blob/9e026cf8d61cb41bd2505bb56ca74bcf43e34f63/src/vibe-protocol.ts#L527-L535) and [defaults](https://github.com/ANierbeck/pi-mistral-bridge/blob/9e026cf8d61cb41bd2505bb56ca74bcf43e34f63/src/config.ts#L551-L555). “Allow always” is also keyed only by tool name, so one shell approval can cover later shell commands in that Pi session.
- **Provider mode can drop a real tool result after timeout.** At the pre-timeout, Vibe receives an error while Pi continues running the tool; late delivery is explicitly ignored. See [timeout](https://github.com/ANierbeck/pi-mistral-bridge/blob/9e026cf8d61cb41bd2505bb56ca74bcf43e34f63/src/mcp-bridge.ts#L530-L545) and [late delivery](https://github.com/ANierbeck/pi-mistral-bridge/blob/9e026cf8d61cb41bd2505bb56ca74bcf43e34f63/src/mcp-bridge.ts#L662-L666). A model may repeat side effects when the real result never arrives.
- Fake-agent CI was green, but the reported live run did not cover Pi tools, AskVibe or abort. HEAD is untagged 0.6.0 while npm installs 0.5.1; the exact artifact audit is below. Actual billing remains unconfirmed.

### Exact ANierbeck npm 0.5.1 artifact audit

The [published 0.5.1 artifact](https://www.npmjs.com/package/@anierbeck/pi-mistral-bridge/v/0.5.1) was downloaded with scripts disabled and extracted without installation or execution. Tarball SHA-256: `cafe619269e3da218413ddf1ff58f7c7d834e78cf46f45777233f143a3f2a4cf`; npm integrity: `sha512-3hK38SlSOFsWaXPERghO22zwVK60txE9ojUYuib9KTeCh8f/0bPzoBCAWOAKi0c3vG+sAqvfC5VW4aObjXu9sA==`. It contains the bundled distribution, documentation and package metadata, not source tests. The corresponding [v0.5.1 source tag](https://github.com/ANierbeck/pi-mistral-bridge/tree/v0.5.1) resolves to commit `0cb1fe79ea245362e29f66194ecfa8d475d73cfe`.

- **Configuration cannot enforce ask-only.** The tool schema exposes `ask`, `plan` and `edit`; the calling model can select `edit`, which maps to `accept-edits`. `defaultMode: "ask"` changes only the default. See [AskVibe](https://github.com/ANierbeck/pi-mistral-bridge/blob/v0.5.1/src/ask-vibe.ts) and [mode mapping](https://github.com/ANierbeck/pi-mistral-bridge/blob/v0.5.1/src/vibe-protocol.ts).
- **Mode selection can fail open.** If the session advertises no modes, or does not offer `ask` and has no safe fallback, the bridge keeps Vibe's current mode and still sends the prompt. A thrown mode-setting error stops before the prompt, but there is no read-back proving that `ask` is active.
- **“Allow always” is not per-action.** Choosing it answers the current request with `allow_once` and remembers the tool name for the rest of the Pi session, auto-allowing later calls to that tool. Headless calls reject unless `autoApprove` is explicitly enabled; interactive mode still exposes persistent grants.
- **Normal loading also registers the provider.** Pi model refresh can spawn `vibe-acp` for discovery and repeats every 30 minutes. There is no supported provider-disabled setting. Using a reserved provider name suppresses registration through a collision warning, but project configuration can override that name and the AskVibe settings, so this is not a safety boundary. See [entry point](https://github.com/ANierbeck/pi-mistral-bridge/blob/v0.5.1/src/index.ts) and [configuration](https://github.com/ANierbeck/pi-mistral-bridge/blob/v0.5.1/src/config.ts).
- **Isolation must include the child process.** AskVibe opens no listener and the bridge itself makes no direct model HTTP call, but the child inherits non-Vibe environment secrets and resolves `vibe-acp` through PATH by default. Debug logging can retain prompts, tool I/O and stderr with limited redaction.

### Required hardening and trial plan

1. Build a reviewed fork from v0.5.1 that registers AskVibe only: no provider, model discovery or provider commands.
2. Remove the model-selectable mode parameter. Require an advertised `ask` mode and successful mode selection before every prompt; missing modes, unavailable `ask` or any setting error must send zero prompts.
3. Remove headless auto-approval and all persistent session grants. Offer only allow-once/reject-once choices, show the raw command or path, and reject requests without a meaningful preview.
4. Use an absolute official `vibe-acp` path, a minimal environment allowlist, debug off and a fresh isolated Vibe home. Project configuration must not be able to widen these restrictions.
5. Test with a fake ACP agent before any live run: no spawn at load, no mode in the tool schema, fail-closed mode handling, repeated per-action prompts, headless rejection, subagent command previews and environment filtering.
6. Only after those tests pass and you separately approve spending, run an interactive trial in a disposable OS user/container or VM with no host mounts or credentials. Log in to Vibe inside that isolation rather than copying your normal Vibe home.
7. Use a harmless canary to prove denial prevents a file/command side effect and every later action prompts again. Record API and Vibe dashboard balances before and after one small, uniquely sized prompt; stop if the API balance moves when the trial is intended to use Vibe allowance.

### Recommendation

**Keep native Pi HTTP/API billing unless you explicitly approve a hardened ANierbeck delegation trial.** Neither current unmodified bridge earns “most reliable,” and neither should be installed as a default or used unattended. A patched ANierbeck AskVibe fork is the preferred candidate because its delegation baseline defaults to ask, but the exact npm artifact requires the scoped patch above. Obtain dashboard evidence before relying on Vibe allowance; any live trial remains interactive, OS-isolated, limited to trusted tasks and separately approved for spending.
