import { Language, Parser, type Node } from "web-tree-sitter";

export async function createPythonParser(grammar: Uint8Array) {
  await Parser.init();
  const language = await Language.load(grammar);
  const parser = new Parser();
  try {
    parser.setLanguage(language);
    return parser;
  } catch (error) {
    parser.delete();
    throw error;
  }
}

// ノードはコールバック内でのみ参照し、外には判定結果だけを返す。
export function inspectPython<T>(
  parser: Parser,
  source: string,
  inspect: (root: Node) => T,
): T {
  if (source.length > 128_000) throw new Error("Input too large");
  const tree = parser.parse(source);
  if (!tree) throw new Error("Parse failed");
  try {
    if (tree.rootNode.hasError) throw new Error("Invalid Python syntax");
    return inspect(tree.rootNode);
  } finally {
    tree.delete();
  }
}
