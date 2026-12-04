/**
 * @jest-environment node
 *
 * NOTE ON RUNNING THIS FILE
 *
 * The repo's jest config transforms with `ts-jest`, which is not installed (see
 * src/main/__tests__/storage-action-gate.test.ts). For this change the file was run
 * with jest 27 and a TypeScript transform outside the repo; output is in the PR.
 *
 * RQ-3128, RQ-3132: the helper socket the browser extension uses must accept only a
 * browser extension (by Origin) on this machine (127.0.0.1), and must keep working for it.
 */

// The mocks are declared before the import so they apply with or without jest.mock hoisting.
const mockInvoke = jest.fn((..._args: unknown[]) => Promise.resolve());
const mockInstallCert = jest.fn((..._args: unknown[]) => Promise.resolve());
jest.mock("electron", () => ({ ipcRenderer: { invoke: (...a: unknown[]) => mockInvoke(...a) } }));
jest.mock("renderer/config", () => ({ staticConfig: { ROOT_CERT_PATH: "/test/rq-ca.pem" } }), { virtual: true });
jest.mock("../apps/os/ca", () => ({ installCert: (...a: unknown[]) => mockInstallCert(...a) }));

import os from "os";
import { AddressInfo } from "net";
import WebSocket from "ws";
import { isAllowedClientOrigin, startHelperSocketServer, stopHelperSocketServer } from "../helperSocketServer";

const CHROME_EXT = "chrome-extension://mdnleldcmiljblolnjhpnblkcekpdkpa";
const FIREFOX_EXT = "moz-extension://0b5d1f8e-2c4a-4f7e-9d0a-123456789abc";

describe("isAllowedClientOrigin", () => {
  it.each([
    [CHROME_EXT],
    ["chrome-extension://ehghoapnlpepjmfbgaomdiilchcjemak"],
    [FIREFOX_EXT],
    ["CHROME-EXTENSION://MDNLELDCMILJBLOLNJHPNBLKCEKPDKPA"],
  ])("allows the browser extension origin %s", (origin) => {
    expect(isAllowedClientOrigin(origin)).toBe(true);
  });

  it.each([
    [undefined],
    [""],
    ["null"],
    ["http://127.0.0.1:8080"],
    ["https://evil.example"],
    ["http://localhost:3000"],
    ["file://"],
    ["safari-web-extension://0B5D1F8E-2C4A-4F7E-9D0A-123456789ABC"],
    ["chrome-extension://"],
    ["chrome-extension:mdnleldcmiljblolnjhpnblkcekpdkpa"],
    ["javascript:alert(1)"],
    ["not an origin"],
  ])("refuses %p", (origin) => {
    expect(isAllowedClientOrigin(origin as string | undefined)).toBe(false);
  });
});

type Outcome = { result: string; messages: Record<string, unknown>[]; socket?: WebSocket };

const clients: WebSocket[] = [];
// Connects and reports whether the handshake succeeded, plus every message received in `waitMs`.
const connect = (url: string, origin?: string, send: object[] = [], waitMs = 300): Promise<Outcome> =>
  new Promise((resolve) => {
    const ws = new WebSocket(url, origin === undefined ? {} : { origin });
    clients.push(ws);
    const messages: Record<string, unknown>[] = [];
    ws.on("message", (d) => messages.push(JSON.parse(String(d))));
    ws.on("open", () => {
      send.forEach((m) => ws.send(JSON.stringify(m)));
      setTimeout(() => resolve({ result: "accepted", messages, socket: ws }), waitMs);
    });
    ws.on("unexpected-response", (_req, res) => resolve({ result: `refused ${res.statusCode}`, messages }));
    ws.on("error", (e: NodeJS.ErrnoException) => resolve({ result: `error ${e.code || e.message}`, messages }));
  });

const listening = (server: WebSocket.Server): Promise<AddressInfo> =>
  new Promise((resolve) => {
    const a = server.address();
    if (a && typeof a === "object") resolve(a);
    else server.once("listening", () => resolve(server.address() as AddressInfo));
  });

