// Prisma 7 的 CLI 設定（同 Meetio 的做法：純 CommonJS、零相依，容器內也能讀）。
try {
  require('dotenv/config')
} catch {}
module.exports = {
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: { url: process.env.DATABASE_URL },
}
