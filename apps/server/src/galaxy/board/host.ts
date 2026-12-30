/// <reference types="vite-plus/client" />
import type { DatabaseSync } from "node:sqlite";
import { createWriter, type BoardMutation } from "./writer.ts";

// The isolated host build expands this glob at build time. No runtime plugin paths.
const modules = import.meta.glob<readonly BoardMutation[]>("./*/operations.ts", {
  eager: true,
  import: "default",
});

export function createBoardHost(db: DatabaseSync) {
  const mutations = Object.entries(modules).flatMap(([path, operations]) => {
    if (operations.some((op) => path !== "./" + op.feature + "/operations.ts"))
      throw new Error("Board operation outside its feature");
    return operations;
  });
  return createWriter(db, mutations);
}
