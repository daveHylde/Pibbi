### Changed

- **Wizard cards are short, and only Go opens a pane or page (#562, spec #559).** Cards were long, and a pane or page could come with nobody asking. A step now has `intro`, `clicks` and `url` in place of `why` and `risk`; every card is Go / Later, a step of the user's gets its page on Go and then Done / It is not there / Later, and one Go covers one pane with several secrets (`more`). A saved plan from before still opens. Verified by `test/wizard.test.ts`, `test/wizard-card.test.ts` and `test/wizard-plan.test.ts`.
