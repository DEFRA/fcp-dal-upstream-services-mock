import { config } from '../config.js'

const health = {
  plugin: {
    name: 'health',
    register: (server, _options) => {
      server.route({
        method: 'GET',
        path: '/health',
        // the version lets the post-deployment test suite check the deployed release's schemata
        handler: (_request, h) =>
          h.response({
            message: 'success',
            version: config.get('serviceVersion')
          })
      })
    }
  }
}

export { health }
