import type { Node } from "web-tree-sitter";

export function children(node: Node): Node[] {
  return node.namedChildren.filter((n): n is Node => !!n && n.type !== "comment");
}

export function field(node: Node, name: string): Node {
  const child = node.childForFieldName(name);
  if (!child) throw new Error("Missing Python syntax field");
  return child;
}

export function unwrap(node: Node): Node {
  while (node.type === "parenthesized_expression") node = children(node)[0];
  return node;
}

export function parts(node: Node): Node[] {
  node = unwrap(node);
  return ["tuple", "pattern_list", "tuple_pattern", "expression_list", "list", "list_pattern"]
    .includes(node.type) ? children(node) : [node];
}

export function names(node: Node): string[] {
  const items = parts(node);
  return items.every(n => n.type === "identifier") ? items.map(n => n.text) : [];
}

// 要素を順に取り出すだけの場所（for の対象など）では、リストとタプルは同じ意味になる。
export function isSequence(node: Node): boolean {
  return node.type === "list" || node.type === "tuple";
}

// a[y,x] と a[(y,x)] は同じ添字だが、a[[y,x]] は別の操作になる。
// リストは集合の要素や辞書のキーにもできないため、キーとしては読み取らない。
export function keyParts(node: Node): Node[] {
  return unwrap(node).type === "list" ? [] : parts(node);
}

export function keyNames(node: Node): string[] {
  return keyParts(node).length ? names(node) : [];
}

export function args(call: Node): Node[] {
  return children(field(call, "arguments"));
}

// 括弧や空白の差を無視して 2 つの式が構文上同じ形かを比較する。
export function sameExpression(a: Node, b: Node): boolean {
  a = unwrap(a);
  b = unwrap(b);
  if (a.type !== b.type) return false;
  if (a.childCount === 0 && b.childCount === 0) return a.text === b.text;
  const left = children(a);
  const right = children(b);
  if (left.length !== right.length) return false;
  if (left.length === 0) return a.text === b.text;
  const aOp = a.childForFieldName("operator")?.type ?? a.childForFieldName("operators")?.type ?? "";
  const bOp = b.childForFieldName("operator")?.type ?? b.childForFieldName("operators")?.type ?? "";
  if (aOp !== bOp) return false;
  return left.every((node, i) => sameExpression(node, right[i]));
}
