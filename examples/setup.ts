import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { createPythonParser } from "../src/parsers/python.ts";

export function loadLocalGrammar() {
  const resolve = createRequire(import.meta.url).resolve;
  const path = resolve("tree-sitter-python/tree-sitter-python.wasm");
  return readFile(path);
}

export async function loadLocalParser() {
  return createPythonParser(await loadLocalGrammar());
}
