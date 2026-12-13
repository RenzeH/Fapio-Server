-- AlterTable：證明聯二維條碼（財政部規格 v1.9），開立當下算好存起來，換金鑰也不會影響已開的發票
ALTER TABLE "invoices" ADD COLUMN     "qrLeft" TEXT,
ADD COLUMN     "qrRight" TEXT;
