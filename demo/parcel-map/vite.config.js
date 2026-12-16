import { fileURLToPath } from 'node:url'
import { defineConfig, loadEnv } from 'vite'

// The DAL mock run locally with `npm run dev` in the repo root (use port 3100 for Docker)
const DEFAULT_MOCK_URL = 'http://localhost:3001/extapi'

// Same defaults as test/contract/check-schema.sh: the deployed DAL mock's KITS proxy
const DEFAULT_KITS_INTERNAL_URL =
  'https://ephemeral-protected.api.dev.cdp-int.defra.cloud/fcp-dal-upstream-services-mock/proxy/internal/extapi'
const DEFAULT_TEST_USER_EMAIL = 'testuser01@defra.gov.uk'

// Only these variables are read, from the environment, the repo's .env or this folder's
// .env files. They stay in the dev server and are never exposed to the browser.
const ENV_PREFIXES = [
  'MOCK_URL',
  'KITS_INTERNAL_URL',
  'CDP_API_KEY',
  'TEST_USER_EMAIL'
]

// Forwards /{prefix}/lms/... to ${url}/lms/..., adding headers. Going through the dev server
// avoids CORS (the mock doesn't send CORS headers) and keeps the API key out of the browser.
const forwardTo = (prefix, url, headers = {}) => {
  const target = new URL(url)
  const basePath = target.pathname.replace(/\/$/, '')
  return {
    [`/${prefix}/`]: {
      target: target.origin,
      changeOrigin: true,
      rewrite: (path) => basePath + path.slice(prefix.length + 1),
      headers,
      configure: (proxy) => {
        proxy.on('proxyReq', (proxyReq) => {
          // Don't pass the browser's localhost cookies on
          proxyReq.removeHeader('cookie')
        })
        proxy.on('error', (error) =>
          console.error(`[${prefix}]`, error.message)
        )
      }
    }
  }
}

export default defineConfig(({ mode }) => {
  const repoRoot = fileURLToPath(new URL('../..', import.meta.url))
  const env = {
    ...loadEnv(mode, repoRoot, ENV_PREFIXES),
    ...loadEnv(mode, process.cwd(), ENV_PREFIXES)
  }

  const kitsInternalUrl = env.KITS_INTERNAL_URL || DEFAULT_KITS_INTERNAL_URL
  if (
    new URL(kitsInternalUrl).hostname.endsWith('cdp-int.defra.cloud') &&
    !env.CDP_API_KEY
  ) {
    console.warn(
      '[mock-proxy] CDP_API_KEY is not set, so requests to the deployed mock will be rejected'
    )
  }
  const kitsHeaders = Object.fromEntries(
    Object.entries({
      email: env.TEST_USER_EMAIL || DEFAULT_TEST_USER_EMAIL,
      'x-api-key': env.CDP_API_KEY
    }).filter(([, value]) => value)
  )

  const proxy = {
    // The local DAL mock (synthetic data)
    ...forwardTo('local-mock', env.MOCK_URL || DEFAULT_MOCK_URL),
    // The DAL mock's KITS proxy (real upstream data), with the internal gateway's headers
    ...forwardTo('mock-proxy', kitsInternalUrl, kitsHeaders)
  }

  return {
    server: { proxy },
    preview: { proxy }
  }
})
