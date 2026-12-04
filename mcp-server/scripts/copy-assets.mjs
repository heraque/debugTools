// Copies non-TypeScript files that the compiled server needs at runtime.
import { cpSync, chmodSync } from "node:fs";

cpSync("src/utils/health.proto", "dist/utils/health.proto");
chmodSync("dist/index.js", 0o755);
