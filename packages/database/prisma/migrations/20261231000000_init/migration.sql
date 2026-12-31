-- CreateEnum
CREATE TYPE "url_status" AS ENUM ('ACTIVE', 'DISABLED', 'EXPIRED', 'DELETED');

-- CreateTable
CREATE TABLE "users" (
    "id" UUID NOT NULL,
    "email" VARCHAR(320) NOT NULL,
    "password_hash" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "custom_domains" (
    "id" UUID NOT NULL,
    "owner_id" UUID,
    "hostname" VARCHAR(253) NOT NULL,
    "verified_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "custom_domains_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "url_mappings" (
    "domain_id" UUID NOT NULL,
    "short_code" VARCHAR(32) COLLATE "C" NOT NULL,
    "destination_url" TEXT NOT NULL,
    "owner_id" UUID NOT NULL,
    "status" "url_status" NOT NULL DEFAULT 'ACTIVE',
    "redirect_status" SMALLINT NOT NULL DEFAULT 302,
    "version" INTEGER NOT NULL DEFAULT 1,
    "expires_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "url_mappings_pkey" PRIMARY KEY ("domain_id","short_code")
);

-- CreateTable
CREATE TABLE "click_events" (
    "id" UUID NOT NULL,
    "domain_id" UUID NOT NULL,
    "short_code" VARCHAR(32) COLLATE "C" NOT NULL,
    "occurred_at" TIMESTAMPTZ(3) NOT NULL,
    "country_code" CHAR(2),
    "referrer" VARCHAR(253),
    "user_agent" VARCHAR(512),

    CONSTRAINT "click_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "url_analytics" (
    "domain_id" UUID NOT NULL,
    "short_code" VARCHAR(32) COLLATE "C" NOT NULL,
    "date" DATE NOT NULL,
    "click_count" BIGINT NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "url_analytics_pkey" PRIMARY KEY ("domain_id","short_code","date")
);

-- CreateTable
CREATE TABLE "idempotency_keys" (
    "owner_id" UUID NOT NULL,
    "key" VARCHAR(255) NOT NULL,
    "request_hash" BYTEA NOT NULL,
    "response_status" SMALLINT,
    "response_body" JSONB,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "idempotency_keys_pkey" PRIMARY KEY ("owner_id","key")
);

-- CreateTable
CREATE TABLE "id_range_counters" (
    "name" VARCHAR(64) NOT NULL,
    "next_id" BIGINT NOT NULL DEFAULT 0,

    CONSTRAINT "id_range_counters_pkey" PRIMARY KEY ("name")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

-- CreateIndex
CREATE UNIQUE INDEX "custom_domains_hostname_key" ON "custom_domains"("hostname");

-- CreateIndex
CREATE INDEX "custom_domains_owner_id_idx" ON "custom_domains"("owner_id");

-- CreateIndex
CREATE INDEX "url_mappings_owner_id_created_at_idx" ON "url_mappings"("owner_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "url_mappings_active_expires_at_idx" ON "url_mappings"("expires_at") WHERE (status = 'ACTIVE'::url_status) AND (expires_at IS NOT NULL);

-- AddForeignKey
ALTER TABLE "custom_domains" ADD CONSTRAINT "custom_domains_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "url_mappings" ADD CONSTRAINT "url_mappings_domain_id_fkey" FOREIGN KEY ("domain_id") REFERENCES "custom_domains"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "url_mappings" ADD CONSTRAINT "url_mappings_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "url_analytics" ADD CONSTRAINT "url_analytics_domain_id_short_code_fkey" FOREIGN KEY ("domain_id", "short_code") REFERENCES "url_mappings"("domain_id", "short_code") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "idempotency_keys" ADD CONSTRAINT "idempotency_keys_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- ---------------------------------------------------------------------------
-- Written by hand: rules Prisma's schema language cannot express.
-- COLLATE "C" on the short_code columns above is also a manual edit. It makes
-- comparisons byte-by-byte and independent of the server's locale.
-- ---------------------------------------------------------------------------

ALTER TABLE "users"
    ADD CONSTRAINT "users_email_lowercase" CHECK ("email" = lower("email"));

ALTER TABLE "custom_domains"
    ADD CONSTRAINT "custom_domains_hostname_lowercase" CHECK ("hostname" = lower("hostname"));

ALTER TABLE "url_mappings"
    ADD CONSTRAINT "url_mappings_short_code_format" CHECK ("short_code" ~ '^[0-9A-Za-z_-]{3,32}$'),
    ADD CONSTRAINT "url_mappings_destination_url_length" CHECK (char_length("destination_url") BETWEEN 1 AND 2048),
    ADD CONSTRAINT "url_mappings_redirect_status_valid" CHECK ("redirect_status" IN (301, 302, 307, 308)),
    ADD CONSTRAINT "url_mappings_version_positive" CHECK ("version" > 0);

ALTER TABLE "url_analytics"
    ADD CONSTRAINT "url_analytics_click_count_non_negative" CHECK ("click_count" >= 0);

ALTER TABLE "id_range_counters"
    ADD CONSTRAINT "id_range_counters_next_id_non_negative" CHECK ("next_id" >= 0);

-- Shortly's own domain. Required reference data, so it ships with the schema.
-- Change the hostname per environment; the ID must stay the same.
INSERT INTO "custom_domains" ("id", "owner_id", "hostname", "verified_at")
VALUES ('00000000-0000-7000-8000-000000000001', NULL, 'shortly.localhost', CURRENT_TIMESTAMP);
