"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { configBase, configEntry, explicitEntry } = require("./config-path.cjs");
const { reportInputs } = require("../reporting/report.cjs");

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "github-config-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  function write(relative, contents) {
    const file = path.join(root, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, contents);
  }
  return { root, write };
}

for (const base of ["config", ".github/config"]) {
  test("explicit report inputs load presentation in " + base, t => {
    const { root, write } = fixture(t);
    write("custom.json", '{"title":"explicit"}');
    write(base + "/reports/responses.toml", '[palette]\ngood = "112233"\n');
    write(base + "/reports/execution.md", "custom execution");
    const { config, presentation } = reportInputs(root, "custom.json");
    assert.equal(config.title, "explicit");
    assert.equal(presentation.palette.good, "112233");
    assert.equal(presentation.templates["execution/root.md"], "custom execution");
    assert.equal(configBase(root), base);
  });
}

test("optional absence, traversal, malformed and split layouts", t => {
  const { root, write } = fixture(t);
  write("config/luau/shim", "legacy editor data");
  assert.equal(configEntry(root, "reports", "directory", true), null);
  assert.throws(() => explicitEntry(root, "../layout.json"), /Invalid repository path/);
  write(".github/config/reports/execution.md", "template only");
  assert.equal(configBase(root), ".github/config");
  assert.throws(() => configEntry(root, "reports/missing.json"), /ENOENT/);
  write("config/template.json", "{}");
  assert.throws(() => configBase(root), /Conflicting GitHub configuration layouts/);
});

test("wrong type and dangling symlinks fail instead of selecting defaults", t => {
  const fixtureRoot = fixture(t);
  fixtureRoot.write(".github/config/reports", "wrong type");
  assert.throws(() => configBase(fixtureRoot.root), /regular repository directory/);

  const { root, write } = fixture(t);
  write("custom.json", "{invalid JSON");
  fs.mkdirSync(path.join(root, ".github/config"), { recursive: true });
  fs.symlinkSync("missing", path.join(root, ".github/config/template.json"));
  assert.throws(() => configBase(root), /regular repository file/);

  const malformed = fixture(t);
  malformed.write("custom.json", "{invalid JSON");
  assert.throws(() => reportInputs(malformed.root, "custom.json"), SyntaxError);
});
