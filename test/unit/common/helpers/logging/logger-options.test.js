import { Writable } from 'node:stream'
import { pino } from 'pino'
import { afterEach, beforeEach, describe, expect, vi, test } from 'vitest'

describe('logger options: ecs format', () => {
  let lines
  let logger

  beforeEach(async () => {
    vi.stubEnv('LOG_ENABLED', 'true')
    vi.stubEnv('LOG_LEVEL', 'info')
    vi.stubEnv('LOG_FORMAT', 'ecs')
    vi.resetModules()

    const { loggerOptions } =
      await import('../../../../../src/common/helpers/logging/logger-options.js')

    lines = []
    const stream = new Writable({
      write (chunk, _encoding, callback) {
        lines.push(chunk.toString())
        callback()
      }
    })
    logger = pino(loggerOptions, stream)
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.resetModules()
  })

  test.each(['info', 'warn', 'error', 'fatal'])(
    'should output "%s" as log.level',
    (level) => {
      logger[level]('test message')

      const entry = JSON.parse(lines[0])
      expect(entry['log.level']).toBe(level)
      expect(entry).not.toHaveProperty('level')
      expect(entry.message).toBe('test message')
    }
  )

  test('should output the ECS bindings once only', () => {
    logger.info('test message')

    const entry = JSON.parse(lines[0])
    expect(entry['process.pid']).toBe(process.pid)
    expect(entry).toHaveProperty(['host.hostname'])
    expect(lines[0].match(/"service\.name"/g)).toHaveLength(1)
    expect(lines[0].match(/"ecs\.version"/g)).toHaveLength(1)
  })

  test('should still add the payload as url.query', () => {
    logger.info({ payload: { id: 1 } }, 'test message')

    expect(JSON.parse(lines[0]).url).toEqual({ query: '{"id":1}' })
  })
})
