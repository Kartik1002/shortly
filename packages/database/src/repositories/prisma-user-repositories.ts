import type { PrismaClient } from "../generated/prisma/client";
import type { Session, SessionRepository, SessionUser, User, UserRepository } from "./interfaces";

export class PrismaUserRepository implements UserRepository {
  constructor(private readonly db: PrismaClient) {}

  async create(user: { email: string; passwordHash: string }): Promise<User | null> {
    const [created] = await this.db.user.createManyAndReturn({ data: [user], skipDuplicates: true });
    return created ?? null;
  }

  findById(id: string): Promise<User | null> {
    return this.db.user.findUnique({ where: { id } });
  }

  findByEmail(email: string): Promise<User | null> {
    return this.db.user.findUnique({ where: { email } });
  }
}

export class PrismaSessionRepository implements SessionRepository {
  constructor(private readonly db: PrismaClient) {}

  async create(session: {
    id: string;
    userId: string;
    tokenHash: Uint8Array<ArrayBuffer>;
    expiresAt: Date;
  }): Promise<void> {
    await this.db.session.create({ data: session });
  }

  async rotate(id: string, currentHash: Uint8Array, nextHash: Uint8Array): Promise<SessionUser | null> {
    // The check and the change are one statement, so of two requests with the
    // same token exactly one succeeds.
    const [user] = await this.db.$queryRaw<SessionUser[]>`
      UPDATE sessions AS s
      SET token_hash = ${nextHash}, rotated_at = now()
      FROM users AS u
      WHERE s.id = ${id}::uuid AND s.token_hash = ${currentHash}
        AND s.revoked_at IS NULL AND s.expires_at > now() AND u.id = s.user_id
      RETURNING u.id, u.email, u.plan`;
    return user ?? null;
  }

  find(id: string): Promise<Session | null> {
    return this.db.session.findUnique({ where: { id } });
  }

  async revoke(id: string): Promise<void> {
    await this.db.session.updateMany({ where: { id, revokedAt: null }, data: { revokedAt: new Date() } });
  }

  async revokeAll(userId: string): Promise<void> {
    await this.db.session.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } });
  }

  async deleteExpired(now: Date): Promise<number> {
    return (await this.db.session.deleteMany({ where: { expiresAt: { lt: now } } })).count;
  }
}
