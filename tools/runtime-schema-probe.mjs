#!/usr/bin/env node
// Record the tools OpenCode 2's CLI sends its model. The probe runs opencode
// headless in a throwaway home against a loopback stub model, keeps every
// request it sends, and prints a snapshot of each tool's parameter paths and
// enum values. tools/runtime-schemas.mjs checks opencode-tools.md against this
// snapshot.
//
//   node tools/runtime-schema-probe.mjs [opencode-binary] > /tmp/opencode.json && mv /tmp/opencode.json tools/runtime-schemas/opencode.json
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { isMain } from "./plugin.mjs";

const PROMPT = "Say DONE.";

function sseReply() {
  const chunk = (delta, finish = null) => ({
    id: "probe",
    object: "chat.completion.chunk",
    created: 1,
    model: "probe",
    choices: [{ index: 0, delta, finish_reason: finish }],
  });
  return [chunk({ role: "assistant", content: "DONE" }), chunk({}, "stop")]
    .map((event) => `data: ${JSON.stringify(event)}\n\n`)
    .join("") + "data: [DONE]\n\n";
}

export function requestTools(body) {
  return (body.tools ?? []).flatMap((tool) => {
    if (tool.function) return [{ name: tool.function.name, schema: tool.function.parameters }];
    if (tool.name) return [{ name: tool.name, schema: tool.parameters }];
    if (tool.type) return [{ name: tool.type }];
    return [];
  });
}

function flatten(schema, prefix, out) {
  if (!schema || typeof schema !== "object") return out;
  if (prefix && Array.isArray(schema.enum)) {
    out.enums[prefix] = [...new Set([...(out.enums[prefix] ?? []), ...schema.enum.filter((v) => v !== null).map(String)])].sort();
  }
  for (const key of ["anyOf", "oneOf", "allOf"]) for (const sub of schema[key] ?? []) flatten(sub, prefix, out);
  flatten(schema.items, prefix, out);
  for (const [name, sub] of Object.entries(schema.properties ?? {})) {
    const path = prefix ? `${prefix}.${name}` : name;
    out.params.add(path);
    flatten(sub, path, out);
  }
  return out;
}

export function snapshot(runtime, version, byVariant, id = "opencode") {
  const labels = Object.keys(byVariant);
  const tools = new Map();
  const newSchema = () => ({ params: new Set(), enums: Object.create(null) });
  for (const found of Object.values(byVariant)) {
    for (const { name, schema } of found) {
      if (!tools.has(name)) tools.set(name, newSchema());
      flatten(schema, "", tools.get(name));
    }
  }
  const sorted = (entries) => Object.fromEntries([...entries].sort(([a], [b]) => a.localeCompare(b)));
  const serialize = ({ params, enums }) => ({
    params: [...params].sort(),
    ...(Object.keys(enums).length ? { enums: sorted(Object.entries(enums)) } : {}),
  });
  return {
    id,
    runtime,
    version,
    probed: new Date().toISOString().slice(0, 10),
    variants: labels,
    tools: sorted([...tools].map(([name, spec]) => [name, serialize(spec)])),
    variantSchemas: {},
  };
}

async function probeOpenCode(bin) {
  const bodies = [];
  const server = createServer((req, res) => {
    let data = "";
    req.on("data", (chunk) => (data += chunk));
    req.on("end", () => {
      if (req.method !== "POST") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ object: "list", data: [{ id: "probe", object: "model", created: 0, owned_by: "probe" }] }));
        return;
      }
      try {
        bodies.push(JSON.parse(data));
      } catch {
        process.stderr.write(`default: a ${req.url} request body is not JSON\n`);
      }
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end(sseReply());
    });
  });

  await new Promise((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", rejectListen);
      resolveListen();
    });
  });

  const root = mkdtempSync(join(tmpdir(), "opencode-schema-probe-"));
  try {
    const home = join(root, "home");
    const work = join(root, "work");
    const configDir = join(root, "xdg", "config", "opencode");
    for (const dir of [home, work, configDir]) mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(configDir, "opencode.json"),
      `${JSON.stringify({
        provider: {
          probe: {
            npm: "@ai-sdk/openai-compatible",
            name: "Probe",
            options: { baseURL: `http://127.0.0.1:${server.address().port}/v1`, apiKey: "dummy" },
            models: { probe: { name: "Probe" } },
          },
        },
      })}\n`,
    );
    const child = spawn(bin, ["run", "--standalone", "--auto", "--model", "probe/probe", "--archived", PROMPT], {
      cwd: work,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        PATH: process.env.PATH,
        HOME: home,
        XDG_CONFIG_HOME: join(root, "xdg", "config"),
        XDG_DATA_HOME: join(root, "xdg", "data"),
        XDG_CACHE_HOME: join(root, "xdg", "cache"),
        XDG_STATE_HOME: join(root, "xdg", "state"),
        NO_COLOR: "1",
        TERM: "dumb",
      },
    });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    const { code, signal } = await new Promise((resolveChild, rejectChild) => {
      const timer = setTimeout(() => child.kill("SIGKILL"), 150_000);
      child.once("error", (error) => {
        clearTimeout(timer);
        rejectChild(new Error(`failed to spawn ${bin}: ${error.message}; kept ${root}`));
      });
      child.once("close", (exitCode, exitSignal) => {
        clearTimeout(timer);
        resolveChild({ code: exitCode, signal: exitSignal });
      });
    });
    const found = bodies.flatMap(requestTools);
    if (code !== 0 || !found.length) {
      const status = signal ? `signal ${signal}` : `exit ${code}`;
      throw new Error(`opencode probe failed (${status}), ${bodies.length} requests, ${found.length} tools; kept ${root}\n${output.slice(-2000)}`);
    }
    rmSync(root, { recursive: true, force: true });
    process.stderr.write(`default: exit 0, ${bodies.length} requests, ${new Set(found.map((t) => t.name)).size} tools\n`);
    return found;
  } finally {
    server.close();
  }
}

async function main([argBin]) {
  const envBin = process.env.OPENCODE_BIN || (process.env.OPENCODE && !/^(?:1|true)$/i.test(process.env.OPENCODE) ? process.env.OPENCODE : "");
  const rawBin = argBin || envBin || "opencode";
  const bin = /[\\/]/.test(rawBin) ? resolve(rawBin) : rawBin;
  const versionHome = mkdtempSync(join(tmpdir(), "opencode-version-"));
  let versionResult;
  try {
    versionResult = spawnSync(bin, ["--version"], {
      encoding: "utf8",
      timeout: 15_000,
      env: { PATH: process.env.PATH, HOME: versionHome },
    });
  } finally {
    rmSync(versionHome, { recursive: true, force: true });
  }
  if (versionResult.error) throw new Error(`${bin} --version failed: ${versionResult.error.message}`);
  if (versionResult.status !== 0) {
    throw new Error(`${bin} --version failed (exit ${versionResult.status}): ${(versionResult.stderr || versionResult.stdout || "").trim()}`);
  }
  const version = /\d+\.\d+\.\d+[\w.-]*/.exec(versionResult.stdout ?? "")?.[0];
  if (!version || !version.startsWith("2.")) {
    throw new Error(`${bin} is OpenCode ${version ?? "unknown"}; this probe requires OpenCode 2.x`);
  }
  const found = await probeOpenCode(bin);
  process.stdout.write(`${JSON.stringify(snapshot("OpenCode 2", version, { default: found }, "opencode"), null, 2)}\n`);
}

if (isMain(import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exit(1);
  });
}
