import fs from "node:fs";
import path from "node:path";
import { defineWorkersConfig, readD1Migrations } from "@cloudflare/vitest-pool-workers/config";

// Tests run inside workerd with a real (local, throwaway) D1 database.
export default defineWorkersConfig(async () => {
  const migrations = await readD1Migrations(path.join(__dirname, "migrations"));
  // The page files the theme checks read (tests can't open files themselves).
  const pages = Object.fromEntries(
    ["app.css", "themes.css", "tv.css", "index.html", "app.js", "sw.js"].map((f) => [
      f,
      fs.readFileSync(path.join(__dirname, "public", f), "utf8"),
    ]),
  );
  return {
    test: {
      setupFiles: ["./test/apply-migrations.ts"],
      poolOptions: {
        workers: {
          singleWorker: true,
          wrangler: { configPath: "./wrangler.toml" },
          miniflare: {
            compatibilityFlags: ["nodejs_compat"], // required by the test pool only
            d1Databases: ["EMPTY"], // no tables: for the package that makes its own
            bindings: { TEST_MIGRATIONS: migrations, TEST_PAGES: pages, HUB_VERSION: "test" },
          },
        },
      },
    },
  };
});
