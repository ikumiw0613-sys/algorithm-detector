import type { Node } from "web-tree-sitter";

export function isDequeCall(node: Node | null): boolean {
  if (node?.type !== "call") return false;
  const fun = node.childForFieldName("function");
  return fun?.text === "deque" || (
    fun?.type === "attribute" &&
    fun.childForFieldName("object")?.text === "collections" &&
    fun.childForFieldName("attribute")?.text === "deque"
  );
}

export function queueMethod(call: Node) {
  const fun = call.childForFieldName("function");
  return {
    method: fun?.childForFieldName("attribute")?.text,
    receiver: fun?.childForFieldName("object")?.text,
  };
}

export function extractQueueVariables(root: Node): Set<string> {
  const dequeVariables = new Set<string>();
  const popleftVariables = new Set<string>();
  const appendVariables = new Set<string>();
  function dfs(node: Node): void {

    if (node.type === "assignment") {

      const left = node.childForFieldName("left");
      const right = node.childForFieldName("right");

      if (isDequeCall(right) && left) {
        dequeVariables.add(left.text);
      }

    } else if (node.type === "call") {
      const { method, receiver } = queueMethod(node);

      if (method === "popleft" && receiver) {
        popleftVariables.add(receiver);
      } else if (method === "append" && receiver) {
        appendVariables.add(receiver);
      }
    }

    for (const child of node.namedChildren) {
      if (child) {
        dfs(child);
      }
    }
  }
  dfs(root);

  const queueVariables = new Set<string>();

  for (const name of dequeVariables) {
    if (popleftVariables.has(name) && appendVariables.has(name)) {
      queueVariables.add(name);
    }
  }

  return queueVariables;
}
