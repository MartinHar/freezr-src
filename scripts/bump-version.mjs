// Sets one version in package.json, package-lock.json, src-tauri/Cargo.toml,
// src-tauri/Cargo.lock and src-tauri/tauri.conf.json (they must always match).
// Usage: node scripts/bump-version.mjs 0.2.0      (or 0.2.0-rc.1)
//        node scripts/bump-version.mjs --check    (exit 1 if they differ)
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const file = (p) => join(root, p);
const read = (p) => readFileSync(file(p), "utf8");

// Semantic version: MAJOR.MINOR.PATCH with an optional pre-release (rc.1, beta.2).
const SEMVER = /^\d+\.\d+\.\d+(-[0-9A-Za-z]+(\.[0-9A-Za-z]+)*)?$/;

const cargoVersion = (toml) => toml.match(/^\[package\][^[]*?^version = "([^"]+)"/m)?.[1];
const lockVersion = (lock) =>
  lock.match(/\[\[package\]\]\nname = "freezr"\nversion = "([^"]+)"/)?.[1];

function current() {
  return {
    "package.json": JSON.parse(read("package.json")).version,
    "package-lock.json": JSON.parse(read("package-lock.json")).version,
    "src-tauri/tauri.conf.json": JSON.parse(read("src-tauri/tauri.conf.json")).version,
    "src-tauri/Cargo.toml": cargoVersion(read("src-tauri/Cargo.toml")),
    "src-tauri/Cargo.lock": lockVersion(read("src-tauri/Cargo.lock")),
  };
}

const arg = process.argv[2];
if (!arg || arg === "--check") {
  const versions = current();
  const unique = new Set(Object.values(versions));
  for (const [f, v] of Object.entries(versions)) console.log(`${v ?? "(missing)"}  ${f}`);
  if (unique.size !== 1 || unique.has(undefined)) {
    console.error("Versions differ. Run: node scripts/bump-version.mjs <version>");
    process.exit(1);
  }
  process.exit(0);
}

const version = arg.replace(/^v/, "");
if (!SEMVER.test(version)) {
  console.error(`"${arg}" is not a version like 0.2.0 or 0.2.0-rc.1`);
  process.exit(1);
}

function setJson(path, update) {
  const json = JSON.parse(read(path));
  update(json);
  writeFileSync(file(path), JSON.stringify(json, null, 2) + "\n");
}
setJson("package.json", (j) => (j.version = version));
setJson("package-lock.json", (j) => {
  j.version = version;
  j.packages[""].version = version;
});
setJson("src-tauri/tauri.conf.json", (j) => (j.version = version));
writeFileSync(
  file("src-tauri/Cargo.toml"),
  read("src-tauri/Cargo.toml").replace(/^(\[package\][^[]*?^version = )"[^"]+"/m, `$1"${version}"`),
);
writeFileSync(
  file("src-tauri/Cargo.lock"),
  read("src-tauri/Cargo.lock").replace(
    /(\[\[package\]\]\nname = "freezr"\nversion = )"[^"]+"/,
    `$1"${version}"`,
  ),
);
console.log(`Version set to ${version}. Add a "## [${version}]" section to CHANGELOG.md.`);
