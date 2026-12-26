.pragma library

var MAX_PORTS = 64
var MAX_TEXT_LEN = 128

var SYSTEM_PORTS = {
  22: true,
  53: true,
  67: true,
  68: true,
  111: true,
  123: true,
  137: true,
  138: true,
  139: true,
  445: true,
  631: true,
  5353: true,
  5355: true
}

var SYSTEM_PROCESSES = {
  "systemd-resolve": true,
  "systemd-resolved": true,
  "cupsd": true,
  "sshd": true,
  "avahi-daemon": true,
  "dnsmasq": true,
  "NetworkManager": true
}

var DB_PORTS = {
  1433: true,
  3306: true,
  5432: true,
  5433: true,
  6379: true,
  6380: true,
  9042: true,
  9200: true,
  11211: true,
  27017: true
}

var DB_PROCESS_PATTERNS = [
  "postgres", "mysqld", "mariadbd", "redis", "valkey",
  "mongod", "clickhouse", "memcached", "rabbitmq", "meilisearch"
]

var AI_PORTS = {
  11434: true,
  1234: true,
  8008: true,
  18089: true
}

var AI_PROCESS_PATTERNS = [
  "llama-server", "llama.cpp", "ollama", "vllm", "lmstudio", "text-generation", "koboldcpp"
]

var INTERNAL_PROCESS_PATTERNS = [
  "agy", "antigravity", "code", "cursor", "windsurf", "codium",
  "gopls", "rust-analyzer", "clangd", "pyright", "jdtls", "lua-language-se",
  "chrome", "chromium", "firefox", "brave", "electron", "spotify", "discord", "steam", "slack"
]

var WEB_DEV_PORTS = {
  3000: true, 3001: true, 3002: true, 3003: true,
  4000: true, 4173: true, 4200: true, 4321: true,
  5000: true, 5001: true, 5173: true, 5174: true, 5175: true,
  5500: true, 5501: true, 7860: true,
  8000: true, 8001: true, 8080: true, 8081: true, 8088: true,
  8443: true, 8501: true, 8787: true, 8888: true,
  9000: true, 9090: true
}

var WEB_DEV_PROCESS_PATTERNS = [
  "node", "next-server", "vite", "nuxt", "bun", "deno", "esbuild",
  "python", "uvicorn", "gunicorn", "flask", "django", "fastapi",
  "ruby", "rails", "puma", "php", "caddy", "nginx", "hugo", "astro",
  "air", "cargo", "trunk", "jekyll", "gatsby", "remix", "wrangler",
  "docker-proxy", "podman"
]

function matchesAny(procLower, patterns) {
  for (var i = 0; i < patterns.length; i++) {
    if (procLower.indexOf(patterns[i]) >= 0) return true
  }
  return false
}

function clampString(value, maxLen) {
  var limit = maxLen || MAX_TEXT_LEN
  var str = String(value === undefined || value === null ? "" : value)
  str = str.replace(/[\u0000-\u001F\u007F]/g, " ").trim()
  if (str.length > limit) return str.slice(0, limit - 1) + "\u2026"
  return str
}

// Neutralize markup-shaped characters before passing dynamic text to any
// Omarchy-owned tooltip or notification sink whose Text format we don't own.
function stripMarkup(value) {
  return clampString(value, 200)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
}

function isValidPort(port) {
  var n = Number(port)
  return isFinite(n) && Math.floor(n) === n && n >= 1 && n <= 65535
}

function isValidPid(pid) {
  var n = Number(pid)
  return isFinite(n) && Math.floor(n) === n && n > 0 && n <= 4194304
}

function parseLocalEndpoint(endpoint) {
  var raw = String(endpoint || "").trim()
  if (!raw) return null
  var lastColon = raw.lastIndexOf(":")
  if (lastColon <= 0 || lastColon === raw.length - 1) return null

  var host = raw.slice(0, lastColon)
  var portStr = raw.slice(lastColon + 1)
  if (!/^\d+$/.test(portStr)) return null
  var port = Number(portStr)
  if (!isValidPort(port)) return null

  // Strip interface suffix such as 127.0.0.53%lo
  var pctIdx = host.indexOf("%")
  if (pctIdx >= 0) host = host.slice(0, pctIdx)
  // Strip IPv6 brackets
  if (host.charAt(0) === "[" && host.charAt(host.length - 1) === "]") {
    host = host.slice(1, -1)
  }

  return { host: clampString(host, 64), port: port }
}

function formatHostForDisplay(host) {
  var h = String(host || "")
  if (h === "0.0.0.0" || h === "*" || h === "::" || h === "") return "all interfaces"
  if (h === "127.0.0.1" || h === "::1") return "localhost"
  return clampString(h, 48)
}

