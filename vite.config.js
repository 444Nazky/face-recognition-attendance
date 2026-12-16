import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Saat mode demo web (npm run demo) di laptop, /api diteruskan ke server
// Ubuntu supaya kamera tetap boleh dibuka browser (localhost = secure context).
const API_TARGET = process.env.VITE_API_TARGET || 'http://192.168.1.123:8081';

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      '/api': API_TARGET,
    },
  },
  build: {
    outDir: 'dist',
    chunkSizeWarningLimit: 3000,
  },
});
