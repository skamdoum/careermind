// Offline only. Write to a NEW private directory outside the repository.
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { randomBytes } from "node:crypto";
import { digest, invitationProof, validSecret } from "../lib/auth/invitation";

const [mode, destination, selection, ...extra] = process.argv.slice(2);
const key = process.env.WAVE_ONE_LINK_KEY;
if (!validSecret(key) || !destination || !["--internal", "--participants"].includes(mode) ||
    extra.length || !/^[1-5](,[1-5])*$/.test(selection ?? "") ||
    (mode === "--internal" && selection.length !== 1)) {
  throw Error("Expected a private key, mode, new output directory and comma-separated seat numbers.");
}
const seats = selection.split(",");
if (new Set(seats).size !== seats.length) throw Error("Repeated seat.");
const path = resolve(destination);
const root = realpathSync(process.cwd());
const parent = realpathSync(dirname(path));
if (parent === root || parent.startsWith(root + "/")) throw Error("Use storage outside the repository.");
mkdirSync(path, { mode: 0o700 });
const rows = seats.map(seat => {
  const token = randomBytes(32).toString("base64url");
  const hash = digest(invitationProof(token, key));
  writeFileSync(join(path, "seat-" + seat + ".txt"),
    "https://careermind-phi.vercel.app/invite#" + token + "\n", { flag: "wx", mode: 0o600 });
  return "(" + seat + ", '" + hash + "', " + (mode === "--internal") + ")";
});
writeFileSync(join(path, "register.sql"),
  "insert into beta_access.links(seat,proof_hash,internal_test) values\n" + rows.join(",\n") + ";\n",
  { flag: "wx", mode: 0o600 });
