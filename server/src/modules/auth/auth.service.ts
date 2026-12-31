import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { SessionRepository, SessionUser, UserRepository } from "@shortly/database";
import { AppError, unauthorized } from "../../shared/errors";
import { ACCESS_TOKEN_SECONDS, signAccessToken } from "./access-token";
import type { Credentials } from "./auth.schemas";
import { hashPassword, verifyPassword } from "./password";

export const SESSION_SECONDS = 30 * 24 * 60 * 60;
/** Two browser tabs can send the same token at the same moment. */
const RACE_WINDOW_MS = 10_000;

export interface AuthResult {
  /** For the HttpOnly cookie. Must not appear in a response body. */
  refreshToken: string;
  body: { accessToken: string; expiresIn: number; user: SessionUser };
}

export interface AuthServiceDependencies {
  users: UserRepository;
  sessions: SessionRepository;
  jwtSecret: string;
}

export class AuthService {
  constructor(private readonly deps: AuthServiceDependencies) {}

  async register({ email, password }: Credentials): Promise<AuthResult> {
    const user = await this.deps.users.create({ email, passwordHash: await hashPassword(password) });
    if (!user) throw new AppError(409, "EMAIL_TAKEN", "This email is already registered");
    return this.startSession(user);
  }

  async login({ email, password }: Credentials): Promise<AuthResult> {
    const user = await this.deps.users.findByEmail(email);
    const valid = await verifyPassword(password, user?.passwordHash);
    // One message for both cases, so it does not reveal which emails exist.
    if (!user || !valid) throw new AppError(401, "INVALID_CREDENTIALS", "Wrong email or password");
    return this.startSession(user);
  }

  /** Each refresh token works once. */
  async refresh(refreshToken: string | undefined): Promise<AuthResult> {
    const token = parseToken(refreshToken);
    if (!token) throw unauthorized();
    const next = randomBytes(32);
    const user = await this.deps.sessions.rotate(token.sessionId, sha256(token.secret), sha256(next));
    if (user) return this.result(user, token.sessionId, next);

    const session = await this.deps.sessions.find(token.sessionId);
    if (session && !session.revokedAt && session.expiresAt.getTime() > Date.now()) {
      if (Date.now() - session.rotatedAt.getTime() < RACE_WINDOW_MS) {
        throw new AppError(409, "REFRESH_CONFLICT", "The session was just refreshed. Try again");
      }
      // An old token came back: someone holds a copy. End the login for both.
      await this.deps.sessions.revoke(token.sessionId);
    }
    throw unauthorized();
  }

  async logout(refreshToken: string | undefined): Promise<void> {
    const token = parseToken(refreshToken);
    if (token) await this.deps.sessions.revoke(token.sessionId);
  }

  logoutEverywhere(userId: string): Promise<void> {
    return this.deps.sessions.revokeAll(userId);
  }

  async currentUser(userId: string): Promise<SessionUser> {
    const user = await this.deps.users.findById(userId);
    if (!user) throw unauthorized();
    return publicUser(user);
  }

  private async startSession(user: SessionUser): Promise<AuthResult> {
    const id = randomUUID();
    const secret = randomBytes(32);
    await this.deps.sessions.create({
      id,
      userId: user.id,
      tokenHash: sha256(secret),
      expiresAt: new Date(Date.now() + SESSION_SECONDS * 1_000),
    });
    return this.result(user, id, secret);
  }

  private result(user: SessionUser, sessionId: string, secret: Buffer): AuthResult {
    return {
      refreshToken: `${sessionId}.${secret.toString("base64url")}`,
      body: {
        accessToken: signAccessToken(user, this.deps.jwtSecret),
        expiresIn: ACCESS_TOKEN_SECONDS,
        user: publicUser(user),
      },
    };
  }
}

const publicUser = ({ id, email, plan }: SessionUser): SessionUser => ({ id, email, plan });

// A fast hash is enough: the token is 256 random bits, not a guessable password.
const sha256 = (value: Buffer) => new Uint8Array(createHash("sha256").update(value).digest());

function parseToken(token: string | undefined): { sessionId: string; secret: Buffer } | null {
  const match = /^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.([\w-]{43})$/.exec(token ?? "");
  return match?.[1] && match[2] ? { sessionId: match[1], secret: Buffer.from(match[2], "base64url") } : null;
}
