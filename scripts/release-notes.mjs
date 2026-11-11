// Prints the CHANGELOG.md section for a version; a pre-release (0.1.0-rc.1) falls back to its
// base version's section, then to Unreleased. Usage: node scripts/release-notes.mjs 0.1.0
import { readFileSync } from "node:fs";

const version = process.argv[2];
if (!version) throw new Error("usage: release-notes.mjs <version>");
const changelog = readFileSync(new URL("../CHANGELOG.md", import.meta.url), "utf8");
const sections = changelog.split(/^## /m).slice(1);
const find = (name) => sections.find((s) => s.startsWith(`[${name}]`));
const section = find(version) ?? find(version.split("-")[0]) ?? find("Unreleased");
if (!section) throw new Error(`CHANGELOG.md has no section for ${version}`);
process.stdout.write(section.slice(section.indexOf("\n") + 1).trim() + "\n");
