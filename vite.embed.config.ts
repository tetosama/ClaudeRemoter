import { defineConfig } from "vite";
import base from "./vite.config";

// A single ES module and stylesheet. The library build inlines fonts and images.
export default defineConfig({
  ...base, root: ".", publicDir: false, base: "./",
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
  css: { postcss: { plugins: [{
    postcssPlugin: "remoter-shadow",
    Rule(rule) {
      if (rule.source?.input.file?.endsWith("/app/styles.css"))
        rule.selector = rule.selector.replace(/:root/g, ".remoter").replace(/^(html, )?body\b/, ".remoter");
    }
  }] } },
  build: {
    outDir: "dist/embed", emptyOutDir: true,
    lib: { entry: "src/web/embed/index.tsx", formats: ["es"], fileName: () => "remoter.js", cssFileName: "remoter" },
    rollupOptions: { output: { inlineDynamicImports: true } },
  },
});
