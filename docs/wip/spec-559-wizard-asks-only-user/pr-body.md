A wizard starts by itself and asks the user only for what only they can do or should sign off, in short cards, with its goal and progress always above the todos.

## Tickets

- [x] #560 The wizard's goal and progress always stand above the todos
- [x] #561 A wizard runs without a plan approval and asks only for a sign-off
- [x] #621 A YubiKey touch on a shown change is the yes to applying it
- [x] #562 Wizard cards are short, and only Go opens a pane or page
- [x] #563 A wizard signs in on the user's Go and goes on in a hidden browser

## The real sign-in (#563)

Tried with agent-browser 0.45.1 on a virtual display, through the new code:

- A public test site (the-internet.herokuapp.com, its published test user): the window closed when the sign was seen, the headless browser was still signed in, the profile had mode 0700 and was gone afterwards.
- A local login page: session and persistent cookies survive, web storage does not. A closed window and a second sign-in behave as specified.
- Not tried: a site that blocks automated browsers (Google, GitHub). There the step falls back to a card for the user's own browser.

## Review

`verify_gate` was cut off at its 10-minute limit with no test failure shown. By standing order it was not rerun: CI is the full check, and one reviewer reads the whole diff.

Closes #559, closes #560, closes #561, closes #621, closes #562, closes #563, closes #556, closes #522

Part of #566
