import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { roomIdForCwd } from "../rooms.js";
export class AddressError extends Error {
    constructor(message) {
        super(message);
        this.name = "AddressError";
    }
}
/**
 * Parses a mesh address. A `:` separates a remote `<label>` from its `/path`;
 * with no `:` the whole string is a local absolute path (decisão fixada:
 * "Sem ':' → local"). Both the local path and the remote path must be
 * absolute — the folder is the canonical route.
 */
export function parseAddress(raw) {
    const trimmed = raw.trim();
    if (!trimmed)
        throw new AddressError("empty address");
    const colon = trimmed.indexOf(":");
    if (colon === -1) {
        if (!isAbsolute(trimmed)) {
            throw new AddressError(`local address must be an absolute path: ${trimmed}`);
        }
        return { kind: "local", path: trimmed };
    }
    const label = trimmed.slice(0, colon);
    const path = trimmed.slice(colon + 1);
    if (!label)
        throw new AddressError(`remote address missing label: ${trimmed}`);
    if (!path)
        throw new AddressError(`remote address missing path: ${trimmed}`);
    if (!isAbsolute(path)) {
        throw new AddressError(`remote address path must be absolute: ${trimmed}`);
    }
    return { kind: "remote", label, path };
}
/** Directory holding inbox sockets, resolved at call time (not module load) so
 *  tests can redirect it via `REMOTE_PI_HOME` — the same override `cwd_lock`
 *  honors. Kept OUT of the cwd: `sun_path` is capped at 104 chars on macOS
 *  (EINVAL at ≥105), so a socket nested inside a deep cwd would overflow. */
function socksDir() {
    const root = process.env["REMOTE_PI_HOME"] || homedir();
    return join(root, ".pi", "remote-pi", "socks");
}
/**
 * The inbox socket path for a folder. Single source of truth shared by the
 * inbox server (its own socket) and the send client (a local peer's socket).
 *
 * `~/.pi/remote-pi/socks/<roomId>.sock`, where `roomId = roomIdForCwd(folder)`
 * (`sha256(realpath(folder))[:12]` — the same hash `cwd_lock` uses). The folder
 * is the address; the hash is only the file name. `realpath` canonicalization
 * means `/a` and a symlink to `/a` map to the same socket.
 */
export function apiSockPath(folderPath) {
    return join(socksDir(), `${roomIdForCwd(folderPath)}.sock`);
}
//# sourceMappingURL=address.js.map