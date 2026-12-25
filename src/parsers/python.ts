import { Language, Parser, type Node } from "web-tree-sitter";
import { AnalysisError } from "../core/errors.ts";

let runtime: Promise<void> | undefined;
const languages = new WeakMap<Uint8Array, Promise<Language>>();

// 初期化中の Promise も共有する。失敗した場合は次の呼び出しで再試行できる。
async function loadPython(grammar: Uint8Array, runtimeWasmUrl?: string) {
  runtime ??= Parser.init(runtimeWasmUrl ? { locateFile: () => runtimeWasmUrl } : undefined)
    .catch(error => {
      runtime = undefined;
      throw error;
    });
  await runtime;
  let language = languages.get(grammar);
  if (!language) {
    language = Language.load(grammar).catch(error => {
      languages.delete(grammar);
      throw error;
    });
    languages.set(grammar, language);
  }
  return language;
}

export async function createPythonParser(grammar: Uint8Array, runtimeWasmUrl?: string) {
  let parser: Parser | undefined;
  try {
    const language = await loadPython(grammar, runtimeWasmUrl);
    parser = new Parser();
    parser.setLanguage(language);
    return parser;
  } catch {
    parser?.delete();
    throw new AnalysisError("WASM_INIT_FAILED");
  }
}

// ノードはコールバック内でのみ参照し、外には判定結果だけを返す。
export function inspectPython<T>(
  parser: Parser,
  source: string,
  inspect: (root: Node) => T,
): T {
  if (source.length > 128_000) throw new AnalysisError("INPUT_TOO_LARGE");
  // Tree はテキスト取得用コールバックを保持する。例外時にも本文への参照を切る。
  let tree;
  try {
    try {
      tree = parser.parse(index => source.slice(index));
      if (!tree) throw new Error();
    } catch {
      parser.reset();
      throw new AnalysisError("PARSE_FAILED");
    }
    const root = tree.rootNode;
    if (root.hasError) throw new AnalysisError("SYNTAX_ERROR");
    return inspect(root);
  } finally {
    source = "";
    tree?.delete();
  }
}
