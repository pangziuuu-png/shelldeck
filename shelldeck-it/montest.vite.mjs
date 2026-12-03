import { defineConfig } from 'vite';
export default defineConfig({ root: 'montest', base: './', logLevel: 'error', build: { outDir: '../montest-dist', emptyOutDir: true }, server: { fs: { allow: ['..'] } } });
