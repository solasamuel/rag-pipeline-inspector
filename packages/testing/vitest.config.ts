import { defineProject } from "vitest/config";

export default defineProject({
  test: {
    name: "testing",
    environment: "node",
    include: ["test/**/*.test.ts"],
    setupFiles: ["../../packages/testing/src/setup.ts"],
  },
});
