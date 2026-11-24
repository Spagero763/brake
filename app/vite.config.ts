import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  define: {
    'process.env': {},
  },
  resolve: {
    alias: { '@': '/src' },
  },
  server: {
    host: true,
    port: 5199,
    strictPort: true,
  },
  build: {
    target: 'es2022',
    rolldownOptions: {
      output: {
        advancedChunks: {
          groups: [
            // a group takes what its modules depend on, so the ones every page needs claim theirs before the chain chunk can
            { name: 'react', test: /node_modules[\\/](\.pnpm[\\/])?(react|react-dom|react-router|react-router-dom|scheduler)@/, priority: 3 },
            { name: 'motion', test: /node_modules[\\/].*(motion|framer-motion|gsap|lenis)/, priority: 2 },
            { name: 'solana', test: /node_modules[\\/].*(@solana|bn\.js|borsh|buffer|@noble)/, priority: 1 },
          ],
        },
      },
    },
  },
})
