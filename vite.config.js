import { fileURLToPath } from 'node:url';
import tailwind from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { devvit } from '@devvit/start/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react(), tailwind(), devvit()],
  resolve: { alias: { '@': fileURLToPath(new URL('./src/client', import.meta.url)) } },
});
