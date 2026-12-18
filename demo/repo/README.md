# ledger-lite

A tiny transaction ledger. This is the sample project used by `cbm demo`.

It has no dependencies and one known bug: negative totals are not formatted
with parentheses, so one test fails before any work starts. CodeByMorning
records that as a pre-existing failure and does not blame the session for it.

```sh
npm test
```
