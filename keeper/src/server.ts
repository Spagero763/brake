import { createServer } from 'node:http'

export type Body = Record<string, unknown>
export type Routes = Record<string, (body: Body) => Promise<unknown>>

/** Pages served from this machine may call the endpoint; nothing else may. */
const LOCAL_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/

/** A JSON control endpoint on the loopback interface. Routes are keyed by method and path. */
export function serve(port: number, routes: Routes) {
  const server = createServer(async (request, response) => {
    const { origin } = request.headers
    const cors: Record<string, string> =
      origin && LOCAL_ORIGIN.test(origin) ? { 'access-control-allow-origin': origin, 'access-control-allow-headers': 'content-type', vary: 'origin' } : {}
    if (request.method === 'OPTIONS') {
      response.writeHead(204, cors)
      return response.end()
    }
    const reply = (status: number, value: unknown) => {
      response.writeHead(status, { 'content-type': 'application/json', ...cors })
      response.end(JSON.stringify(value))
    }
    const route = routes[`${request.method} ${new URL(request.url ?? '/', 'http://local').pathname}`]
    if (!route) return reply(404, { error: 'no such route' })
    try {
      let text = ''
      for await (const chunk of request) text += chunk
      reply(200, await route(text ? (JSON.parse(text) as Body) : {}))
    } catch (e) {
      reply(400, { error: (e as Error).message })
    }
  })
  server.listen(port, '127.0.0.1')
}
