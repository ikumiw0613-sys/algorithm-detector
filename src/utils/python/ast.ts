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

export function args(call: Node): Node[] {
  return children(field(call, "arguments"));
}
