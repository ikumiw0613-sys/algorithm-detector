import type { Node } from "web-tree-sitter";
import type { DetectionResult, Detector } from "../../../core/types.ts";
import { args, field } from "../../../utils/python/ast.ts";
import { queueMethod } from "../../../utils/python/queue.ts";
import { id, importedCall, line, scanPython } from "../../../utils/python/scan.ts";
import { finder, merge } from "./custom.ts";

type UnionFind = DetectionResult<"Union-Find", {
  construct?: number; operation?: number; find?: number;
  merge?: number; compression?: number; balance?: number;
}>;

export function detectUnionFind(root: Node): UnionFind[] {
  const results: UnionFind[] = [];
  const groups = new Map<number, Node[]>();
  const instances = new Map<string, UnionFind>();
  scanPython(root, (node, scope, imports) => {
    if (node.type === "function_definition") {
      const owner = node.parent?.type === "decorated_definition" ? node.parent.parent : node.parent;
      if (!owner) return;
      const functions = groups.get(owner.id) ?? [];
      functions.push(node);
      groups.set(owner.id, functions);
    }
    const key = (name: string) => scope.id + ":" + name;
    if (node.type === "assignment") instances.delete(key(id(field(node, "left"))));
    if (node.type !== "call") return;
    if (importedCall(node, imports) === "atcoder.dsu.DSU" && args(node).length <= 1) {
      const result: UnionFind = {
        algorithm: "Union-Find", confidence: "medium", evidence: { construct: line(node) },
      };
      results.push(result);
      if (node.parent?.type === "assignment") {
        const name = id(field(node.parent, "left"));
        if (name) instances.set(key(name), result);
      }
    }
    const { receiver, method } = queueMethod(node);
    if (!receiver || !method || !["merge", "same", "leader", "size", "groups"].includes(method)) return;
    const instance = instances.get(key(receiver));
    if (instance && !instance.evidence.operation) {
      instance.evidence.operation = line(node);
      instance.confidence = "high";
    }
  });

  // 定義順に依存しないように、同じクラスまたはブロックの関数だけを照合する。
  for (const functions of groups.values()) {
    for (const fn of functions) {
      const find = finder(fn);
      if (!find) continue;
      for (const other of functions) {
        if (other.id === fn.id) continue;
        const link = merge(field(other, "body"), find);
        if (!link) continue;
        const { compression } = find;
        results.push({
          algorithm: "Union-Find", confidence: compression || link.balance ? "high" : "medium",
          evidence: { find: find.find, ...(compression && { compression }), ...link },
        });
        break;
      }
    }
  }
  const start = (r: UnionFind) => r.evidence.construct ?? r.evidence.find!;
  return results.sort((a, b) => start(a) - start(b));
}

export const unionFindDetector = {
  id: "union-find", language: "python", displayName: "Union-Find", detect: detectUnionFind,
} as const satisfies Detector<UnionFind>;
