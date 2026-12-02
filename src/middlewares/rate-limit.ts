import { Context, MiddlewareHandler } from 'hono'
import { env } from 'hono/adapter'
import { Bindings } from '@/types'
import { parseInteger } from '@/env'

interface RateLimitBucket {
    count: number
    resetAt: number
}

const buckets = new Map<string, RateLimitBucket>()
const MAX_BUCKETS = 10_000
const DEFAULT_RATE_LIMIT_MAX = 600
const DEFAULT_RATE_LIMIT_WINDOW_MS = 60_000

function getClientIp(c: Context): string {
    const cfConnectingIp = c.req.header('cf-connecting-ip')
    if (cfConnectingIp) {
        return cfConnectingIp
    }
    const realIp = c.req.header('x-real-ip')
    if (realIp) {
        return realIp
    }
    const forwardedFor = c.req.header('x-forwarded-for')
    if (forwardedFor) {
        return forwardedFor.split(',')[0]?.trim() || 'unknown'
    }
    const nodeEnv = c.env as unknown as { incoming?: { socket?: { remoteAddress?: string } } }
    if (nodeEnv?.incoming?.socket?.remoteAddress) {
        return nodeEnv.incoming.socket.remoteAddress
    }
    return 'unknown'
}

/**
 * 进程内固定窗口限流。
 *
 * 注意：这是单实例/单 isolate 的兜底限流，不替代网关或 WAF 的分布式限流。
 * `RATE_LIMIT_MAX <= 0` 时关闭。
 */
export const rateLimitMiddleware: MiddlewareHandler<{ Bindings: Bindings }> = async (c, next) => {
    const envValue = env(c)
    const max = parseInteger(envValue.RATE_LIMIT_MAX, DEFAULT_RATE_LIMIT_MAX)
    const windowMs = parseInteger(envValue.RATE_LIMIT_WINDOW_MS, DEFAULT_RATE_LIMIT_WINDOW_MS)
    if (max <= 0 || windowMs <= 0) {
        return next()
    }

    const now = Date.now()
    const key = getClientIp(c)
    let bucket = buckets.get(key)
    if (!bucket || bucket.resetAt <= now) {
        if (buckets.size >= MAX_BUCKETS) {
            for (const [bucketKey, value] of buckets) {
                if (value.resetAt <= now) {
                    buckets.delete(bucketKey)
                }
            }
            // 仍然达到上限时淘汰最早插入的桶，保证内存有界
            if (buckets.size >= MAX_BUCKETS) {
                const oldestKey = buckets.keys().next().value
                if (oldestKey !== undefined) {
                    buckets.delete(oldestKey)
                }
            }
        }
        bucket = { count: 0, resetAt: now + windowMs }
        buckets.set(key, bucket)
    }
    bucket.count += 1

    if (bucket.count > max) {
        const retryAfter = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000))
        c.header('Retry-After', String(retryAfter))
        return c.json({ error: 'Too Many Requests' }, 429)
    }

    return next()
}
