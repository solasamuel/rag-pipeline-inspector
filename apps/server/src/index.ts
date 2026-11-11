import { readFileSync } from "node:fs";
import { main } from "./main";

const { version } = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"),
) as { version: string };

// pnpm sets INIT_CWD to where the command was run, so relative paths work from the repo root.
const { exitCode } = await main({
  argv: process.argv.slice(2),
  env: process.env,
  cwd: process.env.INIT_CWD ?? process.cwd(),
  version,
});
if (exitCode !== undefined) process.exit(exitCode);
