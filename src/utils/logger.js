// utils/logger.js
//
// v13.48.0 (WORK-ORDER-2026-12-01-04 L1): the stream a line is written to
// follows the line's own level.
//
// Every line used to go to stderr, so that nothing could corrupt the MCP
// stdio stream, which is stdout. That is right for the stdio server
// (src/index.js) and wrong for the HTTP server (src/server-http.js), whose
// stdout carries no protocol: the log platform sets a line's severity from the
// stream, so every routine "[INFO] [/tool-call] dispatching" line was filed as
// severity error, and a uniformly red log cannot be filtered for the real
// errors (the statement timeouts in the same window were invisible in it).
//
// Now: under the HTTP transport, debug and info lines go to stdout and warn
// and error lines to stderr. Under the stdio transport everything still goes
// to stderr (stdout is the protocol). The transport is the entry point's: the
// HTTP server is detected from the process's own script (server-http.js), and
// LOG_TRANSPORT=http|stdio overrides the detection; setLogTransport sets it
// explicitly.

const LEVELS = { debug: 0, info: 1, warn: 2, error: 3 };
const currentLevel = LEVELS[process.env.LOG_LEVEL || "info"] ?? LEVELS.info;

/**
 * The transport a process logs under, from its entry script and environment. Pure.
 * @param {string|undefined} entry   process.argv[1]
 * @param {Record<string, string|undefined>} [env]
 * @returns {"http"|"stdio"}
 */
export function transportFor(entry, env = {}) {
  const forced = String(env.LOG_TRANSPORT || "").trim().toLowerCase();
  if (forced === "http" || forced === "stdio") return forced;
  return /(^|[\\/])server-http\.js$/.test(String(entry || "")) ? "http" : "stdio";
}

let transport = transportFor(process.argv[1], process.env);

/**
 * Set the transport explicitly (the HTTP server calls this at start, and tests use it).
 * @param {"http"|"stdio"} t
 */
export function setLogTransport(t) {
  if (t !== "http" && t !== "stdio") throw new Error(`log transport must be http or stdio; received ${JSON.stringify(t)}`);
  transport = t;
}

/** @returns {"http"|"stdio"} */
export function logTransport() {
  return transport;
}

/**
 * Which stream a line of this level is written to, under a transport. Pure.
 * @param {string} level
 * @param {"http"|"stdio"} t
 * @returns {"stdout"|"stderr"}
 */
export function streamFor(level, t) {
  if (t !== "http") return "stderr";
  return (LEVELS[level] ?? LEVELS.error) >= LEVELS.warn ? "stderr" : "stdout";
}

/**
 * @param {"debug"|"info"|"warn"|"error"} level
 * @param {string} message
 * @param {*} [data]
 */
export function log(level, message, data) {
  if ((LEVELS[level] ?? 99) < currentLevel) return;

  const ts = new Date().toISOString();
  const prefix = `[${ts}] [${level.toUpperCase()}] [claude-connector]`;
  const line = data !== undefined
    ? `${prefix} ${message} ${typeof data === "object" ? JSON.stringify(data) : data}`
    : `${prefix} ${message}`;

  (streamFor(level, transport) === "stdout" ? process.stdout : process.stderr).write(line + "\n");
}
