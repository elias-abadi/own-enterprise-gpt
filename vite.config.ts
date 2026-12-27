import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  root: "web",
  plugins: [react()],
  build: { outDir: "../dist", emptyOutDir: true },
  // During development, Vite passes all requests for /api and /pdfjs on to our server.
  server: { host: "127.0.0.1", port: 5173, strictPort: true, proxy: { "^/(api|pdfjs)/": { target: "http://127.0.0.1:3000", changeOrigin: false } } },
});
