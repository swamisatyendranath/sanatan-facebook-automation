import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  base: process.env.CAPACITOR_BUILD === "true" ? "./" : "/sanatan-facebook-automation/",
  plugins: [react()],
  server: { host: "0.0.0.0", port: 5173 },
  build: { outDir: "dist", sourcemap: false }
});
