# Contributing

Thank you for reading the code. Reports and patches are welcome.

## Security problems

Do not open a public issue for a security problem. Follow `SECURITY.md`.

## Issues

Open an issue for a bug or a question about the code. Say what you did, what you expected
and what happened, with the browser and its version.

## Pull requests

A pull request cannot be merged in this repository: each release replaces the tree here with
a copy from the private repository where development happens. A maintainer applies an
accepted change there and credits you as its author. The next release then carries it.

Before you send a change:

```bash
npm ci
npm run lint
npm run test:frontend
```

- Add or change a test with every change in behaviour.
- Put every text that a person reads in all six catalogs in `packages/i18n/src/catalogs`.
- Do not use the browser's own dialogs or dropdowns; use the components in `packages/ui`.

By sending a change you agree that it is published under the licence of this repository
(GPL-3.0-or-later).
