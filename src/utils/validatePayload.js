import SwaggerParser from '@apidevtools/swagger-parser'
import Ajv from 'ajv'
import addFormats from 'ajv-formats'
import path from 'path'
import { fileURLToPath } from 'url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

export async function loadSchema (schema) {
  const fullPath = path.join(__dirname, '../', schema)

  return await SwaggerParser.dereference(fullPath)
}

export const ajv = new Ajv({ strict: false })
addFormats(ajv)

// reports every error, for handlers whose response depends on which rules failed
const ajvAllErrors = new Ajv({ strict: false, allErrors: true })
addFormats(ajvAllErrors)

export async function createPayloadValidator (
  schemaPath,
  path,
  { allErrors = false } = {}
) {
  const schema = path(await loadSchema(schemaPath))
  const validate = (allErrors ? ajvAllErrors : ajv).compile(schema)

  return validate
}
