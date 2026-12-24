import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { createPythonParser } from "../src/python.ts";

export async function loadLocalParser() {
  const resolve = createRequire(import.meta.url).resolve;
  const path = resolve("tree-sitter-python/tree-sitter-python.wasm");
  return createPythonParser(await readFile(path));
}
