import { Hono } from 'hono'
import { timeout } from 'hono/timeout'
import { cors } from 'hono/cors'
import { secureHeaders } from 'hono/secure-headers'
import { showRoutes } from 'hono/dev'
import { env, getRuntimeKey } from 'hono/adapter'
import { bodyLimit } from 'hono/body-limit'
import { __DEV__, parseList } from './env'
import { loggerMiddleware } from './middlewares/logger'
import { errorhandler, notFoundHandler } from './middlewares/error'
import { rateLimitMiddleware } from './middlewares/rate-limit'
import { Bindings } from './types'
import routes from './routes'
import { mcpHandler } from './mcp/remote'

const app = new Hono<{ Bindings: Bindings }>()
app.use(loggerMiddleware)
app.use(rateLimitMiddleware)
app.use((c, next) => {
    const TIMEOUT = parseInt(env(c).TIMEOUT) || 60000
    return timeout(TIMEOUT)(c, next)
})
app.use((c, next) => {
    const MAX_BODY_SIZE = parseInt(env(c).MAX_BODY_SIZE) || 100 * 1024 * 1024 // 默认 100MB
    return bodyLimit({ maxSize: MAX_BODY_SIZE })(c, next)
})

app.use(async (c, next) => {
    const allowedOrigins = parseList(env(c).CORS_ORIGINS)
    if (!allowedOrigins.length) {
        return next()
    }
    return cors({
        origin: (origin) => (allowedOrigins.includes(origin) ? origin : null),
        allowMethods: ['GET', 'HEAD', 'POST', 'OPTIONS'],
        allowHeaders: ['Authorization', 'Content-Type'],
        maxAge: 600,
    })(c, next)
})
app.use(secureHeaders())

app.onError(errorhandler)
app.notFound(notFoundHandler)

app.all('/', (c) => c.json({
    message: 'Hello Hono!',
}))

app.all('/runtime', (c) => c.json({
    runtime: getRuntimeKey(),
    ...(__DEV__ ? { nodeVersion: process.version } : {}),
}))

app.route('/', routes)

app.all('/mcp', mcpHandler)

if (__DEV__) {
    showRoutes(app, {
        verbose: true,
    })
}

export default app
