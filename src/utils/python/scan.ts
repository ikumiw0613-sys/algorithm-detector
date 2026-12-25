import type { Node } from "web-tree-sitter";
import { children, field, names, unwrap } from "./ast.ts";

export const line = (node: Node) => node.startPosition.row + 1;

export function op(node: Node): string {
  return node.childForFieldName("operator")?.type ?? node.childForFieldName("operators")?.type ?? "";
}

export function id(node: Node): string {
  const value = unwrap(node);
  return value.type === "identifier" ? value.text : "";
}

// ブロック直下の代入や呼び出しを文の順に調べる。
export function statements(block: Node): Node[] {
  return children(block).map(node => node.type === "expression_statement" ? children(node)[0] : node);
}

export function assignment(node: Node) {
  if (node.type !== "assignment") return;
  const right = node.childForFieldName("right");
  if (right) return { left: field(node, "left"), right: unwrap(right) };
}

export function* within(root: Node): Generator<Node> {
  const pending = [root];
  while (pending.length) {
    const node = pending.pop()!;
    if (["function_definition", "class_definition", "lambda", "string"].includes(node.type)) continue;
    yield node;
    pending.push(...children(node).reverse());
  }
}

export function* callsWithin(root: Node): Generator<Node> {
  for (const node of within(root)) {
    if (node.type === "call") yield node;
  }
}

export type Imports = ReadonlyMap<string, string>;

export function importedCall(node: Node, imports: Imports): string | undefined {
  if (node.type !== "call") return;
  let fn = field(node, "function");
  const path: string[] = [];
  while (fn.type === "attribute") {
    path.push(field(fn, "attribute").text);
    fn = field(fn, "object");
  }
  const base = imports.get(id(fn));
  if (base) return [base, ...path.reverse()].join(".");
}

function addImports(node: Node, bindings: Map<string, string>) {
  const module = node.childForFieldName("module_name");
  for (const entry of children(node)) {
    if (entry.id === module?.id || !["dotted_name", "aliased_import"].includes(entry.type)) continue;
    const path = entry.childForFieldName("name")?.text ?? entry.text;
    const alias = entry.childForFieldName("alias")?.text;
    const first = path.split(".")[0];
    bindings.set(alias ?? first, module ? module.text + "." + path : alias ? path : first);
  }
}

// 検出器ごとの走査。import は登場後だけ有効とし、関数内の再代入を外に持ち出さない。
export function scanPython(root: Node, visit: (node: Node, scope: Node, imports: Imports) => void) {
  // 深い式でも JS の再帰上限に依存しない。代入の右辺は上書き前の名前で解決する。
  type Frame = { node: Node; scope: Node; bindings: Map<string, string>; assigned?: boolean };
  const pending: Frame[] = [{ node: root, scope: root, bindings: new Map() }];
  while (pending.length) {
    const frame = pending.pop()!;
    const { node } = frame;
    let { scope, bindings } = frame;
    if (frame.assigned) {
      for (const name of names(field(node, "left"))) bindings.delete(name);
      continue;
    }
    if (node.type === "string" || node.type === "lambda") continue;
    if (node.type === "import_statement" || node.type === "import_from_statement") {
      addImports(node, bindings);
      continue;
    }
    if (node.type === "function_definition" || node.type === "class_definition") {
      bindings.delete(field(node, "name").text);
      bindings = new Map(bindings);
      scope = node;
      const params = node.childForFieldName("parameters");
      if (params) {
        for (const param of children(params)) {
          const name = param.childForFieldName("name") ?? param.firstNamedChild ?? param;
          bindings.delete(name.text);
        }
      }
    }
    visit(node, scope, bindings);
    if (node.type === "for_statement") {
      for (const name of names(field(node, "left"))) bindings.delete(name);
    }
    if (node.type === "assignment" || node.type === "augmented_assignment") {
      pending.push({ node, scope, bindings, assigned: true });
    }
    for (const child of children(node).reverse()) pending.push({ node: child, scope, bindings });
  }
}
