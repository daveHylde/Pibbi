### Changed

- **A YubiKey touch on a shown change is the yes to applying it (#621, spec #559).** The user was asked again, after the touch, whether to carry the change out. The wizard skill now has touch and apply in one `interactive` run behind one card; the script applies only the change shown, and one that differs is not applied, is named to the user and gets a new sign-off. Verified by `test/wizard.test.ts`.
