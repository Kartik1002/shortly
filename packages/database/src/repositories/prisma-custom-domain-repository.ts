import type { PrismaClient } from "../generated/prisma/client";
import type { CustomDomain, CustomDomainRepository } from "./interfaces";

/** Creating and listing domains arrives with the domain management API. */
export class PrismaCustomDomainRepository
  implements Pick<CustomDomainRepository, "findByHostname" | "findByIds">
{
  constructor(private readonly db: PrismaClient) {}

  findByHostname(hostname: string): Promise<CustomDomain | null> {
    return this.db.customDomain.findUnique({ where: { hostname } });
  }

  findByIds(ids: string[]): Promise<CustomDomain[]> {
    return this.db.customDomain.findMany({ where: { id: { in: ids } } });
  }
}
