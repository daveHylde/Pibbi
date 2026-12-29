# Mistral pricing and best-value choice

Research checked 2026-12-26. Prices are USD and exclude tax unless stated otherwise. The Pro allowances were read from one Pro account's `GET https://api.mistral.ai/v1/billing/budget`.

## Bottom line

- **For native Pi HTTP and other direct third-party API use:** Free mode + pay-as-you-go (PAYG) is cheapest below the subscription break-even point. Monthly Pro + PAYG costs the same as straight API once the included API allowance is exhausted, and also includes a separate Vibe allowance. Max is not an API discount. [Subscription and usage rules](https://docs.mistral.ai/admin/billing-usage/subscriptions), [API pricing](https://docs.mistral.ai/inference/pricing).
- **Pi has third-party ACP bridges, but their Vibe metering needs verification.** Native Pi HTTP is API usage. Official docs support Vibe through ACP clients; one bridge quotes support saying `vibe-acp` stays on Vibe allowance, while public subscription wording still classifies third-party harnesses as API. See [the ACP bridge follow-up](mistral-vibe-pi-bridges-2026-12-26.md).
- **Best default for one heavy user:** keep Pro if its Vibe allowance has any value, enable PAYG, and set an overage cap. If only native Pi HTTP/API matters, Free + PAYG avoids the subscription while using the same token rates. Annual Pro is 20% cheaper than monthly Pro; confirm that its monthly allowances are unchanged before committing. [Annual billing](https://help.mistral.ai/en/articles/455205-how-can-i-upgrade-or-cancel-my-subscription), [spending controls](https://docs.mistral.ai/admin/billing-usage/limits).
- **Do not create a second personal account to multiply quota.** The EEA consumer terms explicitly prohibit one individual creating or using multiple accounts, including to bypass limits. [Consumer terms §1](https://legal.mistral.ai/terms/eu-consumers-terms-of-service/).
- **Team is for real collaborators and admin controls, not a solo quota workaround.** It starts at two seats: $24.99/user/month, or $49.98/month for two. Its public page says “even higher limits” but does not quantify its API/Vibe dollar allowances, so an exact Team-versus-Max break-even cannot be calculated from public information. [Plan prices and seat calculator](https://mistral.ai/pricing/).
- **Choose Max for heavy native or verified ACP Vibe use and priority access, not to make native Pi HTTP/API cheaper.** Max officially includes 5× Pro's Vibe and API usage; its other rate limits are the same as Pro's. [Pricing](https://mistral.ai/pricing/), [subscription docs](https://docs.mistral.ai/admin/billing-usage/subscriptions).

## Plans and allowances

| Plan | Public price | Included usage and distinguishing features |
| --- | --- | --- |
| Free | $0 | Limited Vibe; no included API allowance. API works after enabling PAYG with credits. [Pricing](https://mistral.ai/pricing/), [usage limits](https://docs.mistral.ai/admin/billing-usage/usage-limits). |
| Pro | $14.99/month | More Vibe usage and all-day coding. The authenticated account endpoint measured **$14.99/month API** and **$299.80/month Vibe** on a Pro key. Pro Vibe also has a weekly limit. [Pricing](https://mistral.ai/pricing/), [subscription docs](https://docs.mistral.ai/admin/billing-usage/subscriptions). |
| Max | $74.99/month | Everything in Pro, 5× Pro's Vibe and API usage, faster responses and priority at peak times. Other rate limits, such as RPS/TPM, are the same as Pro's. [Pricing](https://mistral.ai/pricing/), [subscription docs](https://docs.mistral.ai/admin/billing-usage/subscriptions). |
| Team | $24.99/user/month; minimum 2, maximum 100 seats | Even higher but unquantified limits, faster responses, 30GB/user, domain verification, data export and admin controls. [Pricing](https://mistral.ai/pricing/). |
| Enterprise | Custom | Contract-specific allowances, private deployment and custom controls. [Pricing](https://mistral.ai/pricing/), [subscription docs](https://docs.mistral.ai/admin/billing-usage/subscriptions). |

The pricing page's Team calculator has `value="2" min="2" max="100"`; two monthly seats cost $49.98 before tax. Mistral Help says Pro and Team offer annual billing at **20% off**:

- Pro: $14.99 × 12 × 0.8 = **$143.904/year**, equivalent to **$11.992/month**, saving $35.976/year.
- Team: $24.99 × 12 × 0.8 = **$239.904/seat/year**, equivalent to **$19.992/seat/month**. Two seats cost $479.808/year.

Source: [upgrade/cancel and annual billing FAQ](https://help.mistral.ai/en/articles/455205-how-can-i-upgrade-or-cancel-my-subscription). The public docs do not explicitly show the annual plan's dollar-denominated API allowance; verify it in the account endpoint after changing billing frequency.

### Max dollar allowances: inference, not a direct measurement

The current Pro endpoint returns $14.99 API and $299.80 Vibe. Applying Mistral's official “5× Pro usage” statement arithmetically gives **approximately $74.95 API** and **$1,499 Vibe** for Max. These are useful for break-even modelling, but they are not values read from a Max account. [Subscription docs](https://docs.mistral.ai/admin/billing-usage/subscriptions).

Team's corresponding dollar allowances are not published on the pricing page; do not assume they equal Pro, Max, or the seat price.

## How billing actually works

1. **The plan is global across Vibe, Studio and API.** Pro, Max and Team include separate monthly Vibe and API allowances. Included usage is consumed first. Pro and Max Vibe usage also has a weekly limit. [Subscription docs](https://docs.mistral.ai/admin/billing-usage/subscriptions).
2. **Native Pi HTTP counts as API; an ACP bridge is a separate, unverified case.** Mistral explicitly says usage through third-party coding tools and harnesses counts toward monthly API usage. Native Vibe Code uses the Vibe allowance first. Official docs also support Vibe in other ACP clients, and one third-party bridge quotes a support email classifying `vibe-acp` as Vibe usage; do not treat that quotation as a published guarantee. [Subscription docs](https://docs.mistral.ai/admin/billing-usage/subscriptions), [Vibe CLI keys/profiles](https://docs.mistral.ai/vibe/code/cli/api-keys-profiles), [ACP bridge follow-up](mistral-vibe-pi-bridges-2026-12-26.md).
3. **PAYG is prepaid overage, not a separate token-price plan.** After included weekly/monthly usage is exhausted, PAYG draws from prepaid credits. Without PAYG, requests can stop until renewal. [Subscription docs](https://docs.mistral.ai/admin/billing-usage/subscriptions), [billing docs](https://docs.mistral.ai/admin/billing-usage/billing).
4. **Two different caps are available.** The monthly overage cap limits only PAYG spend after included usage. Spending limits can cap all spend, including included usage, per organization, Workspace, user or API key. A reached limit produces HTTP 402. [Subscription docs](https://docs.mistral.ai/admin/billing-usage/subscriptions), [limits docs](https://docs.mistral.ai/admin/billing-usage/limits).
5. **Current API-key docs say keys are not scoped to plans.** Each key uses its organization's plan and PAYG settings. Studio keys are the standard API keys; Vibe keys are for Vibe Code. [API key docs](https://docs.mistral.ai/admin/identity-access/api-keys).
6. **Rate limits are separate from budgets.** They apply per model and at organization level across Workspaces/API keys. PAYG tiers rise with cumulative billed usage, not prepaid top-ups: Tier 1 on enabling PAYG, Tier 2 over $20 billed, Tier 3 over $100, Tier 4 over $500, and higher limits after $2,000 plus support contact. [Rate-limit FAQ](https://help.mistral.ai/en/articles/698531-why-am-i-hitting-api-rate-limits-and-how-do-i-increase-them), [Workspace limits](https://docs.mistral.ai/admin/workspaces/usage-limits).

## Current API token prices

Official global-inference list prices per million tokens: [Mistral API pricing](https://docs.mistral.ai/inference/pricing).

| Model | Standard input | Cached input | Output | Nano saving versus Flash |
| --- | ---: | ---: | ---: | ---: |
| Mistral 5 Flash | $0.21 | $0.025 | $0.60 | — |
| Mistral 5 Nano | $0.105 | $0.0125 | $0.30 | 50% on every listed rate |

- Regional inference costs **10% more** where selected/required. [API pricing](https://docs.mistral.ai/inference/pricing).
- Asynchronous **Batch Processing costs 50% less** and suits latency-insensitive bulk work. [Batch docs](https://docs.mistral.ai/inference/batch-processing).
- Prompt caching reuses compatible prefixes. The model-specific cached rates above are the ones to use; cache hits are reported in `usage.prompt_tokens_details.cached_tokens`. [Prompt caching](https://docs.mistral.ai/inference/conversations/advanced/prompt-caching).
- Both models are labelled **Public Preview** and have 1M-token context windows. Preview pricing and availability can change. [Flash model](https://docs.mistral.ai/models/mistral-5-flash), [Nano model](https://docs.mistral.ai/models/mistral-5-nano).

For agent workloads, routing lookups/research/exploration to Nano, preserving stable prompt prefixes, and batching asynchronous work are the direct cost levers.

## Break-even: subscription versus straight API

Let `x` be a month's API usage valued at the public list rates. Assume included and overage usage have the same token value, the full included API allowance is available, and tax is excluded.

- **Free + PAYG:** `x`.
- **Monthly Pro + PAYG:** `14.99 + max(0, x - 14.99)`, using the measured Pro API allowance.
- **Monthly Max + PAYG:** `74.99 + max(0, x - 74.95)`, using the inferred 5× API allowance.
- **Annual Pro + PAYG:** `11.992 + max(0, x - 14.99)` per month on an annual-prepayment-equivalent basis, **if annual billing keeps the same monthly API allowance**.

| Monthly API list value `x` | Free + PAYG | Monthly Pro + PAYG | Monthly Max + PAYG | Annual Pro + PAYG* |
| ---: | ---: | ---: | ---: | ---: |
| $0 | $0 | $14.99 | $74.99 | $11.99 |
| $5 | $5 | $14.99 | $74.99 | $11.99 |
| $14.99 | $14.99 | $14.99 | $74.99 | $11.99 |
| $30 | $30 | $30 | $74.99 | $27.00 |
| $50 | $50 | $50 | $74.99 | $47.00 |
| $75 | $75 | $75 | $75.04 | $72.00 |
| $100 | $100 | $100 | $100.04 | $97.00 |
| $150 | $150 | $150 | $150.04 | $147.00 |

\* Annual Pro is paid upfront; this column is only a monthly-equivalent comparison and depends on the allowance assumption stated above.

### What the table proves

- **Against monthly Pro:** straight API is cheaper when `x < $14.99`; at `x = $14.99` they cost the same; above that, monthly Pro + PAYG and straight API both cost `x`. Pro additionally supplies the separate Vibe allowance, so Pro is better value whenever that allowance is useful.
- **Against annual Pro:** if its monthly allowance is unchanged, its break-even moves to about **$11.99/month**, and it is about $3/month cheaper than monthly Pro + PAYG or straight API once `x > $14.99`. The annual commitment and upfront cash payment are the trade-off.
- **Against Max:** there is no API-only usage level where Max becomes cheaper than monthly Pro + PAYG under these measurements. Max's extra money buys additional Vibe/API allowance and priority, not a lower token rate. Its API allowance is inferred; verify on a Max account if this decision is material.
- **Against Team:** no exact break-even is defensible until its included API/Vibe dollar allowances are known. For two real users, compare the $20/month premium over two monthly Pro subscriptions against Team's higher limits, storage and admin features.

## Recommendation

1. **If native Vibe or a verified ACP bridge has any value:** retain Pro, enable PAYG, and set a monthly overage cap plus an API-key spending limit. This preserves the large Vibe allowance while preventing an unbounded Pi bill.
2. **If only native Pi HTTP/API matters:** use Free + PAYG and an organization/API-key spending limit. Below roughly $14.99/month it is cheaper than monthly Pro; above it the token cost is the same, but Pro's rate limits and included Vibe may still matter.
3. **If committing to a year:** price annual Pro at $143.904 before tax, then verify the post-change budget endpoint shows the same $14.99 monthly API and $299.80 monthly Vibe allowances. If it does, annual Pro is the best-value subscription option in this comparison.
4. **Do not upgrade to Max for API savings.** Upgrade only when native or verified ACP Vibe consumption, weekly limits or peak-time priority justify it.
5. **Do not open a second personal account.** Use Team only for at least two real users who need its collaboration/admin features; obtain its exact allowances before comparing it with Max.
6. **Keep Nano for cheap tiers, stable prefixes for cache hits, and batch for asynchronous bulk work.** Check Admin → API → Rate limits if 429s, rather than budget exhaustion, become the constraint.

## Remaining unknowns to verify before purchase

- Whether annual Pro/Team billing leaves the monthly included dollar allowances unchanged.
- Team's exact per-seat API and Vibe allowances and how its higher rate limits compare numerically with Pro/Max.
- Max's actual account-endpoint dollar allowances; $74.95 API and $1,499 Vibe above are arithmetic inference from official 5× wording and the measured Pro account.
- Whether Mistral meters a Pi-driven `vibe-acp` session as Vibe or API usage. Public wording and a third-party quoted support email are not sufficiently aligned; verify the exact bridge mode on the account dashboard or with Mistral Support.
