// Categorized re-exports (all existing deep `./src/client/*` paths stay intact).
// 1. Controls
export * from "./controls";
// 2. Data & Status
export * from "./data";
// 3. Motion & Structural Primitives (physics & classic effects live in @musepi/client-motion)
export * from "./motion";
// Legacy compatibility export for seasonal touch preferences
export * from "./seasonal-touches";
// 4. Surfaces & Layout Chrome
export * from "./surfaces";
