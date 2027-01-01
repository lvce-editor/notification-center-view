import config from '@lvce-editor/eslint-config'
import { defineConfig } from 'eslint/config'

export default defineConfig([
  ...config,
  {
    // test-worker's Test parameter type is not readonly, so this rule reports unchanged e2e files.
    files: ['packages/e2e/**', 'packages/e2e-integration/**'],
    rules: { '@typescript-eslint/prefer-readonly-parameter-types': 'off' },
  },
  {
    // The application runtime has its own Node version in the pinned checkout.
    files: ['.github/workflows/integration.yml'],
    rules: { 'github-actions/node-version-file': 'off' },
  },
])