function formatAddress(host, port) {
  var p = Number(port)
  if (!isValidPort(p)) return ""
  var h = String(host || "").trim()
  if (h === "0.0.0.0" || h === "*" || h === "::" || h === "" || h === "127.0.0.1" || h === "::1") {
    return "localhost:" + String(p)
  }
  if (/^[0-9.]+$/.test(h)) {
    return h + ":" + String(p)
  }
  if (/^[0-9a-fA-F:]+$/.test(h)) {
    return "[" + h + "]:" + String(p)
  }
  return "localhost:" + String(p)
}

function formatUrl(host, port) {
  var addr = formatAddress(host, port)
  return addr ? "http://" + addr : ""
}

function isSystemPort(port, processName, host) {
  if (SYSTEM_PORTS[port]) return true
  if (port < 1024 && !processName) return true
  var proc = String(processName || "")
  if (SYSTEM_PROCESSES[proc]) return true
  if (host === "127.0.0.53" || host === "127.0.0.54") return true
  return false
}

// Classify a listening port without probing it over the network:
//   "system"   - OS daemon (DNS, CUPS, SSH, etc.)
//   "internal" - local RPC / editor / agent / desktop app socket (not a web app)
//   "ai"       - local LLM / inference API server (usually returns 404 on "/")
//   "db"       - database / cache / message broker (not HTTP)
//   "dev"      - likely web / HTTP dev server (safe to open in browser)
function classifyPort(port, processName, host) {
  if (isSystemPort(port, processName, host)) return "system"

  var procLower = String(processName || "").toLowerCase()
  if (matchesAny(procLower, AI_PROCESS_PATTERNS) || AI_PORTS[port]) return "ai"
  if (matchesAny(procLower, DB_PROCESS_PATTERNS) || DB_PORTS[port]) return "db"
  if (matchesAny(procLower, INTERNAL_PROCESS_PATTERNS)) return "internal"
  if (WEB_DEV_PORTS[port] || matchesAny(procLower, WEB_DEV_PROCESS_PATTERNS)) return "dev"

  // Ephemeral Linux ports (>= 32768) owned by unknown processes are almost always IPC/RPC
  if (port >= 32768) return "internal"

  return "dev"
}

function isOpenableKind(kind) {
  return kind === "dev"
}

function isDefaultVisibleKind(kind) {
  return kind === "dev" || kind === "ai" || kind === "db"
}

function copyTargetFor(kind, host, port) {
  if (kind === "dev" || kind === "ai") return formatUrl(host, port)
  return formatAddress(host, port)
}

