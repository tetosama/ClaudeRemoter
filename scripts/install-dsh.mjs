import { readFileSync, mkdirSync, writeFileSync, renameSync, lstatSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { apiMajor } from "../src/server/dsh/device.mjs";

const dir = process.env.CLAUDE_REMOTER_DEVICE_DIR || join(homedir(), ".local/share/claude-remoter/dsh");
mkdirSync(dir,{recursive:true,mode:0o700});
const stat = lstatSync(dir);
if (!stat.isDirectory() || (stat.mode & 0o077) || stat.uid !== process.getuid()) throw Error("Use a private device directory");
const code = readFileSync(new URL("../src/server/dsh/device.mjs",import.meta.url));
const sha256 = createHash("sha256").update(code).digest("hex");
function publish(name, data) {
  const temp = join(dir,randomUUID());
  writeFileSync(temp, data, {flag:"wx",mode:0o600});
  renameSync(temp,join(dir,name));
}
publish(sha256+".mjs",code);
publish("current.json", JSON.stringify({apiMajor,sha256}));
console.log("Installed DSH service",sha256);
