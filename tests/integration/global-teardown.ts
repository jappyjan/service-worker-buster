import { execSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));

export default async function globalTeardown() {
  const root = resolve(here);
  process.env.COMPOSE_PROJECT_NAME = "sw_buster_it";
  execSync("docker compose down -v --remove-orphans", { cwd: root, stdio: "inherit" });
}
