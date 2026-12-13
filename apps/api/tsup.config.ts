import { defineConfig } from 'tsup'
// 把 @fapio/* 三個 workspace 套件一起打包進 dist（含 Prisma 產生的 client），
// 第三方套件（hono、pg、@prisma/client…）維持 external，由 node_modules 提供。
export default defineConfig({
  entry: ['src/server.ts'],
  format: ['esm'],
  platform: 'node',
  target: 'node24',
  clean: true,
  noExternal: [/^@fapio\//],
  sourcemap: true,
  // 打包進來的 CJS 程式碼（Prisma client 等）會用 require；ESM 輸出要自己給一個
  banner: {
    js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);",
  },
})
