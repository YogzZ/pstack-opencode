import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";

import { audit } from "../plugins/pstack/skills/poteto-mode/scripts/worktree-audit.mjs";

const gitPath = (path) => path.replaceAll(sep, "/");
const git = (...args) =>
  execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

const fixtures = [];
afterEach(() => {
  for (const root of fixtures.splice(0)) rmSync(root, { recursive: true, force: true });
});

function commit(worktree, message, content = `${message}\n`) {
  const file = `${message.replaceAll(" ", "-")}.txt`;
  writeFileSync(join(worktree, file), content);
  git("-C", worktree, "add", file);
  git("-C", worktree, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-m", message);
}

function createFixture({ trunk = "main" } = {}) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "worktree-audit-opencode-")));
  fixtures.push(root);
  const seed = join(root, "seed");
  git("init", `--initial-branch=${trunk}`, seed);
  commit(seed, "base");
  const remote = join(root, "remote.git");
  git("clone", "--bare", seed, remote);
  const repo = join(root, "repo");
  git("clone", remote, repo);
  const transcripts = join(root, "transcripts");
  mkdirSync(transcripts);
  return { root, repo, remote, transcripts };
}

function addWorktree(fixture, name, ...args) {
  const path = join(fixture.root, name);
  git("-C", fixture.repo, "worktree", "add", ...(args.length ? args : ["-b", name]), path);
  return gitPath(path);
}

function runAudit(fixture, { prs = [], transcripts = [fixture.transcripts], opencodeApi } = {}) {
  const warnings = [];
  const output = audit({
    repo: fixture.repo,
    transcripts,
    opencodeApi,
    warn: (line) => warnings.push(line),
    gh: () => JSON.stringify(prs),
  });
  const [header, ...lines] = output.trimEnd().split("\n");
  return { header, rows: lines.map((line) => line.split("\t")), warnings };
}

const rowFor = (rows, worktree) => rows.find((row) => row.at(-1) === worktree);
const ymd = (seconds) => new Date(seconds * 1000).toISOString().slice(0, 10);

test("counts OpenCode's current Location at or under a worktree in the audited project", () => {
  const fixture = createFixture();
  const original = addWorktree(fixture, "original");
  const assigned = addWorktree(fixture, "assigned");
  const other = addWorktree(fixture, "assigned-other");
  const host = addWorktree(fixture, "host");
  const outer = addWorktree(fixture, "outer");
  const inner = addWorktree(fixture, "outer/inner", "-b", "outer-inner");
  const updated = Date.now();
  const moved = { id: "ses_moved", parentID: "ses_parent", projectID: "project", location: { directory: assigned }, time: { updated } };
  const { rows, warnings } = runAudit(fixture, {
    opencodeApi: (path) => {
      const url = new URL(path, "http://localhost");
      if (url.pathname === "/api/location") return { directory: gitPath(fixture.repo), project: { id: "project" } };
      if (url.searchParams.has("cursor")) return { data: [moved], cursor: { next: null } };
      return {
        data: [
          { ...moved, id: "ses_elsewhere", location: { directory: other }, title: original },
          { ...moved, id: "ses_other_project", projectID: "unrelated", location: { directory: original } },
          { ...moved, id: "ses_nested", location: { directory: `${host}/nested/deeper` } },
          { ...moved, id: "ses_inner", location: { directory: `${inner}/src` } },
          { ...moved, id: "ses_sibling", location: { directory: `${original}-sibling/src` } },
        ],
        cursor: { next: "page+2/=" },
      };
    },
  });
  assert.deepEqual(warnings, []);
  assert.deepEqual(rowFor(rows, assigned).slice(6, 8), [ymd(updated / 1000), "verify-recent-chat"]);
  assert.deepEqual(rowFor(rows, other).slice(6, 8), [ymd(updated / 1000), "verify-recent-chat"]);
  assert.deepEqual(rowFor(rows, host).slice(6, 8), [ymd(updated / 1000), "verify-recent-chat"]);
  assert.deepEqual(rowFor(rows, inner).slice(6, 8), [ymd(updated / 1000), "verify-recent-chat"]);
  assert.equal(rowFor(rows, outer)[6], ymd(updated / 1000));
  assert.deepEqual(rowFor(rows, original).slice(6, 8), ["-", "safe"]);
});

test("distinguishes an empty OpenCode list from unavailable or partial metadata", () => {
  const fixture = createFixture();
  const assigned = addWorktree(fixture, "assigned");
  const quiet = addWorktree(fixture, "quiet");
  const updated = Date.now();
  const run = (page) =>
    runAudit(fixture, {
      opencodeApi: (path) =>
        path.startsWith("/api/location?")
          ? { directory: gitPath(fixture.repo), project: { id: "project" } }
          : page(path),
    });
  const empty = run(() => ({ data: [], cursor: { next: null } }));
  assert.deepEqual(rowFor(empty.rows, quiet).slice(6, 8), ["-", "safe"]);
  assert.deepEqual(empty.warnings, []);

  const unavailable = run(() => {
    throw new Error("service unavailable");
  });
  assert.deepEqual(rowFor(unavailable.rows, quiet).slice(6, 8), ["?", "review"]);
  assert.ok(unavailable.warnings[0].includes("OpenCode"));

  const partial = run((path) =>
    path.includes("cursor=")
      ? { data: [] }
      : {
          data: [{ id: "ses_assigned", projectID: "project", location: { directory: assigned }, time: { updated } }],
          cursor: { next: "next-page" },
        },
  );
  assert.deepEqual(rowFor(partial.rows, quiet).slice(6, 8), ["?", "review"]);
  assert.deepEqual(rowFor(partial.rows, assigned).slice(6, 8), [ymd(updated / 1000), "verify-recent-chat"]);
  assert.ok(partial.warnings[0].includes("OpenCode"));
});
