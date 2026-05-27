import { execSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const composeDir = resolve(here, "..");

export async function restartBusterWithEnv(env: Record<string, string>): Promise<void> {
  process.env.COMPOSE_PROJECT_NAME = "sw_buster_it";
  const envFlags = Object.entries(env)
    .map(([k, v]) => `-e ${k}=${JSON.stringify(v)}`)
    .join(" ");
  // recreate just the old-domain service with new env via docker run override is
  // not how compose works — instead, rewrite env via `docker compose run` is also
  // not the right tool. We use a different strategy: stop old-domain, start a one-off
  // container on the same host port with the same image.
  execSync(`docker compose stop old-domain`, { cwd: composeDir, stdio: "inherit" });
  execSync(`docker rm -f sw_buster_it_old_override 2>/dev/null || true`, { stdio: "ignore", shell: "/bin/sh" } as any);
  execSync(
    `docker run -d --name sw_buster_it_old_override -p 18180:80 ${envFlags} sw-buster:integration`,
    { stdio: "inherit", shell: "/bin/sh" } as any
  );
  // wait for healthz
  const start = Date.now();
  while (Date.now() - start < 10_000) {
    try {
      execSync(`curl -sf http://127.0.0.1:18180/healthz >/dev/null`, { stdio: "ignore", shell: "/bin/sh" } as any);
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 200));
    }
  }
  throw new Error("buster override container did not become healthy in 10s");
}

export async function stopOverride(): Promise<void> {
  execSync(`docker rm -f sw_buster_it_old_override 2>/dev/null || true`, { stdio: "ignore", shell: "/bin/sh" } as any);
  execSync(`docker compose start old-domain`, { cwd: composeDir, stdio: "inherit" });
  // wait for healthz again
  const start = Date.now();
  while (Date.now() - start < 10_000) {
    try {
      execSync(`curl -sf http://127.0.0.1:18180/healthz >/dev/null`, { stdio: "ignore", shell: "/bin/sh" } as any);
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 200));
    }
  }
  throw new Error("default buster container did not become healthy after restart");
}

export async function runBusterOnPort(
  env: Record<string, string>,
  port: number,
  options?: { mountVolumes?: Record<string, string> }
): Promise<void> {
  execSync(`docker rm -f sw_buster_it_old_override 2>/dev/null || true`, { stdio: "ignore", shell: "/bin/sh" } as any);
  execSync(`docker compose stop old-domain 2>/dev/null || true`, { cwd: composeDir, stdio: "ignore" } as any);
  const envFlags = Object.entries(env)
    .map(([k, v]) => `-e ${k}=${JSON.stringify(v)}`)
    .join(" ");
  const volFlags = Object.entries(options?.mountVolumes ?? {})
    .map(([host, target]) => `-v ${JSON.stringify(host)}:${JSON.stringify(target)}:ro`)
    .join(" ");
  execSync(
    `docker run -d --name sw_buster_it_old_override -p ${port}:80 ${envFlags} ${volFlags} sw-buster:integration`,
    { stdio: "inherit", shell: "/bin/sh" } as any
  );
  const start = Date.now();
  while (Date.now() - start < 10_000) {
    try {
      execSync(`curl -sf http://127.0.0.1:${port}/healthz >/dev/null`, { stdio: "ignore", shell: "/bin/sh" } as any);
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 200));
    }
  }
  throw new Error("buster override did not become healthy");
}

export async function runOldSwFixtureOnPort(port: number): Promise<void> {
  execSync(`docker rm -f sw_buster_it_old_override 2>/dev/null || true`, { stdio: "ignore", shell: "/bin/sh" } as any);
  execSync(`docker compose stop old-domain 2>/dev/null || true`, { cwd: composeDir, stdio: "ignore" } as any);
  execSync(`docker compose --profile staleworker up -d --build old-sw-fixture`, { cwd: composeDir, stdio: "inherit" } as any);
  // The compose file pins the fixture to 18182. If we want it on `port`, run a
  // one-off override instead.
  if (port !== 18182) {
    execSync(`docker rm -f sw_buster_it_oldsw_override 2>/dev/null || true`, { stdio: "ignore", shell: "/bin/sh" } as any);
    execSync(
      `docker run -d --name sw_buster_it_oldsw_override -p ${port}:80 sw-buster-integration-old-sw:latest`,
      { stdio: "inherit", shell: "/bin/sh" } as any
    );
  }
  const start = Date.now();
  while (Date.now() - start < 10_000) {
    try {
      execSync(`curl -sf http://127.0.0.1:${port}/healthz >/dev/null`, { stdio: "ignore", shell: "/bin/sh" } as any);
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 200));
    }
  }
  throw new Error("old-sw fixture did not become healthy");
}

export async function stopOldSwFixtureOverride(): Promise<void> {
  execSync(`docker rm -f sw_buster_it_oldsw_override 2>/dev/null || true`, { stdio: "ignore", shell: "/bin/sh" } as any);
  execSync(`docker compose --profile staleworker stop old-sw-fixture 2>/dev/null || true`, { cwd: composeDir, stdio: "ignore" } as any);
}
