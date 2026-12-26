import { defineConfig } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';

// 配布しやすいように、スクリプトとスタイルを埋め込んだHTMLファイル1つにまとめる。
export default defineConfig({
  plugins: [viteSingleFile()],
  server: { open: '/chart-editor.html' },
  build: {
    outDir: '../dist',
    emptyOutDir: true,
    target: 'es2022',
    rollupOptions: { input: 'chart-editor.html' },
  },
});
