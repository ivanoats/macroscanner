import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
const files = [
  "/",
  "/manifest.webmanifest",
  "/icon-180.png",
  "/icon-192.png",
  "/icon-512.png",
  ...readdirSync("dist/assets")
    .filter((name) => /\.(js|css|wasm)$/.test(name))
    .map((name) => "/assets/" + name),
];
const worker = readFileSync(new URL("worker.js", import.meta.url), "utf8");
const hash = createHash("sha256").update(worker).update(JSON.stringify(files));
for (const file of files)
  hash.update(readFileSync(file === "/" ? "dist/index.html" : "dist" + file));
writeFileSync(
  "dist/sw.js",
  'const version="' +
    hash.digest("hex") +
    '", files=' +
    JSON.stringify(files) +
    ";\n" +
    worker,
);
