import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  // 后端 server.js 从 dist2 读取静态产物，且 dist2 纳入发布，构建直接输出到这里。
  // emptyOutDir 关闭：宿主的回收站策略会拦截清空目录，改为就地覆盖写入。
  build: {
    outDir: "dist2",
    emptyOutDir: false,
    sourcemap: false,        // 不输出 .map，防源码直读
    minify: true,            // 生产压缩 + 标识符 mangle（默认 oxc/esbuild minifier）
    cssMinify: true,
    reportCompressedSize: false,
  },
})
