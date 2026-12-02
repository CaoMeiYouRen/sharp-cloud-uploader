import { Context } from 'hono'
import { env } from 'hono/adapter'
import { Bindings } from '@/types'
import { isTruthy } from '@/env'

export const MISSING_AUTH_CONFIG_MESSAGE = '服务端未配置 AUTH_TOKEN，已拒绝未认证请求。请设置 AUTH_TOKEN，或显式设置 ALLOW_UNAUTHENTICATED=true 允许匿名访问。'

/**
 * 常量时间字符串比较，避免通过响应时间推测 token。
 */
export function constantTimeEqual(left: string, right: string): boolean {
    const leftBytes = new TextEncoder().encode(left)
    const rightBytes = new TextEncoder().encode(right)
    let diff = leftBytes.length ^ rightBytes.length
    const length = Math.max(leftBytes.length, rightBytes.length)
    for (let index = 0; index < length; index++) {
        diff |= (leftBytes[index] ?? 0) ^ (rightBytes[index] ?? 0)
    }
    return diff === 0
}

/**
 * 校验 Bearer 认证。
 *
 * - 设置了 AUTH_TOKEN：必须携带正确 token。
 * - 未设置 AUTH_TOKEN：默认拒绝（失败关闭）；仅 ALLOW_UNAUTHENTICATED=true 时放行。
 *
 * @returns 需要直接返回的 Response；通过校验时返回 null。
 */
export function requireAuth(c: Context<{ Bindings: Bindings }>): Response | null {
    const envValue = env(c)
    const authToken = envValue.AUTH_TOKEN

    if (!authToken) {
        if (isTruthy(envValue.ALLOW_UNAUTHENTICATED, false)) {
            return null
        }
        return c.json({ error: MISSING_AUTH_CONFIG_MESSAGE }, 503)
    }

    const authHeader = c.req.header('Authorization')
    const token = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : null
    if (!token || !constantTimeEqual(token, authToken)) {
        return c.json({ error: 'Unauthorized' }, 401)
    }

    return null
}
