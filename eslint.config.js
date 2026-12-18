import { globalIgnores } from 'eslint/config'
import { neostandard, resolveIgnoresFromGitignore } from 'neostandard'

export default [
  globalIgnores([...resolveIgnoresFromGitignore(), 'version1-open-api-spec/']),
  ...neostandard()
]