describe("helper socket server", () => {
  let server: WebSocket.Server;
  let port: number;
  let log: jest.SpyInstance;

  beforeEach(async () => {
    (global as unknown as { window: unknown }).window = { proxy: { httpPort: 8281 } };
    mockInvoke.mockClear();
    mockInstallCert.mockClear();
    log = jest.spyOn(console, "log").mockImplementation(() => undefined);
    server = startHelperSocketServer(0);
    port = (await listening(server)).port;
  });

  afterEach(async () => {
    clients.splice(0).forEach((c) => c.terminate());
    // Let the server see each client go (its close handler logs) before stopping it.
    for (let i = 0; i < 40 && server.clients.size > 0; i++) await new Promise((r) => setTimeout(r, 25));
    await new Promise((r) => setTimeout(r, 25));
    const closed = new Promise((r) => server.once("close", r));
    stopHelperSocketServer();
    await closed;
    log.mockRestore();
  });

  it("listens on 127.0.0.1 only", () => {
    expect(server.address()).toMatchObject({ address: "127.0.0.1" });
  });

  it.each([[CHROME_EXT], [FIREFOX_EXT]])("lets the extension (%s) connect and use every action", async (origin) => {
    const out = await connect(`ws://127.0.0.1:${port}`, origin, [
      { action: "get-proxy" },
      { action: "browser-connected", appId: "existing-chrome" },
    ]);
    expect(out.result).toBe("accepted");
    expect(out.messages).toEqual([
      { type: "handshakeResponse" },
      { action: "get-proxy", proxyPort: 8281, source: "desktop-app" },
    ]);
    expect(mockInstallCert).toHaveBeenCalledWith("/test/rq-ca.pem");
    expect(mockInvoke).toHaveBeenCalledWith("browser-connected", {
      appId: "existing-chrome",
      connectedExtensionClientId: expect.stringMatching(/^127\.0\.0\.1:\d+$/),
    });

    out.socket?.send(JSON.stringify({ action: "browser-disconnected", appId: "existing-chrome" }));
    await new Promise((r) => setTimeout(r, 200));
    expect(mockInvoke).toHaveBeenCalledWith("browser-disconnected", { appId: "existing-chrome" });
  });

  it.each([
    [undefined],
    ["null"],
    ["http://127.0.0.1:8080"],
    ["https://evil.example"],
    ["http://localhost:3000"],
    ["file://"],
    ["safari-web-extension://0B5D1F8E-2C4A-4F7E-9D0A-123456789ABC"],
  ])("refuses a client with origin %p before it can send anything", async (origin) => {
    const out = await connect(`ws://127.0.0.1:${port}`, origin);
    expect(out.result).toBe("refused 401");
    expect(out.messages).toEqual([]);
    expect(server.clients.size).toBe(0);
    expect(mockInstallCert).not.toHaveBeenCalled();
    expect(mockInvoke).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith(expect.stringContaining("Helper socket refused a client with origin"));
  });

  it("is not reachable on ::1", async () => {
    const out = await connect(`ws://[::1]:${port}`, CHROME_EXT);
    expect(out.result).toMatch(/^error (ECONNREFUSED|EADDRNOTAVAIL)$/);
  });

  const lan = Object.values(os.networkInterfaces())
    .flat()
    .find((i) => i && i.family === "IPv4" && !i.internal);
  (lan ? it : it.skip)(`is not reachable on this machine's network address (${lan?.address})`, async () => {
    const out = await connect(`ws://${lan?.address}:${port}`, CHROME_EXT);
    expect(out.result).toBe("error ECONNREFUSED");
  });

  it("keeps both rules after a restart (proxy port change)", async () => {
    const first = server;
    const firstClosed = new Promise((r) => first.once("close", r));
    server = startHelperSocketServer(0);
    await firstClosed;
    port = (await listening(server)).port;
    expect(server.address()).toMatchObject({ address: "127.0.0.1" });
    expect((await connect(`ws://127.0.0.1:${port}`, "https://evil.example")).result).toBe("refused 401");
    expect((await connect(`ws://127.0.0.1:${port}`, CHROME_EXT)).result).toBe("accepted");
  });
});
