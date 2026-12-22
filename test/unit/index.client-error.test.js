import { describe, expect, test, vi } from 'vitest'
import { createListener } from '../../src/index.js'

describe('createListener client errors', () => {
  test('sends a custom response for invalid header tokens', () => {
    const server = createListener()
    const error = Object.assign(new Error('Invalid header'), {
      code: 'HPE_INVALID_HEADER_TOKEN'
    })
    const socket = {
      writable: true,
      write: vi.fn(),
      destroy: vi.fn()
    }

    server.emit('clientError', error, socket)

    expect(socket.write).toHaveBeenCalledWith(
      expect.stringContaining('HTTP/1.1 400 Bad Request')
    )
    expect(socket.destroy).toHaveBeenCalledOnce()
  })

  test('closes other client errors without rewriting the error code', () => {
    const server = createListener()
    const error = Object.assign(new Error('Connection reset'), {
      code: 'ECONNRESET'
    })
    const socket = {
      writable: true,
      write: vi.fn(),
      destroy: vi.fn()
    }

    server.emit('clientError', error, socket)

    expect(error.code).toBe('ECONNRESET')
    expect(socket.write).not.toHaveBeenCalled()
    expect(socket.destroy).toHaveBeenCalledOnce()
  })
})
