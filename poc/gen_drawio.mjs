// drawio-preview.html の <script id="core"> を node で動かし、.drawio を書き出す
import { readFileSync, writeFileSync } from "node:fs";
import vm from "node:vm";
const html = readFileSync(new URL("./drawio-preview.html", import.meta.url), "utf8");
const core = html.match(/<script id="core">([\s\S]*?)<\/script>/)[1];
const ctx = {};
vm.createContext(ctx);
vm.runInContext(core, ctx);
const P = ctx.NetPoC;
for (const icon of ["generic", "symbol"]) {
  writeFileSync(new URL(`./webco-${icon}.drawio`, import.meta.url), P.exportDrawio(P.initialState(), icon), "utf8");
}
