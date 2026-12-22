import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// Nombres fijos: cargo mete estos tres archivos adentro del .exe con include_str!.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: {
    outDir: "../crates/lapipdf-app/assets/ui",
    emptyOutDir: true,
    target: "chrome120",
    modulePreload: false,
    rollupOptions: { output: { entryFileNames: "app.js", assetFileNames: "app[extname]", codeSplitting: false } },
  },
});
