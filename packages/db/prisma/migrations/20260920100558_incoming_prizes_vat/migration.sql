-- CreateTable
CREATE TABLE "incoming_invoices" (
    "id" TEXT NOT NULL,
    "invoiceNumber" TEXT NOT NULL,
    "invoiceDate" TEXT NOT NULL,
    "invoiceTime" TEXT,
    "period" TEXT NOT NULL,
    "currentStatus" TEXT NOT NULL DEFAULT '',
    "sellerId" TEXT NOT NULL,
    "sellerName" TEXT,
    "buyerId" TEXT NOT NULL,
    "taxType" TEXT NOT NULL DEFAULT '1',
    "salesAmount" INTEGER NOT NULL,
    "freeTaxAmount" INTEGER NOT NULL DEFAULT 0,
    "zeroTaxAmount" INTEGER NOT NULL DEFAULT 0,
    "taxAmount" INTEGER NOT NULL,
    "totalAmount" INTEGER NOT NULL,
    "deductible" BOOLEAN NOT NULL DEFAULT true,
    "source" TEXT NOT NULL DEFAULT 'E0502',
    "importedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "incoming_invoices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "incoming_invoice_items" (
    "id" TEXT NOT NULL,
    "invoiceId" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "description" TEXT NOT NULL,
    "quantity" DECIMAL(12,4) NOT NULL,
    "unit" TEXT,
    "unitPrice" DECIMAL(12,4) NOT NULL,
    "amount" INTEGER NOT NULL,

    CONSTRAINT "incoming_invoice_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "incoming_allowances" (
    "id" TEXT NOT NULL,
    "allowanceNumber" TEXT NOT NULL,
    "allowanceDate" TEXT NOT NULL,
    "period" TEXT NOT NULL,
    "currentStatus" TEXT NOT NULL DEFAULT '',
    "sellerId" TEXT NOT NULL,
    "buyerId" TEXT NOT NULL,
    "totalAmount" INTEGER NOT NULL,
    "taxAmount" INTEGER NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'E0503',
    "importedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "incoming_allowances_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "prizes" (
    "id" TEXT NOT NULL,
    "invoiceNumber" TEXT NOT NULL,
    "yearMonth" TEXT NOT NULL,
    "invoiceDate" TEXT NOT NULL,
    "buyerId" TEXT NOT NULL,
    "totalAmount" INTEGER NOT NULL,
    "prizeType" TEXT NOT NULL,
    "prizeAmount" INTEGER NOT NULL,
    "carrierType" TEXT,
    "carrierId1" TEXT,
    "depositMark" TEXT,
    "notifiedAt" TIMESTAMP(3),
    "importedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "prizes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vat_periods" (
    "id" TEXT NOT NULL,
    "period" TEXT NOT NULL,
    "previousCredit" INTEGER NOT NULL DEFAULT 0,
    "otherPurchase" INTEGER NOT NULL DEFAULT 0,
    "otherPurchaseTax" INTEGER NOT NULL DEFAULT 0,
    "nonDeductible" INTEGER NOT NULL DEFAULT 0,
    "note" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "vat_periods_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "incoming_invoices_invoiceNumber_key" ON "incoming_invoices"("invoiceNumber");

-- CreateIndex
CREATE INDEX "incoming_invoices_period_idx" ON "incoming_invoices"("period");

-- CreateIndex
CREATE INDEX "incoming_invoices_sellerId_idx" ON "incoming_invoices"("sellerId");

-- CreateIndex
CREATE UNIQUE INDEX "incoming_invoice_items_invoiceId_seq_key" ON "incoming_invoice_items"("invoiceId", "seq");

-- CreateIndex
CREATE UNIQUE INDEX "incoming_allowances_allowanceNumber_key" ON "incoming_allowances"("allowanceNumber");

-- CreateIndex
CREATE INDEX "incoming_allowances_period_idx" ON "incoming_allowances"("period");

-- CreateIndex
CREATE INDEX "prizes_yearMonth_idx" ON "prizes"("yearMonth");

-- CreateIndex
CREATE UNIQUE INDEX "prizes_invoiceNumber_prizeType_key" ON "prizes"("invoiceNumber", "prizeType");

-- CreateIndex
CREATE UNIQUE INDEX "vat_periods_period_key" ON "vat_periods"("period");

-- AddForeignKey
ALTER TABLE "incoming_invoice_items" ADD CONSTRAINT "incoming_invoice_items_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "incoming_invoices"("id") ON DELETE CASCADE ON UPDATE CASCADE;
