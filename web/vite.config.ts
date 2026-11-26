import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// Deploying under a sub-path (a GitHub Pages project site lives at user.github.io/<repo>/)?
// Set it via the environment:
//   VITE_BASE=/hand-activity/ npm run build
// Every asset path goes through import.meta.env.BASE_URL and resolves against document.baseURI,
// so this single value is all you change. Local development defaults to '/'.
export default defineConfig({
  base: process.env.VITE_BASE || '/',
  plugins: [react()],
})
