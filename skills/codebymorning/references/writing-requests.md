# Writing a request that can be verified

An unattended session has nobody to ask. Anything left ambiguous is decided by the assistant, and you find out in the morning. A good request removes those decisions up front.

## What a good request contains

- **Outcomes you can observe.** "Reject amounts that are not finite numbers with a TypeError" can be tested. "Improve validation" cannot.
- **Boundaries.** Which directories may change, and what must stay as it is (public API, database schema, configuration).
- **How to check it.** The test command for each outcome, if one exists or should be written.
- **What is out of reach.** Anything that needs credentials, a network service or a human decision will be recorded as blocked, not attempted. Leave it out or expect it in the blocked list.

## Size

Aim for two to eight requirements that are each a few files. A request the planner turns into more than 40 requirements is rejected; split it into separate sessions.

## Questions worth asking the user

Ask only when the answer changes what gets built:

1. Which behaviour is required when two reasonable readings exist?
2. Is there an existing convention to follow (a similar feature, a test style)?
3. Is anything off limits beyond the default protected paths?

Do not ask about things the repository already answers (framework, test runner, code style).

## Plan files

Instead of letting the assistant plan, the user can supply the ledger directly with `start --plan plan.json`:

```json
{
  "requirements": [
    {
      "title": "Reject amounts that are not finite numbers",
      "acceptance": ["NaN is rejected with a TypeError", "Infinity is rejected with a TypeError"],
      "priority": "must",
      "files": ["src/transactions.js", "tests/validation.test.js"],
      "verification": [{ "description": "Validation tests", "command": "node --test tests/validation.test.js" }],
      "dependsOn": []
    }
  ]
}
```

Only `title` is required. `priority` is `must`, `should` or `could`. `files` lists the files the requirement is expected to touch; changes elsewhere are reported as unplanned. A `verification` entry with a `command` is run by the engine; a plain string is recorded as a manual step. A requirement with any manual step, or with no `verification` command at all, can never be more than partially verified.

Verification commands must start with one of the session's allowed commands: the commands of the project's checks (`doctor` shows them), the usual test and build commands for the detected stack, and any entries in the `allowedCommands` setting. `config get allowedCommands` prints only that last part, which is empty by default. They may not chain, redirect or expand anything, and may use only a short list of options that select or report on tests. A command that does not qualify is downgraded to a manual step and the report says so.