function extractProcessInfo(line) {
  var match = line.match(/users:\(\("([^"]{1,64})",pid=(\d+)/)
  if (!match) return { process: "", pid: 0 }
  var pid = Number(match[2])
  return {
    process: clampString(match[1], 64),
    pid: isValidPid(pid) ? pid : 0
  }
}

function kindSortOrder(kind) {
  if (kind === "dev") return 0
  if (kind === "ai") return 1
  if (kind === "db") return 2
  if (kind === "internal") return 3
  return 4
}

function normalizeScannedEntries(rawEntries) {
  var list = Array.isArray(rawEntries) ? rawEntries : []
  var seen = {}
  var results = []

  for (var i = 0; i < list.length; i++) {
    var entry = list[i]
    if (!entry) continue

    var port = Number(entry.port)
    if (!isValidPort(port)) continue

    var host = clampString(entry.host || "", 64)
    var pid = isValidPid(entry.pid) ? Number(entry.pid) : 0
    var key = String(port) + "|" + String(pid)
    if (seen[key]) continue
    seen[key] = true

    var url = formatUrl(host, port)
    if (!url) continue

    var processName = clampString(entry.process || "", 64)
    var comm = typeof entry.comm === "string" ? entry.comm.slice(0, 64) : ""
    var startTime = /^\d+$/.test(String(entry.startTime || "")) ? String(entry.startTime) : ""
    var rssKb = Number(entry.rssKb)
    if (!isFinite(rssKb) || rssKb < 0) rssKb = 0

    var kind = classifyPort(port, processName, host)

    results.push({
      port: port,
      host: host,
      displayHost: formatHostForDisplay(host),
      url: url,
      copyValue: copyTargetFor(kind, host, port),
      process: processName,
      comm: comm,
      pid: pid,
      startTime: startTime,
      rssKb: Math.floor(rssKb),
      kind: kind,
      openable: isOpenableKind(kind),
      isSystem: kind === "system"
    })

    if (results.length >= MAX_PORTS) break
  }

  results.sort(function(a, b) {
    var ka = kindSortOrder(a.kind)
    var kb = kindSortOrder(b.kind)
    if (ka !== kb) return ka - kb
    if (a.port !== b.port) return a.port - b.port
    return a.pid - b.pid
  })

  return results
}

function hasVerifiedIdentity(portItem) {
  return !!(
    portItem &&
    isValidPid(portItem.pid) &&
    isValidPort(portItem.port) &&
    /^\d+$/.test(String(portItem.startTime || ""))
  )
}

function matchesConfirmIdentity(portItem, confirmPid, confirmPort, confirmStartTime, confirmComm) {
  if (!hasVerifiedIdentity(portItem)) return false
  if (!confirmStartTime) return false
  return (
    portItem.pid === confirmPid &&
    portItem.port === confirmPort &&
    String(portItem.startTime) === String(confirmStartTime) &&
    String(portItem.comm || "") === String(confirmComm || "")
  )
}

function parseSsOutput(rawText) {
  var text = String(rawText || "")
  if (!text) return []

  var lines = text.split(/\r?\n/)
  var seen = {}
  var results = []

  for (var i = 0; i < lines.length; i++) {
    var line = lines[i].trim()
    if (!line || line.indexOf("LISTEN") !== 0) continue

    var parts = line.split(/\s+/)
    if (parts.length < 4) continue

    var ep = parseLocalEndpoint(parts[3])
    if (!ep) continue

    var info = extractProcessInfo(line)
    var key = String(ep.port) + "|" + String(info.pid)
    if (seen[key]) continue
    seen[key] = true

    var url = formatUrl(ep.host, ep.port)
    if (!url) continue

    var kind = classifyPort(ep.port, info.process, ep.host)

    results.push({
      port: ep.port,
      host: ep.host,
      displayHost: formatHostForDisplay(ep.host),
      url: url,
      copyValue: copyTargetFor(kind, ep.host, ep.port),
      process: info.process,
      comm: "",
      pid: info.pid,
      startTime: "",
      rssKb: 0,
      kind: kind,
      openable: isOpenableKind(kind),
      isSystem: kind === "system"
    })

    if (results.length >= MAX_PORTS) break
  }

  results.sort(function(a, b) {
    var ka = kindSortOrder(a.kind)
    var kb = kindSortOrder(b.kind)
    if (ka !== kb) return ka - kb
    if (a.port !== b.port) return a.port - b.port
    return a.pid - b.pid
  })

  return results
}

function parsePsMemory(rawText) {
  var map = {}
  var lines = String(rawText || "").split(/\r?\n/)
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i].trim()
    if (!line) continue
    var parts = line.split(/\s+/)
    if (parts.length < 2) continue
    var pid = Number(parts[0])
    var rssKb = Number(parts[1])
    if (!isValidPid(pid) || !isFinite(rssKb) || rssKb < 0) continue
    map[pid] = Math.floor(rssKb)
  }
  return map
}

function formatMemory(rssKb) {
  var kb = Number(rssKb) || 0
  if (kb <= 0) return ""
  if (kb >= 1048576) return (kb / 1048576).toFixed(1) + " GB"
  if (kb >= 1024) return Math.round(kb / 1024) + " MB"
  return Math.round(kb) + " KB"
}

function badgeForKind(kind) {
  if (kind === "ai") return "api"
  if (kind === "db") return "db"
  if (kind === "internal") return "rpc"
  if (kind === "system") return "sys"
  return "web"
}

function filterPorts(ports, query, showAll) {
  var list = Array.isArray(ports) ? ports : []
  var q = String(query || "").trim().toLowerCase()
  var out = []

  for (var i = 0; i < list.length; i++) {
    var item = list[i]
    if (!item) continue
    var kind = item.kind || (item.isSystem ? "system" : "dev")
    if (!showAll && !isDefaultVisibleKind(kind)) continue

    if (q) {
      var portMatch = String(item.port).indexOf(q) >= 0
      var procMatch = String(item.process || "").toLowerCase().indexOf(q) >= 0
      var hostMatch = String(item.displayHost || "").toLowerCase().indexOf(q) >= 0
      var kindMatch = String(kind).toLowerCase().indexOf(q) >= 0 || badgeForKind(kind).indexOf(q) >= 0
      var pidMatch = item.pid > 0 && String(item.pid).indexOf(q) >= 0
      if (!portMatch && !procMatch && !hostMatch && !kindMatch && !pidMatch) continue
    }

    out.push(item)
  }

  return out
}

function countDevPorts(ports) {
  var list = Array.isArray(ports) ? ports : []
  var count = 0
  for (var i = 0; i < list.length; i++) {
    if (!list[i]) continue
    var kind = list[i].kind || (list[i].isSystem ? "system" : "dev")
    if (isDefaultVisibleKind(kind)) count++
  }
  return count
}
