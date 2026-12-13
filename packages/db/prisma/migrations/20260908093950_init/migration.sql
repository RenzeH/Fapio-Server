-- CreateEnum
CREATE TYPE "TrackState" AS ENUM ('unused', 'allocated', 'issued', 'uploaded', 'voided');

-- CreateEnum
CREATE TYPE "InvoiceStatus" AS ENUM ('issued', 'queued', 'uploaded', 'failed', 'voided');

-- CreateTable
CREATE TABLE "api_keys" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "prefix" TEXT NOT NULL,
    "keyHash" TEXT NOT NULL,
    "scopes" TEXT[] DEFAULT ARRAY['invoice:write', 'invoice:read', 'track:read']::TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastUsedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "api_keys_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "track_segments" (
    "id" TEXT NOT NULL,
    "period" TEXT NOT NULL,
    "prefix" TEXT NOT NULL,
    "start" INTEGER NOT NULL,
    "end" INTEGER NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'manual',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "track_segments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "track_numbers" (
    "id" TEXT NOT NULL,
    "segmentId" TEXT NOT NULL,
    "period" TEXT NOT NULL,
    "number" TEXT NOT NULL,
    "state" "TrackState" NOT NULL DEFAULT 'unused',
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "track_numbers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "invoices" (
    "id" TEXT NOT NULL,
    "number" TEXT NOT NULL,
    "trackNumberId" TEXT NOT NULL,
    "period" TEXT NOT NULL,
    "randomCode" TEXT NOT NULL,
    "invoiceDate" TEXT NOT NULL,
    "invoiceTime" TEXT NOT NULL,
    "issuedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "buyerTaxId" TEXT NOT NULL,
    "buyerName" TEXT NOT NULL DEFAULT '',
    "buyerEmail" TEXT,
    "invoiceType" TEXT NOT NULL DEFAULT '07',
    "taxType" TEXT NOT NULL DEFAULT '1',
    "taxRate" DECIMAL(5,4) NOT NULL DEFAULT 0.05,
    "carrierType" TEXT,
    "carrierId1" TEXT,
    "carrierId2" TEXT,
    "npoban" TEXT,
    "printMark" TEXT NOT NULL DEFAULT 'N',
    "salesAmount" INTEGER NOT NULL,
    "freeTaxAmount" INTEGER NOT NULL DEFAULT 0,
    "zeroTaxAmount" INTEGER NOT NULL DEFAULT 0,
    "taxAmount" INTEGER NOT NULL,
    "totalAmount" INTEGER NOT NULL,
    "status" "InvoiceStatus" NOT NULL DEFAULT 'issued',
    "xml" TEXT NOT NULL,
    "xmlPath" TEXT,
    "uploadedAt" TIMESTAMP(3),
    "resultCode" TEXT,
    "resultMessage" TEXT,
    "voidReason" TEXT,
    "voidedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "invoices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "invoice_items" (
    "id" TEXT NOT NULL,
    "invoiceId" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "description" TEXT NOT NULL,
    "quantity" DECIMAL(12,4) NOT NULL,
    "unit" TEXT,
    "unitPrice" DECIMAL(12,4) NOT NULL,
    "amount" INTEGER NOT NULL,

    CONSTRAINT "invoice_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "transport_logs" (
    "id" TEXT NOT NULL,
    "invoiceId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "ok" BOOLEAN NOT NULL DEFAULT true,
    "message" TEXT NOT NULL,
    "payload" TEXT,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "transport_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "products" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "unitPrice" INTEGER NOT NULL,
    "unit" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "products_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "buyers" (
    "id" TEXT NOT NULL,
    "taxId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT,
    "address" TEXT,

    CONSTRAINT "buyers_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "api_keys_keyHash_key" ON "api_keys"("keyHash");

-- CreateIndex
CREATE UNIQUE INDEX "track_segments_prefix_start_period_key" ON "track_segments"("prefix", "start", "period");

-- CreateIndex
CREATE UNIQUE INDEX "track_numbers_number_key" ON "track_numbers"("number");

-- CreateIndex
CREATE INDEX "track_numbers_period_state_number_idx" ON "track_numbers"("period", "state", "number");

-- CreateIndex
CREATE UNIQUE INDEX "invoices_number_key" ON "invoices"("number");

-- CreateIndex
CREATE UNIQUE INDEX "invoices_trackNumberId_key" ON "invoices"("trackNumberId");

-- CreateIndex
CREATE INDEX "invoices_period_status_idx" ON "invoices"("period", "status");

-- CreateIndex
CREATE INDEX "invoices_issuedAt_idx" ON "invoices"("issuedAt");

-- CreateIndex
CREATE INDEX "invoices_buyerTaxId_idx" ON "invoices"("buyerTaxId");

-- CreateIndex
CREATE UNIQUE INDEX "invoice_items_invoiceId_seq_key" ON "invoice_items"("invoiceId", "seq");

-- CreateIndex
CREATE INDEX "transport_logs_invoiceId_at_idx" ON "transport_logs"("invoiceId", "at");

-- CreateIndex
CREATE UNIQUE INDEX "buyers_taxId_key" ON "buyers"("taxId");

-- AddForeignKey
ALTER TABLE "track_numbers" ADD CONSTRAINT "track_numbers_segmentId_fkey" FOREIGN KEY ("segmentId") REFERENCES "track_segments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_trackNumberId_fkey" FOREIGN KEY ("trackNumberId") REFERENCES "track_numbers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoice_items" ADD CONSTRAINT "invoice_items_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "invoices"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transport_logs" ADD CONSTRAINT "transport_logs_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "invoices"("id") ON DELETE CASCADE ON UPDATE CASCADE;
