export default async function globalTeardown(): Promise<void> {
  await globalThis.temporaryRedis?.stop();
  await globalThis.temporaryPostgres?.stop();
}
