### Added

- **The wizard's goal and progress stand above the todos (#560, spec #559).** While a wizard is open, one line of its own shows its goal and, once there is a plan, done steps of all steps not skipped (`Rotate the Brevo key  2/5`), also when you had todos before it opened, and after a reload or a resume. A client that takes only text lines gets it as text. Verified by `test/wizard.test.ts`.
