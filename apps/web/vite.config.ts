import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    host: "127.0.0.1",
    port: 4173,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:4170",
        changeOrigin: false
      },
      "/artifacts": {
        target: "http://127.0.0.1:4170",
        changeOrigin: false
      },
      "/ws": {
        target: "ws://127.0.0.1:4170",
        ws: true
      }
    }
  }
});
