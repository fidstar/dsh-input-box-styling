import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (relative) => fs.readFileSync(path.join(root, relative), "utf8");
const manifest = JSON.parse(read("package.json"));
const client = read("lib/client.js");

const problems = [];
for (const relative of ["lib/index.js", "lib/client.js", "cordis.patch.yml", "README.md"]) {
  if (!fs.existsSync(path.join(root, relative))) problems.push(`缺少文件：${relative}`);
}
try {
  new vm.Script(client, { filename: "lib/client.js" });
} catch (error) {
  problems.push(`lib/client.js 语法错误：${error.message}`);
}
for (const marker of [
  "window.__ModuleLoader__.load",
  'id: "dsh-input-box-styling"',
  "exports.apply = apply",
  "exports.inject = []",
]) {
  if (!client.includes(marker)) problems.push(`lib/client.js 缺少标志：${marker}`);
}
if (manifest.name !== "dsh-input-box-styling") problems.push("package.json name 不匹配");
if (!manifest.files?.includes("lib/client.js") || !manifest.files?.includes("cordis.patch.yml")) {
  problems.push("package.json files 未包含客户端产物或 cordis 补丁");
}
if (!manifest.dsh?.bundle?.patch || !manifest.dsh?.client || manifest.dsh.client.platform !== "web") {
  problems.push("package.json 的 dsh.bundle / dsh.client 配置不完整");
}
if (!read("cordis.patch.yml").includes("name: dsh-input-box-styling")) {
  problems.push("cordis.patch.yml 未声明本包");
}

if (problems.length) {
  console.error(problems.join("\n"));
  process.exit(1);
}
console.log(`check ok — ${manifest.name}@${manifest.version}, client ${Buffer.byteLength(client, "utf8")} bytes`);
