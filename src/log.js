// Log lines as "time level Area: what". Secrets never reach the output.

const ORDER = { debug: 10, info: 20, warning: 30, error: 40 };

export function redact(text, secrets) {
  let out = String(text);
  for (const secret of secrets) {
    if (secret) out = out.split(secret).join("***");
  }
  // A token inside a URL or header that is not one of the known secrets.
  return out.replace(/(access_token|Bearer|token)(["'=:\s]+)[A-Za-z0-9._-]{20,}/g, "$1$2***");
}

export function createLog({ level = "info", secrets = [], write = (line) => process.stdout.write(line) } = {}) {
  const threshold = ORDER[level] ?? ORDER.info;
  const emit = (name, area, message) => {
    if (ORDER[name] < threshold) return;
    write(`${new Date().toISOString()} ${name.toUpperCase().padEnd(7)} ${area}: ${redact(message, secrets)}\n`);
  };
  return {
    debug: (area, message) => emit("debug", area, message),
    info: (area, message) => emit("info", area, message),
    warning: (area, message) => emit("warning", area, message),
    error: (area, message) => emit("error", area, message),
  };
}
