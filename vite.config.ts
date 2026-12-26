import { defineConfig } from "vite"
import react from "@vitejs/plugin-react"

export default defineConfig({
  define: {
    __STUDIO_ANDROID__: JSON.stringify(
      process.env.VITE_STUDIO_ANDROID === "1" || process.env.TAURI_ENV_PLATFORM === "android",
    ),
  },
  plugins: [react()],
  clearScreen: false,
  server: {
    host: "127.0.0.1",
    port: 1472,
    strictPort: true,
    watch: { ignored: ["**/src-tauri/**", "**/crates/**", "**/runtime/**", "**/artifacts/**"] },
  },
  build: { target: "es2022", chunkSizeWarningLimit: 1000 },
})
