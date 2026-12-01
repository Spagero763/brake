import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { PAGES, type PageMeta } from './src/meta.ts'

const MARK = '<!--page-head-->'
const IMAGE_ALT = 'The Brake gauge: money lost, a trade being refused at the limit line, and the limit.'

// a preview image needs a full address, and the build only knows it on the host or when told
const SITE = (process.env.SITE_URL ?? (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : '')).replace(/\/$/, '')

const esc = (text: string) => text.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')

function head(page: PageMeta): string {
  const title = esc(page.title)
  const description = esc(page.description)
  const url = `${SITE}${page.path}`
  const image = `${SITE}/og.png`
  return [
    `<title>${title}</title>`,
    `<meta name="description" content="${description}" />`,
    ...(SITE ? [`<link rel="canonical" href="${url}" />`, `<meta property="og:url" content="${url}" />`] : []),
    `<meta property="og:type" content="website" />`,
    `<meta property="og:site_name" content="Brake" />`,
    `<meta property="og:title" content="${title}" />`,
    `<meta property="og:description" content="${description}" />`,
    `<meta property="og:image" content="${image}" />`,
    `<meta property="og:image:width" content="1200" />`,
    `<meta property="og:image:height" content="630" />`,
    `<meta property="og:image:alt" content="${esc(IMAGE_ALT)}" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<meta name="twitter:title" content="${title}" />`,
    `<meta name="twitter:description" content="${description}" />`,
    `<meta name="twitter:image" content="${image}" />`,
  ].join('\n    ')
}

/**
 * A single-page app has one HTML file, and a shared link is read without
 * running any script. So the build writes a copy per page that differs only
 * in its head, and the host serves /account from account.html.
 */
function pageHeads(): Plugin {
  const home = head(PAGES[0])
  return {
    name: 'page-heads',
    enforce: 'post',
    transformIndexHtml: { order: 'pre', handler: (html) => html.replace(MARK, home) },
    generateBundle(_, bundle) {
      const index = bundle['index.html']
      if (index?.type !== 'asset') return
      // the faces the first screen is set in are asked for with the page, so the headline does not shift when they land
      const faces = Object.keys(bundle).filter((name) => /(sofia-sans|sofia-sans-condensed|martian-mono)-latin-(wght|wdth)-normal[^/]*\.woff2$/.test(name))
      const preload = faces.map((name) => `<link rel="preload" href="/${name}" as="font" type="font/woff2" crossorigin />`).join('\n    ')
      const html = String(index.source).replace('<link rel="icon"', `${preload}\n    <link rel="icon"`)
      index.source = html
      if (!html.includes(home)) this.error('index.html lost its head before the page copies were made')
      for (const page of PAGES.slice(1)) {
        this.emitFile({ type: 'asset', fileName: `${page.path.slice(1)}.html`, source: html.replace(home, head(page)) })
      }
    },
  }
}

export default defineConfig({
  plugins: [react(), tailwindcss(), pageHeads()],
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
