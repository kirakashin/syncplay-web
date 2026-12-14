import { defineConfig } from 'vite';

// libmedia needs SharedArrayBuffer (multithreaded wasm decoders) => page must be cross-origin isolated.
const isolation = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
};

export default defineConfig({
  server: {
    headers: isolation,
    proxy: {
      // local dev: run the bridge (../bridge) on 8998
      '/ws': { target: 'ws://127.0.0.1:8998', ws: true },
    },
  },
  preview: { headers: isolation },
  build: { target: 'es2022' },
});
