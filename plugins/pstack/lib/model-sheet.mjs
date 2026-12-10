// Shared model sheet decoder and OpenCode role-override parser.
// Zero external dependencies so every plugin loader can import it directly.
//
// Grammar (matching tests/session-hook-sheets.mjs):
// - UTF-16 LE when the file begins with 0xFF 0xFE (PowerShell 5.1 `>`);
//   malformed UTF-16 LE counts as absent (returns undefined).
// - UTF-8 otherwise.
// - Drop at most one leading U+FEFF BOM.
// - Lines end at LF, dropping at most one CR directly before each LF; any
//   other CR (including a lone CR at EOF) and any NUL stay in the line.
import { readFileSync } from "node:fs";

const MODEL_REF_RE = /^([A-Za-z0-9._-]+)\/([A-Za-z0-9._:/-]+?)(?:#([A-Za-z0-9._-]+))?$/;
const ALIAS_VALUES = new Set(["inherit-parent", "auto"]);

export function decodeSheetBytes(bytes) {
  if (bytes[0] !== 0xff || bytes[1] !== 0xfe) return bytes.toString("utf8");
  try {
    // ignoreBOM keeps the byte-order mark so splitSheetLines drops at most one,
    // matching the UTF-8 path (two BOMs stay as one leading BOM).
    return new TextDecoder("utf-16le", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

export function splitSheetLines(text) {
  return text.replace(/^\uFEFF/, "").split(/\r?\n/);
}

export function readSheetText(file) {
  let bytes;
  try {
    bytes = readFileSync(file);
  } catch {
    return undefined;
  }
  return decodeSheetBytes(bytes);
}

export function hasExactSheetLine(textOrLines, line) {
  if (textOrLines === undefined) return false;
  const lines = Array.isArray(textOrLines) ? textOrLines : splitSheetLines(textOrLines);
  return lines.includes(line);
}

export function isSessionHookOff(textOrLines) {
  return hasExactSheetLine(textOrLines, "session hook: off");
}

export function parseModelRef(raw) {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed || ALIAS_VALUES.has(trimmed)) return undefined;
  const match = MODEL_REF_RE.exec(trimmed);
  if (!match) return undefined;
  const [, providerID, id, variant] = match;
  return variant ? { providerID, id, variant } : { providerID, id };
}

export function isValidOpenCodeEntry(entry) {
  if (typeof entry !== "string") return false;
  const trimmed = entry.trim();
  return ALIAS_VALUES.has(trimmed) || parseModelRef(trimmed) !== undefined;
}

// Parse `<role>: <entry1>, <entry2>` lines for known pstack roles.
// Ignores indented lines; last line per role wins; any role line containing
// invalid/unsafe tokens (including non-OpenCode aliases or prose) clears that role.
export function parseOpenCodeRoleSheet(textOrLines, knownRoles) {
  const roles = new Map();
  if (textOrLines === undefined) return roles;
  const known = new Set(knownRoles);
  const lines = Array.isArray(textOrLines) ? textOrLines : splitSheetLines(textOrLines);
  for (const line of lines) {
    if (!line || /^[ \t]/.test(line) || line.includes("\r") || line.includes("\0")) continue;
    const colon = line.indexOf(":");
    if (colon === -1) continue;
    const key = line.slice(0, colon).trim();
    if (!known.has(key)) continue;
    const rawValue = line.slice(colon + 1).trim();
    if (!rawValue) {
      roles.delete(key);
      continue;
    }
    const entries = rawValue.split(",").map((part) => part.trim());
    if (!entries.length || entries.some((entry) => !isValidOpenCodeEntry(entry))) {
      roles.delete(key);
      continue;
    }
    roles.set(key, entries);
  }
  return roles;
}

// Validate parsed OpenCode role entries against `ctx.model.list()` output.
// Keeps `inherit-parent`/`auto` and configured enabled chat models (with valid
// variants when `#variant` is specified). Drops unknown IDs and reports them.
export function validateOpenCodeRoles(roleMap, availableModels) {
  const valid = new Map();
  const invalid = [];
  if (!Array.isArray(availableModels)) {
    for (const [role, entries] of roleMap) valid.set(role, [...entries]);
    return { valid, invalid };
  }
  const catalog = new Map();
  for (const model of availableModels) {
    if (!model || model.enabled === false) continue;
    if (model.type && model.type !== "chat") continue;
    const variants = new Set((model.variants ?? []).map((v) => v?.id).filter(Boolean));
    catalog.set(`${model.providerID}/${model.id}`, variants);
  }
  for (const [role, entries] of roleMap) {
    const kept = [];
    for (const entry of entries) {
      if (ALIAS_VALUES.has(entry)) {
        kept.push(entry);
        continue;
      }
      const ref = parseModelRef(entry);
      if (!ref) {
        invalid.push({ role, value: entry, reason: "malformed model ID" });
        continue;
      }
      const key = `${ref.providerID}/${ref.id}`;
      if (!catalog.has(key)) {
        invalid.push({ role, value: entry, reason: `model "${key}" is not configured or not a chat model` });
        continue;
      }
      if (ref.variant && !catalog.get(key).has(ref.variant)) {
        invalid.push({ role, value: entry, reason: `variant "${ref.variant}" is not listed on "${key}"` });
        continue;
      }
      kept.push(entry);
    }
    if (kept.length) valid.set(role, kept);
  }
  return { valid, invalid };
}

export function renderOpenCodeOverrides(roleMap, sourceLabel) {
  if (!roleMap || roleMap.size === 0) return undefined;
  const lines = [...roleMap].map(([role, entries]) => `- ${role}: ${entries.join(", ")}`);
  return [
    `<pstack_model_overrides source="${sourceLabel}">`,
    "Active OpenCode role model overrides (validated against configured chat models; omit `model` for `inherit-parent` or `auto`):",
    ...lines,
    "</pstack_model_overrides>",
  ].join("\n");
}
