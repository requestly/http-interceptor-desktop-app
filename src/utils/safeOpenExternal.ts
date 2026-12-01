import { shell } from "electron";
import { fileURLToPath } from "url";

/**
 * Opens a link that came from the web app without handing arbitrary URLs to the OS.
 *
 * shell.openExternal launches whatever handler the OS has for a scheme: ms-msdt: (Follina), smb:// (sends the
 * Windows login hash), file:///…/Some.app or a script (runs it), any custom app scheme. Electron's guidance is to
 * never pass untrusted content to it (RQ-3122, RQ-7001, RQ-7006, RQ-7013).
 *
 * - https:, http: and mailto: links open as before.
 * - A local file (file:/// with no host, or an absolute path) is shown in Finder / Explorer instead of opened,
 *   so nothing runs. The web app's Map Local "open" icons send these.
 * - Everything else is refused: other schemes, network paths (\\host\share, //host/x, file://host/x),
 *   relative paths and non-strings.
 */

export type ExternalLinkAction =
  | { kind: "open"; url: string }
  | { kind: "reveal"; path: string }
  | { kind: "refuse"; reason: string };

const OPEN_PROTOCOLS = new Set(["https:", "http:", "mailto:"]);

// \\host\share, //host/share, and \\?\UNC\… all start with two slashes of either kind.
const isNetworkPath = (p: string) => /^[\\/]{2}/.test(p);
const isWindowsDrivePath = (p: string) => /^[a-zA-Z]:[\\/]/.test(p);

// The bundled Node (24) accepts { windows }; @types/node 17 in this repo predates the option.
const fileUrlToPath = fileURLToPath as unknown as (url: string, options?: { windows?: boolean }) => string;

export function classifyExternalLink(
  link: unknown,
  platform: string = process.platform
): ExternalLinkAction {
  if (typeof link !== "string" || link.trim() === "") {
    return { kind: "refuse", reason: "not a link" };
  }
  if (isNetworkPath(link)) {
    return { kind: "refuse", reason: "network path" };
  }
  const isWindows = platform === "win32";
  if (isWindows ? isWindowsDrivePath(link) : link.startsWith("/")) {
    return { kind: "reveal", path: link };
  }

  let url: URL;
  try {
    url = new URL(link);
  } catch {
    return { kind: "refuse", reason: "not a URL or an absolute path" };
  }

  if (OPEN_PROTOCOLS.has(url.protocol)) {
    return { kind: "open", url: url.href };
  }
  if (url.protocol === "file:") {
    if (url.hostname !== "" && url.hostname !== "localhost") {
      return { kind: "refuse", reason: "file URL on another host" };
    }
    let filePath: string;
    try {
      filePath = fileUrlToPath(url.href, { windows: isWindows });
    } catch {
      return { kind: "refuse", reason: "invalid file URL" };
    }
    if (isNetworkPath(filePath)) {
      return { kind: "refuse", reason: "network path" };
    }
    return { kind: "reveal", path: filePath };
  }
  return { kind: "refuse", reason: `scheme ${url.protocol} is not allowed` };
}

export function safeOpenExternal(link: unknown): void {
  const action = classifyExternalLink(link);
  if (action.kind === "open") {
    shell.openExternal(action.url).catch((error) => {
      console.warn(`[safeOpenExternal] could not open link: ${error}`);
    });
    return;
  }
  if (action.kind === "reveal") {
    shell.showItemInFolder(action.path);
    return;
  }
  console.warn(`[safeOpenExternal] refused to open link: ${action.reason}`);
}
