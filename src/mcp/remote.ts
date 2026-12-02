import { Context } from 'hono'
import { env } from 'hono/adapter'
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp'
import { Bindings } from '../types'
import { createMcpServer } from './server'
import { requireAuth } from '@/utils/auth'
import { parseList } from '@/env'

async function handleMcp(c: Context<{ Bindings: Bindings }>, envValue: Bindings) {
    const server = createMcpServer(envValue)
    const allowedHosts = parseList(envValue.MCP_ALLOWED_HOSTS)
    const allowedOrigins = parseList(envValue.MCP_ALLOWED_ORIGINS)
    const transport = new WebStandardStreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        // 仅在配置了白名单时启用，避免默认值破坏正常部署
        enableDnsRebindingProtection: allowedHosts.length > 0 || allowedOrigins.length > 0,
        allowedHosts,
        allowedOrigins,
    })
    await server.connect(transport)
    return transport.handleRequest(c.req.raw)
}

export async function mcpHandler(c: Context<{ Bindings: Bindings }>) {
    const envValue = env(c)

    const denied = requireAuth(c)
    if (denied) {
        return denied
    }

    return handleMcp(c, envValue)
}
