-- CreateTable：伺服器設定（單列），有值就蓋過環境變數
CREATE TABLE "server_settings" (
    "id" TEXT NOT NULL DEFAULT 'singleton',
    "sellerName" TEXT,
    "sellerTaxId" TEXT,
    "sellerAddress" TEXT,
    "sellerPersonInCharge" TEXT,
    "sellerEmail" TEXT,
    "qrAesKey" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "updatedByKeyId" TEXT,

    CONSTRAINT "server_settings_pkey" PRIMARY KEY ("id")
);
