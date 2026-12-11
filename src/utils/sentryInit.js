import logger from "./logger";

const os = require("os");

const isMain = process.type === "browser";
const processType = isMain ? "main" : "background-process";

const sentry = isMain
  ? require("@sentry/electron/main")
  : require("@sentry/electron/renderer");

// RQ-6209: the home directory holds the OS username, often the person's real
// name. Match the native, forward-slash and file-URL forms (Windows differs).
const HOME_PATTERNS = (() => {
  const home = os.homedir();
  if (!home || home.length < 3) return [];
  const slashed = home.replace(/\\/g, "/");
  return [...new Set([home, slashed, encodeURI(slashed)])].map(
    (form) =>
      new RegExp(
        JSON.stringify(form)
          .slice(1, -1)
          .replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
        "gi"
      )
  );
})();

function stripHomeDir(event) {
  const json = HOME_PATTERNS.reduce(
    (text, pattern) => text.replace(pattern, "~"),
    JSON.stringify(event)
  );
  return JSON.parse(json);
}

// RQ-6209: only real crashes leave the machine. captureException calls (here
// and in @requestly/requestly-proxy, which shares this init) are marked
// handled; uncaught errors and rejections are not. The SDK reports a crashed
// child or renderer process as a fixed message with no exception.
const PROCESS_GONE = /^'[\w -]+' process exited with '[\w-]+'$/;
const isCrash = (event) =>
  (event.exception?.values || []).some((v) => v.mechanism?.handled === false) ||
  (!event.exception && PROCESS_GONE.test(event.message || ""));

try {
  const sentryConfig = {
    dsn: "https://47cb67fb392b46e0b0fa6607f7fa204b@o407023.ingest.sentry.io/5275504",
    environment: process.env.NODE_ENV || "production",
    initialScope: {
      tags: {
        process: processType,
        electron_version: process.versions.electron,
        chrome_version: process.versions.chrome,
        node_version: process.versions.node,
      },
    },
    // RQ-6209: breadcrumbs carry console output, request URLs and clicks.
    maxBreadcrumbs: 0,
    // RQ-6209: a minidump is raw process memory (intercepted bodies, cookies,
    // tokens) and cannot be redacted.
    // Without minidumps, report crashed and out-of-memory processes as plain
    // messages (the SDK default reports only the other exit reasons).
    integrations: (integrations) =>
      integrations
        .filter((i) => i.name !== "SentryMinidump")
        .map((i) =>
          isMain && i.name === "ChildProcess"
            ? sentry.childProcessIntegration({
                events: [
                  "abnormal-exit",
                  "launch-failed",
                  "integrity-failure",
                  "crashed",
                  "oom",
                ],
              })
            : i
        ),
    beforeSend(event, _hint) {
      if (!isCrash(event)) return null;

      // Add process context to all events
      if (event.tags) {
        event.tags.process_type = processType;
      } else {
        event.tags = { process_type: processType };
      }

      // Add app version if available (only in main process)
      try {
        if (isMain) {
          let appVersion = null;

          if (process.env.NODE_ENV === "development") {
            // eslint-disable-next-line global-require
            appVersion = require("../../package.json").version;
          } else {
            // eslint-disable-next-line global-require
            const { app } = require("electron");
            if (app) {
              appVersion = app.getVersion();
            }
          }

          event.tags.app_version = appVersion;
        }
      } catch (e) {
        // Ignore if app is not available
      }
      // RQ-6209: without this, Sentry infers and stores the IP address.
      event.sdk = {
        ...event.sdk,
        settings: { ...event.sdk?.settings, infer_ip: "never" },
      };
      if (event.user) delete event.user.ip_address;
      // Sentry looks up the city from the connection IP unless the event already has a location.
      event.user = { ...event.user, geo: {} };
      return stripHomeDir(event);
    },
  };

  // RQ-6209: developer machines must not report.
  if (process.env.NODE_ENV !== "development") {
    sentry.init(sentryConfig);
  }
} catch (error) {
  logger.error("[Sentry] Failed to initialize:", error);
}
