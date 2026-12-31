-- CreateEnum
CREATE TYPE "user_plan" AS ENUM ('FREE', 'PRO');

-- AlterTable
ALTER TABLE "users" ADD COLUMN "plan" "user_plan" NOT NULL DEFAULT 'FREE';

-- The full user agent can help identify a person, so only the kind of device
-- is stored. The dropped column has never been written.
-- AlterTable
ALTER TABLE "click_events" DROP COLUMN "user_agent",
ADD COLUMN "device_type" VARCHAR(16) NOT NULL DEFAULT 'unknown';

-- CreateTable
CREATE TABLE "sessions" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "token_hash" BYTEA NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "rotated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "revoked_at" TIMESTAMPTZ(3),

    CONSTRAINT "sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "click_breakdowns" (
    "domain_id" UUID NOT NULL,
    "short_code" VARCHAR(32) COLLATE "C" NOT NULL,
    "date" DATE NOT NULL,
    "dimension" VARCHAR(16) NOT NULL,
    "value" VARCHAR(253) NOT NULL,
    "click_count" BIGINT NOT NULL DEFAULT 0,

    CONSTRAINT "click_breakdowns_pkey" PRIMARY KEY ("domain_id","short_code","date","dimension","value")
);

-- CreateIndex
CREATE INDEX "sessions_user_id_idx" ON "sessions"("user_id");

-- CreateIndex
CREATE INDEX "sessions_expires_at_idx" ON "sessions"("expires_at");

-- CreateIndex
CREATE INDEX "idempotency_keys_expires_at_idx" ON "idempotency_keys"("expires_at");

-- AddForeignKey
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "click_breakdowns" ADD CONSTRAINT "click_breakdowns_domain_id_short_code_fkey" FOREIGN KEY ("domain_id", "short_code") REFERENCES "url_mappings"("domain_id", "short_code") ON DELETE CASCADE ON UPDATE RESTRICT;

-- Written by hand: rules Prisma's schema language cannot express.
ALTER TABLE "sessions"
    ADD CONSTRAINT "sessions_token_hash_length" CHECK (octet_length("token_hash") = 32);

ALTER TABLE "click_breakdowns"
    ADD CONSTRAINT "click_breakdowns_dimension_valid" CHECK ("dimension" IN ('device', 'referrer')),
    ADD CONSTRAINT "click_breakdowns_click_count_non_negative" CHECK ("click_count" >= 0);
