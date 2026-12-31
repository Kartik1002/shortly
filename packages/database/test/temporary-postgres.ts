import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

export interface TemporaryPostgres {
  url: string;
  stop(): Promise<void>;
}

/** Starts a real, throwaway PostgreSQL server that listens on localhost. */
export async function startTemporaryPostgres(settings: string[] = []): Promise<TemporaryPostgres> {
  const { default: EmbeddedPostgres } = await import("embedded-postgres");
  const port = await freePort();
  const databaseDir = await mkdtemp(path.join(tmpdir(), "shortly-pg-"));
  const server = new EmbeddedPostgres({
    databaseDir,
    port,
    user: "postgres",
    password: "postgres",
    persistent: false,
    initdbFlags: ["--encoding=UTF8", "--locale=C"],
    postgresFlags: ["listen_addresses=localhost", ...settings].flatMap((setting) => ["-c", setting]),
    onLog: () => undefined,
  });
  await server.initialise();
  await server.start();
  await server.createDatabase("shortly");
  return {
    url: `postgresql://postgres:postgres@localhost:${port}/shortly`,
    async stop() {
      if (process.platform === "win32") {
        stopCleanlyOnWindows(databaseDir);
        // Private field: tells the library that its server is already gone.
        Reflect.set(server, "process", undefined);
      } else {
        await server.stop();
      }
      await rm(databaseDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    },
  };
}

/**
 * On Windows the library force-kills the process tree. PostgreSQL can start a
 * new worker during that, and the orphan keeps our process from exiting.
 */
function stopCleanlyOnWindows(databaseDir: string): void {
  const pgCtl = path.join(
    __dirname,
    "../../../node_modules/@embedded-postgres/windows-x64/native/bin/pg_ctl.exe",
  );
  execFileSync(pgCtl, ["stop", "-D", databaseDir, "-m", "fast", "-w"], { stdio: "ignore" });
}

export function runPrisma(args: string[], url: string): string {
  return execFileSync(process.execPath, [require.resolve("prisma/build/index.js"), ...args], {
    cwd: path.join(__dirname, ".."),
    env: { ...process.env, DATABASE_URL_UNPOOLED: url },
    encoding: "utf8",
  });
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "localhost", () => {
      const address = probe.address();
      probe.close(() =>
        address && typeof address === "object"
          ? resolve(address.port)
          : reject(new Error("No free port")),
      );
    });
  });
}
