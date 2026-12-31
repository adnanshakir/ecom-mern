import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { config } from "./config.js";
import { runtimeEnv } from "./env.js";

const lastPollLog = new Map();
const context = new AsyncLocalStorage();
const ranks = { debug: 10, info: 20, warn: 30, error: 40, silent: 100 };
const sensitiveKey =
  /address|postal|street|line[12]|payload|csv|phone|mobile|recipient|authorization|cookie|password|secret|token|authkey|api.?key|private.?key|otp|body|headers|mongo.*uri|serviceAccount/i;

export function sanitize(value, key = "", depth = 0) {
  if (sensitiveKey.test(key)) return "[REDACTED]";
  if (depth > 6) return "[TRUNCATED]";
  if (value instanceof Error)
    return { type: value.name, code: value.code, message: sanitize(value.message) };
  if (Array.isArray(value)) return value.slice(0, 30).map((item) => sanitize(item, "", depth + 1));
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .slice(0, 40)
        .map(([k, v]) => [k, sanitize(v, k, depth + 1)])
    );
  if (typeof value !== "string") return value;
  let text = value.slice(0, 4096);
  for (const [name, secret] of Object.entries(runtimeEnv)) {
    if (
      /(?:secret|token|password|key|mongo.*uri|service_account)/i.test(name) &&
      secret?.length >= 4
    )
      text = text.replaceAll(secret, "[REDACTED]");
  }
  return text
    .replace(/(?:https?|mongodb(?:\+srv)?):\/\/[^\s"'<>]+/gi, "[REDACTED URL]")
    .replace(/\b(?:Bearer|Basic)\s+[\w+/.=~-]+/gi, "[REDACTED AUTH]")
    .replace(/\beyJ[\w-]+\.[\w-]+\.[\w-]+\b/g, "[REDACTED]")
    .replace(/\+?\b(?:91[ ()-]*)?[6-9](?:[ ()-]*\d){9}\b/g, "[REDACTED PHONE]")
    .replace(/\b\d{6}\b/g, "[REDACTED CODE]")
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, "[REDACTED EMAIL]")
    .replace(
      /((?:authorization|cookie|password|token|secret|api[-_]?key|otp)["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^,\s;}]+)/gi,
      "$1[REDACTED]"
    );
}

export function createLogger({
  level = () => config.logLevel,
  pretty = config.appEnv === "development" && !config.isTest,
  color = Boolean(process.stdout.isTTY),
  write = (line, severity) => console[severity === "debug" ? "info" : severity](line),
} = {}) {
  return Object.fromEntries(
    Object.keys(ranks)
      .filter((name) => name !== "silent")
      .map((severity) => [
        severity,
        (event, fields = {}) => {
          if (ranks[severity] < ranks[level()]) return;
          // Logging must never break authentication or a business operation.
          try {
            const record = {
              time: new Date().toISOString(),
              level: severity,
              event: sanitize(event),
              requestId: context.getStore()?.requestId,
              ...sanitize(fields),
            };
            if (!pretty) return write(JSON.stringify(record), severity);
            const colors = { GET: 36, POST: 32, PUT: 33, PATCH: 33, DELETE: 31 };
            const method = color
              ? "\x1b[" + (colors[record.method] ?? 37) + "m" + record.method + "\x1b[0m"
              : record.method;
            const details = record.method
              ? [method, record.route, record.status, record.durationMs + "ms", record.event].join(
                  " "
                )
              : severity.toUpperCase() +
                " " +
                record.event +
                " " +
                JSON.stringify(sanitize(fields));
            const frames =
              fields.error instanceof Error
                ? String(fields.error.stack ?? "")
                    .split("\n")
                    .slice(1, 9)
                    .filter((line) => line.trimStart().startsWith("at "))
                    .map((line) => sanitize(line))
                    .join("\n")
                : "";
            write(
              [record.time.slice(11, 19), details, record.requestId].filter(Boolean).join(" ") +
                (frames ? "\n" + frames : ""),
              severity
            );
          } catch {
            /* sink unavailable */
          }
        },
      ])
  );
}

export const logger = createLogger();
export const logFailure = (error) => logger.error("operation.failed", { error });

export function requestLogging(req, res, next) {
  // Generate locally rather than trusting arbitrary client-controlled log identifiers.
  const requestId = randomUUID();
  const started = performance.now();
  res.set("X-Request-ID", requestId);
  context.run({ requestId }, () => {
    res.on("finish", () => {
      // Route patterns avoid logging customer IDs, phone numbers or query values.
      const preflight =
        req.method === "OPTIONS" &&
        Boolean(req.headers["access-control-request-method"]) &&
        Boolean(res.getHeader("Access-Control-Allow-Methods"));
      const route = req.route?.path
        ? `${req.baseUrl || ""}${req.route.path}`
        : preflight
          ? "cors.preflight"
          : res.statusCode === 404
            ? "unmatched"
            : "middleware";
      const fields = {
        requestId,
        method: req.method,
        route,
        status: res.statusCode,
        durationMs: Math.round(performance.now() - started),
      };
      if (res.statusCode >= 500) logger.error("http.completed", fields);
      else if (res.statusCode >= 400) logger.warn("http.completed", fields);
      else if (fields.durationMs >= 1500) logger.warn("http.slow", fields);
      else if (!preflight && route !== "/health") {
        const poll =
          req.method === "GET" &&
          ["/api/orders/stats", "/api/shipping/operations/alerts", "/api/dashboard/stats"].includes(
            route
          );
        const now = Date.now();
        if (!poll || now - (lastPollLog.get(route) ?? 0) >= 60000) {
          if (poll) lastPollLog.set(route, now);
          logger.debug("http.completed", fields);
        }
      }
    });
    next();
  });
}

export function startupSummary() {
  logger.info("application.startup", {
    appEnv: config.appEnv,
    nodeEnv: config.nodeEnv,
    automatedRunner: config.isTest,
    smsProvider: config.sms.provider,
    paymentMode: config.razorpay.mode,
    shippingMode: config.shipping.mode,
    schedulerDisabled: config.isTest || config.schedulerDisabled,
    trustedProxyHops: config.trustedProxyHops,
    allowedOriginCount: config.allowedOrigins.length,
    secureCookies: config.betterAuth.cookieAttributes.secure,
    sameSite: config.betterAuth.cookieAttributes.sameSite,
    cookieScope: "host-only; path=/; httpOnly",
    logLevel: config.logLevel,
  });
}
