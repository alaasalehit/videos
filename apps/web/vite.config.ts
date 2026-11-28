import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    proxy: { '/api': 'http://127.0.0.1:8085', '/media': 'http://127.0.0.1:8085' },
  },
  build: { sourcemap: false, chunkSizeWarningLimit: 1200 },
});
