#!/usr/bin/env node
import { runPwTierCli } from "./run-pw-tier.mjs";

const code = await runPwTierCli([
  "--tier", "tier1",
  "--concurrency", "3",
  "--timeout-ms", "25000",
  "--budget-ms", "90000",
  ...process.argv.slice(2),
]);
process.exit(code);
