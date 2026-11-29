// awsdiagram の核（aws/core/ のファイル）を、名前の順につないで 1 つの関数に包んだ中身を返す。
// build.py が HTML に埋め込むものと同じ形（_wrap_parts）。node の検査は、これを vm で読む。
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const coreDir = fileURLToPath(new URL("./core/", import.meta.url));

/** @returns {string} */
export function coreSource() {
  const files = readdirSync(coreDir)
    .filter((f) => f.endsWith(".js"))
    .sort();
  const parts = files.map((f) => readFileSync(coreDir + f, "utf8"));
  return `(function () {\n"use strict";\n${parts.join("\n")}\n})();\n`;
}
