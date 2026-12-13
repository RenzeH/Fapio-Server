-- CreateEnum
CREATE TYPE "AllowanceStatus" AS ENUM ('issued', 'queued', 'uploaded', 'failed', 'voided');

-- AlterTable
ALTER TABLE "transport_logs" ADD COLUMN     "allowanceId" TEXT,
ALTER COLUMN "invoiceId" DROP NOT NULL;

-- CreateTable
CREATE TABLE "allowances" (
    "id" TEXT NOT NULL,
    "number" TEXT NOT NULL,
    "allowanceDate" TEXT NOT NULL,
    "period" TEXT NOT NULL,
    "buyerTaxId" TEXT NOT NULL,
    "buyerName" TEXT NOT NULL DEFAULT '',
    "buyerEmail" TEXT,
    "totalAmount" INTEGER NOT NULL,
    "taxAmount" INTEGER NOT NULL,
    "status" "AllowanceStatus" NOT NULL DEFAULT 'issued',
    "xml" TEXT NOT NULL,
    "xmlPath" TEXT,
    "uploadedAt" TIMESTAMP(3),
    "resultCode" TEXT,
    "resultMessage" TEXT,
    "voidReason" TEXT,
    "voidedAt" TIMESTAMP(3),
    "voidXmlPath" TEXT,
    "issuedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "issuedByKeyId" TEXT,
    "voidedByKeyId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "allowances_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "allowance_items" (
    "id" TEXT NOT NULL,
    "allowanceId" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "originalInvoiceNumber" TEXT NOT NULL,
    "originalInvoiceDate" TEXT NOT NULL,
    "originalSeq" INTEGER,
    "description" TEXT NOT NULL,
    "quantity" DECIMAL(12,4) NOT NULL,
    "unit" TEXT,
    "unitPrice" DECIMAL(12,4) NOT NULL,
    "amount" INTEGER NOT NULL,
    "tax" INTEGER NOT NULL,
    "taxType" TEXT NOT NULL DEFAULT '1',

    CONSTRAINT "allowance_items_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "allowances_number_key" ON "allowances"("number");

-- CreateIndex
CREATE INDEX "allowances_period_status_idx" ON "allowances"("period", "status");

-- CreateIndex
CREATE INDEX "allowances_issuedAt_idx" ON "allowances"("issuedAt");

-- CreateIndex
CREATE INDEX "allowances_buyerTaxId_idx" ON "allowances"("buyerTaxId");

-- CreateIndex
CREATE INDEX "allowance_items_originalInvoiceNumber_idx" ON "allowance_items"("originalInvoiceNumber");

-- CreateIndex
CREATE UNIQUE INDEX "allowance_items_allowanceId_seq_key" ON "allowance_items"("allowanceId", "seq");

-- CreateIndex
CREATE INDEX "transport_logs_allowanceId_at_idx" ON "transport_logs"("allowanceId", "at");

-- AddForeignKey
ALTER TABLE "transport_logs" ADD CONSTRAINT "transport_logs_allowanceId_fkey" FOREIGN KEY ("allowanceId") REFERENCES "allowances"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "allowance_items" ADD CONSTRAINT "allowance_items_allowanceId_fkey" FOREIGN KEY ("allowanceId") REFERENCES "allowances"("id") ON DELETE CASCADE ON UPDATE CASCADE;
