/**
 * NOTE ON RUNNING THIS FILE
 *
 * The repo's jest config transforms with `ts-jest`, which is not installed (see
 * src/main/__tests__/storage-action-gate.test.ts). For this change the file was run
 * with jest 27 and a TypeScript transform outside the repo; output is in the PR.
 */

// The mock is declared before the import so it applies with or without jest.mock hoisting.
const mockOpenExternal = jest.fn(() => Promise.resolve());
const mockShowItemInFolder = jest.fn();
jest.mock("electron", () => ({
  shell: {
    openExternal: (...args: unknown[]) => mockOpenExternal(...(args as [])),
    showItemInFolder: (...args: unknown[]) => mockShowItemInFolder(...(args as [])),
  },
}));

import { classifyExternalLink, safeOpenExternal } from "../safeOpenExternal";

const open = (url: string) => ({ kind: "open", url });
const reveal = (path: string) => ({ kind: "reveal", path });

describe("classifyExternalLink: web links open", () => {
  it.each([
    ["https://docs.requestly.com/desktop-app/setup/terminal", "https://docs.requestly.com/desktop-app/setup/terminal"],
    ["https://requestly.com/desktop?utm_source=app", "https://requestly.com/desktop?utm_source=app"],
    ["http://example.com/x", "http://example.com/x"],
    ["mailto:support@requestly.io", "mailto:support@requestly.io"],
    ["HTTPS://Example.com", "https://example.com/"],
  ])("%s", (link, url) => {
    expect(classifyExternalLink(link, "darwin")).toEqual(open(url));
    expect(classifyExternalLink(link, "win32")).toEqual(open(url));
  });
});

describe("classifyExternalLink: other schemes are refused", () => {
  it.each([
    "ms-msdt:/id PCWDiagnostic /skip force",
    "smb://attacker.example/share",
    "afp://attacker.example/share",
    "javascript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "vscode://file/etc/passwd",
    "search-ms:query=x&crumb=location:\\\\attacker\\share",
    "  ms-msdt:/id PCWDiagnostic",
  ])("%s", (link) => {
    expect(classifyExternalLink(link, "darwin").kind).toBe("refuse");
    expect(classifyExternalLink(link, "win32").kind).toBe("refuse");
  });
});

describe("classifyExternalLink: local files are revealed, not opened", () => {
  it("macOS: Map Local (Redirect) file URL", () => {
    expect(classifyExternalLink("file:///Users/me/mocks/data.json", "darwin")).toEqual(reveal("/Users/me/mocks/data.json"));
  });
  it("macOS: file URL with spaces", () => {
    expect(classifyExternalLink("file:///Users/me/my%20mocks/a%20b.json", "darwin")).toEqual(reveal("/Users/me/my mocks/a b.json"));
  });
  it("macOS: Map Local (Modify Response) bare path", () => {
    expect(classifyExternalLink("/Users/me/mocks/data.json", "darwin")).toEqual(reveal("/Users/me/mocks/data.json"));
  });
  it("macOS: an app bundle is revealed, never launched", () => {
    expect(classifyExternalLink("file:///System/Applications/Calculator.app", "darwin")).toEqual(reveal("/System/Applications/Calculator.app"));
  });
  it("file://localhost/ is local", () => {
    expect(classifyExternalLink("file://localhost/Users/me/a.json", "darwin")).toEqual(reveal("/Users/me/a.json"));
  });
  it("Windows: file URL", () => {
    expect(classifyExternalLink("file:///C:/Users/me/mocks/data.json", "win32")).toEqual(reveal("C:\\Users\\me\\mocks\\data.json"));
  });
  it("Windows: Map Local (Redirect) builds file://C:\\…", () => {
    expect(classifyExternalLink("file://C:\\Users\\me\\mocks\\data.json", "win32")).toEqual(reveal("C:\\Users\\me\\mocks\\data.json"));
  });
  it("Windows: Map Local (Modify Response) bare drive path", () => {
    expect(classifyExternalLink("C:\\Users\\me\\mocks\\data.json", "win32")).toEqual(reveal("C:\\Users\\me\\mocks\\data.json"));
  });
});

describe("classifyExternalLink: network and relative paths are refused", () => {
  it.each([
    ["\\\\attacker.example\\share\\x.json", "win32"],
    ["\\\\attacker.example\\share\\x.json", "darwin"],
    ["\\\\?\\UNC\\attacker.example\\share\\x.json", "win32"],
    ["//attacker.example/share/x.json", "win32"],
    ["//attacker.example/share/x.json", "darwin"],
    ["file://attacker.example/share/x.json", "win32"],
    ["file://attacker.example/share/x.json", "darwin"],
    ["file:////attacker.example/share/x.json", "win32"],
    ["mock.json", "darwin"],
    ["./mock.json", "win32"],
    ["/Users/me/a.json", "win32"],
  ])("%s on %s", (link, platform) => {
    expect(classifyExternalLink(link, platform).kind).toBe("refuse");
  });
});

describe("classifyExternalLink: non-links", () => {
  it.each([undefined, null, 42, {}, "", "   "])("%p", (link) => {
    expect(classifyExternalLink(link, "darwin").kind).toBe("refuse");
  });
});

describe("safeOpenExternal", () => {
  beforeEach(() => {
    mockOpenExternal.mockClear();
    mockShowItemInFolder.mockClear();
    jest.spyOn(console, "warn").mockImplementation(() => {});
  });

  it("opens web links", () => {
    safeOpenExternal("https://docs.requestly.com/");
    expect(mockOpenExternal).toHaveBeenCalledWith("https://docs.requestly.com/");
    expect(mockShowItemInFolder).not.toHaveBeenCalled();
  });

  it("reveals local files instead of opening them", () => {
    const link = process.platform === "win32" ? "C:\\Users\\me\\a.json" : "/Users/me/a.json";
    safeOpenExternal(link);
    expect(mockShowItemInFolder).toHaveBeenCalledWith(link);
    expect(mockOpenExternal).not.toHaveBeenCalled();
  });

  it("refuses everything else without touching the OS", () => {
    safeOpenExternal("ms-msdt:/id PCWDiagnostic");
    safeOpenExternal("smb://attacker.example/share");
    safeOpenExternal("\\\\attacker.example\\share");
    expect(mockOpenExternal).not.toHaveBeenCalled();
    expect(mockShowItemInFolder).not.toHaveBeenCalled();
    expect(console.warn).toHaveBeenCalledTimes(3);
  });
});
