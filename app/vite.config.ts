import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Relative base so the build works on GitHub Pages under /comp/ and anywhere else.
// `npm run deploy:build` writes the site to ../docs, which GitHub Pages serves.
export default defineConfig({
  plugins: [react()],
  base: "./",
});
