/** Preserve automatic startup for existing LM Studio installations. */
export function startLMStudio(url: URL, setting?: string) {
  if (url.protocol !== "http:" || !["127.0.0.1", "localhost"].includes(url.hostname) || !url.port) return false;
  if (setting !== undefined) return setting === "true";
  return url.port === "1234" && /^\/v1\/?$/.test(url.pathname);
}

/** A loopback server can still forward requests. Only describe the endpoint. */
export function serverLabel(url: URL) {
  const local = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  return local ? "Local server" : url.host;
}

/** This computer or the own network, where servers often have no certificate. */
export function isPrivateHost(hostname: string) {
  if (/^\d+\.\d+\.\d+\.\d+$/.test(hostname)) return /^(127|10|192\.168|172\.(1[6-9]|2\d|3[01])|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\./.test(hostname);
  if (hostname.startsWith("[")) return hostname === "[::1]" || /^\[f[cd]/.test(hostname);
  return !hostname.includes(".") || /\.(local|lan|internal|localhost|home\.arpa|fritz\.box)$/.test(hostname);
}
