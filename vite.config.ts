import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// Builds the admin screens and copies public/ (the call page) next to them.
export default defineConfig({
  plugins: [react()],
  build: { rolldownOptions: { input: "admin/index.html" } },
});
