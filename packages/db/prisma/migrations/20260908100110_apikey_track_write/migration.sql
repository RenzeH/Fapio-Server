-- AlterTable
ALTER TABLE "api_keys" ALTER COLUMN "scopes" SET DEFAULT ARRAY['invoice:write', 'invoice:read', 'track:read', 'track:write']::TEXT[];
