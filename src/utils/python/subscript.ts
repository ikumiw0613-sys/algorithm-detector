import type { Node } from "web-tree-sitter";
import { children, field, keyParts, unwrap } from "./ast.ts";
import { id } from "./scan.ts";

export interface Cell {
  store: string;
  indices: Node[];
}

// 識別子と属性だけを連結する。呼び出しや添字を含む式は同一変数とみなさない。
export function path(node: Node): string {
  let value = unwrap(node);
  const suffix: string[] = [];
  while (value.type === "attribute") {
    suffix.push(field(value, "attribute").text);
    value = field(value, "object");
  }
  const base = id(value);
  return base ? [base, ...suffix.reverse()].join(".") : "";
}

export function cell(node: Node): Cell | undefined {
  let expr = unwrap(node);
  const indices: Node[] = [];
  while (expr.type === "subscript") {
    const [, ...keys] = children(expr);
    const groups = keys.map(keyParts);
    if (groups.some(group => !group.length)) return;
    indices.unshift(...groups.flat());
    if (indices.length > 2) return;
    expr = field(expr, "value");
  }
  const store = path(expr);
  if (store && indices.length) return { store, indices };
}
