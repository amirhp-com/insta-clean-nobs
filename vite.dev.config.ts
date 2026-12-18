import { defineConfig } from 'vite';

// Local playground: dev/index.html mounts the app against the mock Instagram server (npm run mock).
export default defineConfig({
  root: 'dev',
  oxc: { jsx: { runtime: 'automatic', importSource: 'preact' } },
  server: { port: 5173, fs: { allow: ['..'] } },
});
