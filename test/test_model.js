const fs = require("fs");
const vm = require("vm");
const assert = require("assert");
const path = require("path");

const src = fs
  .readFileSync(path.join(__dirname, "..", "PortsModel.js"), "utf8")
  .replace(/^\.pragma library\s*/m, "");

const ctx = {};
vm.createContext(ctx);
vm.runInContext(src, ctx);

// 1. Markup neutralization for Omarchy-owned tooltip sinks
const evil = '<img src="https://example.invalid/x"> & \'quoted\'';
const safe = ctx.stripMarkup(evil);
assert.ok(!safe.includes("<") && !safe.includes(">"), "markup brackets must be escaped");
assert.ok(safe.includes("&lt;img"), "should escape <img");
assert.ok(safe.includes("&amp;"), "should escape &");

// 2. ss -tlnpH parsing and classification
const sampleSs = [
  'LISTEN 0 4096 172.17.0.1:53 0.0.0.0:*',
  'LISTEN 0 4096 127.0.0.1:41505 0.0.0.0:* users:(("agy",pid=6862,fd=12))',
  'LISTEN 0 4096 127.0.0.1:18089 0.0.0.0:* users:(("llama-server",pid=1351,fd=26))',
  'LISTEN 0 4096 127.0.0.1:5432 0.0.0.0:* users:(("postgres",pid=2222,fd=5))',
  'LISTEN 0 4096 127.0.0.1:5173 0.0.0.0:* users:(("node",pid=4242,fd=21))',
  'LISTEN 0 4096 0.0.0.0:3000 0.0.0.0:* users:(("next-server",pid=5151,fd=18))',
  'LISTEN 0 4096 [::1]:631 [::]:*',
  'LISTEN 0 4096 127.0.0.53%lo:53 0.0.0.0:*',
  'LISTEN 0 4096 127.0.0.1:8000 0.0.0.0:* users:(("python<b>3</b>",pid=6262,fd=7))'
].join("\n");

const parsed = ctx.parseSsOutput(sampleSs);
assert.strictEqual(parsed.length, 8, "should parse all unique port+pid rows (deduping duplicate :53)");

// Sort order: dev -> ai -> db -> internal -> system
assert.strictEqual(parsed[0].port, 3000);
assert.strictEqual(parsed[0].kind, "dev");
assert.strictEqual(parsed[0].openable, true);
assert.strictEqual(parsed[0].copyValue, "http://localhost:3000");

assert.strictEqual(parsed[1].port, 5173);
assert.strictEqual(parsed[2].port, 8000);

const llama = parsed.find((p) => p.process === "llama-server");
assert.strictEqual(llama.kind, "ai");
assert.strictEqual(llama.openable, false, "AI API servers should not default to browser open");
assert.strictEqual(llama.copyValue, "http://localhost:18089");

const pg = parsed.find((p) => p.process === "postgres");
assert.strictEqual(pg.kind, "db");
assert.strictEqual(pg.openable, false);
assert.strictEqual(pg.copyValue, "localhost:5432");

const agy = parsed.find((p) => p.process === "agy");
assert.strictEqual(agy.kind, "internal");
assert.strictEqual(agy.openable, false);
assert.strictEqual(agy.copyValue, "localhost:41505");

// 3. Filtering dev vs all
assert.strictEqual(ctx.countDevPorts(parsed), 5, "should count dev + ai + db (excluding internal RPC & system)");
assert.strictEqual(ctx.filterPorts(parsed, "", false).length, 5, "dev view hides internal RPC and system ports");
assert.strictEqual(ctx.filterPorts(parsed, "", true).length, 8, "all view shows everything");
assert.strictEqual(ctx.filterPorts(parsed, "api", true).length, 1, "query matches badge label 'api'");
assert.strictEqual(ctx.filterPorts(parsed, "rpc", true).length, 1, "query matches badge label 'rpc'");
assert.strictEqual(ctx.filterPorts(parsed, "ai", false).length, 1, "query matches kind 'ai'");
assert.strictEqual(ctx.filterPorts(parsed, "5173", false).length, 1, "query matches port");
assert.strictEqual(ctx.filterPorts(parsed, "next", false).length, 1, "query matches process");

// 4. Memory formatting
assert.strictEqual(ctx.formatMemory(0), "");
assert.strictEqual(ctx.formatMemory(512), "512 KB");
assert.strictEqual(ctx.formatMemory(49152), "48 MB");
assert.strictEqual(ctx.formatMemory(1572864), "1.5 GB");

// 5. ps parsing
const mem = ctx.parsePsMemory("4242 49152\n5151 128000\nbad line\n");
assert.strictEqual(mem[4242], 49152);
assert.strictEqual(mem[5151], 128000);

// 6. URL validation
assert.strictEqual(ctx.formatUrl("0.0.0.0", 3000), "http://localhost:3000");
assert.strictEqual(ctx.formatUrl("::1", 8080), "http://localhost:8080");
assert.strictEqual(ctx.formatUrl("192.168.1.5", 9000), "http://192.168.1.5:9000");
assert.strictEqual(ctx.formatUrl("127.0.0.1", 99999), "");

// 7. Scanned entry normalization & PID-reuse identity checks
const normalized = ctx.normalizeScannedEntries([
  { port: 3000, host: "127.0.0.1", process: "node", comm: "node", pid: 4242, startTime: "98765", rssKb: 65536 },
  { port: 631, host: "::1", process: "cupsd", comm: "", pid: 0, startTime: "", rssKb: 0 }
]);
assert.strictEqual(normalized.length, 2);
assert.strictEqual(ctx.hasVerifiedIdentity(normalized[0]), true);
assert.strictEqual(ctx.hasVerifiedIdentity(normalized[1]), false, "missing startTime cannot be stopped");
assert.strictEqual(ctx.matchesConfirmIdentity(normalized[0], 4242, 3000, "98765", "node"), true);
assert.strictEqual(ctx.matchesConfirmIdentity(normalized[0], 4242, 3000, "99999", "node"), false, "mismatched startTime must not match");
assert.strictEqual(ctx.matchesConfirmIdentity(normalized[0], 4242, 3000, "98765", "other"), false, "mismatched comm must not match");

console.log("All PortsModel tests passed!");
