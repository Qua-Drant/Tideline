// Type-only ambient stub so mcp/ typechecks standalone without installing obsidian in mcp/node_modules,
// while also merging cleanly when root node_modules/obsidian is present.
declare module 'obsidian' {
  export interface App {
    plugins?: {
      manifests?: Record<string, unknown>;
      plugins?: Record<string, unknown>;
    };
    commands?: {
      commands?: Record<string, {id: string; name?: string}>;
    };
  }
}
