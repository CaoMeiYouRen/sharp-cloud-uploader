import dotenv from 'dotenv'
import { getRuntimeKey } from 'hono/adapter'
dotenv.config({
    path: [
        '.env.local',
        '.env',
    ],
})

/**
 * 解析布尔配置。未设置或无法识别时返回 defaultValue。
 */
export function isTruthy(value: unknown, defaultValue = false): boolean {
    if (value === undefined || value === null || value === '') {
        return defaultValue
    }
    const normalized = String(value).trim().toLowerCase()
    if (['true', '1', 'yes', 'on'].includes(normalized)) {
        return true
    }
    if (['false', '0', 'no', 'off'].includes(normalized)) {
        return false
    }
    return defaultValue
}

/**
 * 解析整数配置。未设置或非法时返回 fallback。
 */
export function parseInteger(value: unknown, fallback: number): number {
    const parsed = Number.parseInt(String(value ?? ''), 10)
    return Number.isFinite(parsed) ? parsed : fallback
}

/**
 * 解析逗号分隔列表。
 */
export function parseList(value: unknown): string[] {
    if (!value) {
        return []
    }
    return String(value)
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean)
}

export const __PROD__ = process.env.NODE_ENV === 'production'
export const __DEV__ = process.env.NODE_ENV === 'development'

export const PORT = parseInt(process.env.PORT || '3000') || 3000

// 是否写入日志到文件
export const LOGFILES = process.env.LOGFILES === 'true'

export const LOG_LEVEL = process.env.LOG_LEVEL || (__DEV__ ? 'silly' : 'http')
// 判断当前运行时 是否是 Cloudflare Workers
export const IS_CLOUDFLARE_WORKERS = process.env.RUNTIME_KEY === 'cloudflare-workers' || getRuntimeKey() === 'workerd'
