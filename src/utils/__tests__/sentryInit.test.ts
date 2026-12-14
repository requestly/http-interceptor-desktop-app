/**
 * NOTE ON RUNNING THIS FILE
 *
 * The repo's jest config transforms with `ts-jest`, which is not installed (see
 * src/main/__tests__/storage-action-gate.test.ts). For RQ-6209 this file was run
 * out-of-band with jest 29 + ts-jest; the command and output are in the PR.
 */
import * as os from "os";

const mockInit = jest.fn();

jest.mock("@sentry/electron/main", () => ({
  init: (config: unknown) => mockInit(config),
  childProcessIntegration: (o: unknown) => ({ name: "ChildProcess", o }),
}));
jest.mock("@sentry/electron/renderer", () => ({
  init: (config: unknown) => mockInit(config),
}));
jest.mock("../logger", () => ({ __esModule: true, default: { error: jest.fn() } }));
jest.mock("electron", () => ({ app: { getVersion: () => "1.0.0" } }));

const HOME = os.homedir();
const originalType = process.type;

type SentryConfig = {
  beforeSend: (event: any, hint: unknown) => any;
  integrations: (defaults: { name: string }[]) => { name: string }[];
  [key: string]: unknown;
};

function loadConfig(processType: string): SentryConfig {
  Object.defineProperty(process, "type", { value: processType, configurable: true });
  mockInit.mockClear();
  jest.isolateModules(() => {
    require("../sentryInit");
  });
  return mockInit.mock.calls[mockInit.mock.calls.length - 1][0];
}

afterEach(() => {
  Object.defineProperty(process, "type", { value: originalType, configurable: true });
});

const crash = (value: string, handled: boolean) => ({
  exception: { values: [{ type: "Error", value, mechanism: { type: "x", handled } }] },
});

test("drops handled (custom captureException) events in both processes", () => {
  for (const p of ["browser", "renderer"]) {
    expect(loadConfig(p).beforeSend(crash("boom", true), {})).toBeNull();
  }
});

test("drops events with no exception (captureMessage)", () => {
  expect(loadConfig("browser").beforeSend({ message: "hi" }, {})).toBeNull();
});

test("keeps unhandled crashes and tags them", () => {
  const out = loadConfig("browser").beforeSend(crash("boom", false), {});
  expect(out.exception.values[0].value).toBe("boom");
  expect(out.tags.process_type).toBe("main");
});

test("keeps a crash when only a linked cause is marked unhandled", () => {
  const event = {
    exception: {
      values: [
        { value: "cause", mechanism: { handled: true } },
        { value: "top", mechanism: { handled: false } },
      ],
    },
  };
  expect(loadConfig("renderer").beforeSend(event, {})).not.toBeNull();
});

test("replaces the home directory in every field of a kept crash", () => {
  const event = {
    ...crash(`ENOENT: open '${HOME}/.zshrc'`, false),
    extra: { path: `${HOME}/a.har` },
  };
  const s = JSON.stringify(loadConfig("renderer").beforeSend(event, {}));
  expect(s).not.toContain(HOME);
  expect(s).toContain("~/.zshrc");
  expect(s).toContain("~/a.har");
});

test("replaces Windows home paths in backslash, slash and URL forms", () => {
  const spy = jest.spyOn(require("os"), "homedir").mockReturnValue("C:\\Users\\John Doe");
  try {
    const event = crash(
      "C:\\Users\\John Doe\\x.js | C:/Users/John Doe/y.js | file:///C:/Users/John%20Doe/z.js",
      false
    );
    const s = JSON.stringify(loadConfig("browser").beforeSend(event, {}));
    expect(s).not.toContain("John");
  } finally {
    spy.mockRestore();
  }
});

test("turns off breadcrumbs, tracing and replay", () => {
  const c = loadConfig("browser");
  expect(c.maxBreadcrumbs).toBe(0);
  expect(c).not.toHaveProperty("tracesSampleRate");
  expect(c).not.toHaveProperty("replaysSessionSampleRate");
  expect(c).not.toHaveProperty("replaysOnErrorSampleRate");
});

test("drops the minidump integration", () => {
  const names = loadConfig("browser")
    .integrations([{ name: "SentryMinidump" }, { name: "Dedupe" }])
    .map((i) => i.name);
  expect(names).toEqual(["Dedupe"]);
});

test("development skips init", () => {
  const env = process.env.NODE_ENV;
  process.env.NODE_ENV = "development";
  mockInit.mockClear();
  try {
    jest.isolateModules(() => {
      require("../sentryInit");
    });
    expect(mockInit).not.toHaveBeenCalled();
  } finally {
    process.env.NODE_ENV = env;
  }
});

test("tells Sentry not to infer or store the IP address", () => {
  const event = { ...crash("boom", false), user: { ip_address: "{{auto}}", id: "u1" } };
  const out = loadConfig("renderer").beforeSend(event, {});
  expect(out.sdk.settings.infer_ip).toBe("never");
  expect(out.user).not.toHaveProperty("ip_address");
  expect(out.user.id).toBe("u1");
});

test("sends an empty location so Sentry does not look up the city", () => {
  expect(loadConfig("main").beforeSend(crash("boom", false), {}).user.geo).toEqual({});
});

test("keeps the SDK's own process-crash messages, but no other message", () => {
  const c = loadConfig("browser");
  expect(c.beforeSend({ message: "'GPU' process exited with 'crashed'", level: "fatal" }, {})).not.toBeNull();
  expect(c.beforeSend({ message: "'renderer' process exited with 'oom'" }, {})).not.toBeNull();
  expect(c.beforeSend({ message: "user a@b.co did 'x' process exited with 'y' later" }, {})).toBeNull();
});

test("main reports crashed and out-of-memory processes as messages, since minidumps are off", () => {
  const out = loadConfig("browser").integrations([{ name: "ChildProcess" }, { name: "SentryMinidump" }]) as any[];
  expect(out.map((i) => i.name)).toEqual(["ChildProcess"]);
  expect(out[0].o.events).toEqual(expect.arrayContaining(["crashed", "oom", "abnormal-exit"]));
});
