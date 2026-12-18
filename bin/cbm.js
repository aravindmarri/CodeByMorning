#!/usr/bin/env node
import('../dist/cli/main.js')
  .then((m) => m.main(process.argv.slice(2)))
  .catch((err) => {
    console.error(err?.stack ?? String(err));
    // A guard hook that cannot even load must block the tool call it was asked about: Claude Code reads 2 as "deny".
    process.exit(process.argv[2] === 'hook' ? 2 : 1);
  });
