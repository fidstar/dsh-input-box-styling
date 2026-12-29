/**
 * dsh-input-box-styling — host half.
 *
 * All visible behavior lives in lib/client.js (browser). The host entry only
 * puts this package on the cordis tree so DSH discovers and serves the client
 * bundle. Keep apply() silent and non-throwing.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const PACKAGE_ID = "dsh-input-box-styling";

function auditClientBundle() {
  try {
    const bundle = readFileSync(fileURLToPath(new URL("./client.js", import.meta.url)), "utf8");
    if (!bundle.includes("__ModuleLoader__.load") || !bundle.includes(PACKAGE_ID)) {
      // No logging noise during normal startup: a warning here usually means a
      // broken package install, not a recoverable UI condition.
      console.warn(`[${PACKAGE_ID}] client bundle looks incomplete`);
    }
  } catch {
    /* never make host startup depend on the optional visual layer */
  }
}

export function apply() {
  auditClientBundle();
}

export default { apply };
