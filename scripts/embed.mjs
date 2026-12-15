import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

const out = resolve("dist/embed");
const dest = resolve(process.env.REMOTER_RELEASE_DIR || join(homedir(), ".local/share/claude-remoter/embed"));
const assets = ["remoter.js", "remoter.css"];
const hash = value => createHash("sha256").update(value).digest("hex");
const git = (...args) => execFileSync("git",args,{encoding:"utf8"}).trim();
const files = dir => Object.fromEntries(assets.map(name=>[name,hash(readFileSync(join(dir,name)))]));
const identify = digests => hash(JSON.stringify(digests)).slice(0,24);
const read = p => JSON.parse(readFileSync(p, "utf8"));
const save = (p, data) => writeFileSync(p, JSON.stringify(data,null,2)+"\n");
function validate(dir) {
  const m = read(join(dir, "manifest.json"));
  assert.equal(m.apiMajor,2);
  assert.equal(m.entry,assets[0]);
  assert.equal(m.style,assets[1]);
  const actual = files(dir);
  assert.deepEqual(m.files,actual);
  assert.equal(m.buildId,identify(actual));
  return m;
}
function activate(m) {
  const tmp = join(dest, ".current-"+randomUUID());
  save(tmp,m);
  renameSync(tmp,join(dest,"current.json"));
  console.log("Active Remoter build",m.buildId);
}
const op = process.argv[2];
if (op === "update") {
  if (git("status","--porcelain")) throw Error("Local changes detected. Commit or stash before updating.");
  const run = (cmd, ...args) => execFileSync(cmd, args, {stdio:"inherit"});
  run("git","pull","--ff-only");
  run("npm","ci");
  run("npm","run","typecheck");
  run("npm","test");
  run("npm","run","build:embed");
  run("npm","run","publish:embed");
} else if (op === "manifest") {
  const digests = files(out);
  save(join(out,"manifest.json"),{apiMajor:2,buildId:identify(digests),source:git("rev-parse","HEAD"),
    dirty:!!git("status","--porcelain"),entry:assets[0],style:assets[1],files:digests});
  console.log("Built",validate(out).buildId);
} else if (op === "rollback") {
  const id = process.argv[3];
  assert.match(id || "",/^[a-f0-9]{24}$/);
  const m = validate(join(dest,"releases",id));
  assert.equal(m.buildId,id);
  activate(m);
} else if (op === "test" || op === "publish") {
  const m = validate(out);
  const {verify} = await import("./verify-embed.mjs");
  await verify(out);
  if (op === "publish") {
    const releases = join(dest,"releases");
    mkdirSync(releases,{recursive:true});
    const target = join(releases,m.buildId);
    if (!existsSync(target)) {
      const tmp = join(releases,".stage-"+randomUUID());
      mkdirSync(tmp);
      for (const name of [...assets,"manifest.json"]) copyFileSync(join(out,name),join(tmp,name));
      assert.deepEqual(validate(tmp),m);
      renameSync(tmp,target);
    }
    const candidate = validate(target);
    assert.equal(candidate.buildId,m.buildId);
    activate(candidate);
  }
} else throw Error("Unknown operation");
