import { RedisMemoryServer } from "redis-memory-server";

export interface TemporaryRedis {
  url: string;
  stop(): Promise<unknown>;
}

/** Starts a throwaway Redis-compatible server (Memurai on Windows). */
export async function startTemporaryRedis(): Promise<TemporaryRedis> {
  const server = new RedisMemoryServer();
  const url = `redis://${await server.getHost()}:${await server.getPort()}`;
  return { url, stop: () => server.stop() };
}
