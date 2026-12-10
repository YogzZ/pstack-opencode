#!/usr/bin/env node
// Check opencode-tools.md's Tool actions table against the tools OpenCode 2's
// CLI sends its model, as recorded in tools/runtime-schemas/opencode.json.
//
//   node tools/runtime-schemas.mjs
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import opencode from "./harnesses/opencode.mjs";
import { isMain } from "./plugin.mjs";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
export const SCHEMA_DIR = "tools/runtime-schemas";
const DECLARED = "declared.json";

const NAME = /^[A-Za-z_][\w-]*$/;
const QUOTED = /^"([A-Za-z_][\w-]*)"$/;
const ASSIGNMENT = /^([A-Za-z_][\w-]*)\s*[:=]\s*(\S.*)$/;
const LITERALS = new Set(["true", "false", "null"]);

export function toolActionRows(markdown) {
  const lines = markdown.split("\n");
  const start = lines.findIndex((line) => line.trim() === "## Tool actions");
  if (start < 0) return [];
  let first = start + 1;
  while (first < lines.length && !lines[first].startsWith("|") && !lines[first].startsWith("#")) first++;
  if (!lines[first]?.startsWith("|")) return [];
  const rows = [];
  for (let i = first + 2; i < lines.length && lines[i].startsWith("|"); i++) rows.push([i + 1, splitCells(lines[i])]);
  return rows;
}

function splitCells(line) {
  const cells = [""];
  let code = false;
  for (const c of line.trim().slice(1, -1)) {
    if (c === "`") code = !code;
    if (c === "|" && !code) cells.push("");
    else cells[cells.length - 1] += c;
  }
  return cells.map((cell) => cell.trim());
}

const leaf = (path) => path.slice(path.lastIndexOf(".") + 1);

export function cellRefs(cell, tools) {
  const refs = [];
  let tool = null;
  for (const [, span] of cell.matchAll(/`([^`]+)`/g)) {
    if (LITERALS.has(span)) continue;
    const bare = span.replace(/\(\)$/, "");
    if (NAME.test(bare) && Object.hasOwn(tools, bare)) {
      tool = bare;
      refs.push({ tool, token: span, ok: true });
      continue;
    }
    const schema = tool ? tools[tool] : { params: [] };
    const assignment = ASSIGNMENT.exec(span);
    const name = NAME.test(bare) ? bare : QUOTED.exec(span)?.[1];
    if (assignment) {
      const [, paramName, value] = assignment;
      const path = schema.params.find((p) => leaf(p) === paramName);
      const allowed = path && schema.enums?.[path];
      const ok = Boolean(path) && (!allowed || allowed.includes(value.replace(/^"(.*)"$/, "$1")));
      refs.push({ tool, token: span, ok });
    } else if (name) {
      const isParam = schema.params.some((p) => leaf(p) === name);
      const isValue = Object.values(schema.enums ?? {}).some((values) => values.includes(name));
      refs.push({ tool, token: span, ok: isParam || isValue });
    }
  }
  return refs;
}

export function mappingRefs(markdown, snapshot) {
  return toolActionRows(markdown).flatMap(([line, cells]) =>
    cellRefs(cells.at(-1), snapshot.tools).map((ref) => ({ line, cell: cells.at(-1), ...ref })),
  );
}

export function loadSchemas(root = repoRoot) {
  const dir = join(root, SCHEMA_DIR);
  const declared = JSON.parse(readFileSync(join(dir, DECLARED), "utf8"));
  const snapshot = { file: `${SCHEMA_DIR}/opencode.json`, ...JSON.parse(readFileSync(join(dir, "opencode.json"), "utf8")) };
  return { declared, snapshot };
}

export function checkOpenCodeSchema({ declared, snapshot }, read = (path) => readFileSync(join(repoRoot, path), "utf8")) {
  const faults = [];
  if (snapshot.id !== opencode.id) faults.push(`${snapshot.file}: expected id "${opencode.id}", got "${snapshot.id}"`);
  if (snapshot.runtime !== opencode.name) faults.push(`${snapshot.file}: expected runtime "${opencode.name}", got "${snapshot.runtime}"`);

  const excepted = [];
  for (const { runtime: id, tool = null, tokens, phrase, why } of declared.exceptions ?? []) {
    if (id !== opencode.id) faults.push(`${DECLARED}: unexpected runtime "${id}"`);
    else if (!Array.isArray(tokens) || !tokens.length || !why?.trim()) faults.push(`${DECLARED}: exception needs tokens and why`);
    else excepted.push(...tokens.map((token) => ({ tool, token, phrase, used: false })));
  }

  const refs = mappingRefs(read(opencode.tools), snapshot);
  if (!refs.some((ref) => ref.ok && ref.token.replace(/\(\)$/, "") === ref.tool)) {
    faults.push(`${opencode.tools}: its Tool actions table names no tool from ${snapshot.file}`);
  }
  for (const ref of refs.filter((r) => !r.ok)) {
    const matches = excepted.filter((e) => e.tool === ref.tool && e.token === ref.token && (!e.phrase || ref.cell.includes(e.phrase)));
    for (const exception of matches) exception.used = true;
    if (matches.length) continue;
    const where = ref.tool ? `next to \`${ref.tool}\`` : "with no tool before it";
    faults.push(`${opencode.tools}:${ref.line}: \`${ref.token}\` ${where} is not in ${opencode.name} ${snapshot.version}'s tools (${snapshot.file})`);
  }
  for (const { tool, token } of excepted.filter((e) => !e.used)) {
    faults.push(`${DECLARED}: exception for \`${token}\` (tool ${tool}) matches no unresolved token`);
  }
  return faults;
}

if (isMain(import.meta.url)) {
  const faults = checkOpenCodeSchema(loadSchemas());
  for (const fault of faults) console.error(fault);
  if (!faults.length) console.log(`ok: ${opencode.tools} matches ${SCHEMA_DIR}/opencode.json`);
  process.exit(faults.length ? 1 : 0);
}
