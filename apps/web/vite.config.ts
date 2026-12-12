/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { simployeesToken } from './simployees-token-plugin';

const SERVER = `http://127.0.0.1:${process.env.SIMPLOYEES_PORT || 4317}`;

export default defineConfig({
  // This build is always paired with the P1 server (it used to be detected from a doc file that no longer exists).
  define: { __SIMPLOYEES_P1__: true },
  plugins: [react(), tailwindcss(), simployeesToken()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': { target: SERVER, changeOrigin: true },
      '/ws': { target: SERVER, changeOrigin: true, ws: true },
    },
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    include: ['src/**/*.test.{ts,tsx}'],
    css: false,
  },
});
