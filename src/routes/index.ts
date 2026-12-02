import { Buffer } from 'buffer'
import { Context, Hono } from 'hono'
import { env } from 'hono/adapter'
import dayjs from 'dayjs'
import { BlankInput } from 'hono/types'
import { Bindings } from '../types'
import {
    readBodyWithLimit,
    ResponseTooLargeError,
    safeFetch,
    UnsafeContentEncodingError,
    UnsafeUrlError,
} from '@/utils/fetch'
import {
    generateRandomId,
    getFileType,
    getFileExtension,
    normalizeContentType,
} from '@/utils/file'
import { getHeaders } from '@/utils/referers'
import { StorageFactory } from '@/libs/storage-factory'
import { compressImage, Format, SvgUploadDisabledError } from '@/utils/sharp'
import { InvalidSvgError } from '@/utils/svg'
import { requireAuth } from '@/utils/auth'
import { isTruthy, parseInteger } from '@/env'
import { isUrlWithinBase } from '@/utils/url'

const app = new Hono<{ Bindings: Bindings }>()

app.on('POST', ['/upload-from-url', '/upload-from-body'], async (c, next) => {
    const denied = requireAuth(c)
    if (denied) {
        return denied
    }
    return next()
})

function isSvgUploadEnabled(envValue: Bindings): boolean {
    return isTruthy(envValue.SVG_SANITIZE, true)
}

function respondFetchError(c: Context<{ Bindings: Bindings }, string, BlankInput>, error: unknown) {
    if (error instanceof UnsafeContentEncodingError) {
        return c.json({ error: 'Brotli encoded responses are not supported' }, 400)
    }
    if (error instanceof UnsafeUrlError) {
        return c.json({ error: error.message }, 400)
    }
    if (error instanceof ResponseTooLargeError) {
        return c.json({ error: 'Image size exceeds the limit' }, 413)
    }
    if (error instanceof InvalidSvgError) {
        return c.json({ error: 'Invalid SVG content' }, 400)
    }
    if (error instanceof SvgUploadDisabledError) {
        return c.json({ error: 'SVG upload is disabled' }, 400)
    }
    if (error instanceof DOMException && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
        return c.json({ error: 'Upstream request timed out' }, 504)
    }
    throw error
}

const handleUpload = async (c: Context<{ Bindings: Bindings }, string, BlankInput>, body: Buffer, contentTypeRaw: string | null) => {
    const envValue = env(c)
    const MAX_BODY_SIZE = parseInteger(envValue.MAX_BODY_SIZE, 100 * 1024 * 1024)
    const BUCKET_PREFIX = envValue.BUCKET_PREFIX || ''
    const STORAGE_TYPE = envValue.STORAGE_TYPE || 's3'
    const quality = (() => {
        const parsed = parseInteger(envValue.IMAGE_QUALITY, 90)
        return Math.min(Math.max(parsed, 1), 100)
    })()

    const contentType = normalizeContentType(contentTypeRaw)
    if (!contentType || !contentType.startsWith('image/')) {
        return c.json({ error: 'Invalid image format' }, 400)
    }

    const extension = getFileExtension(contentType)
    if (!extension) {
        return c.json({ error: 'Unsupported image format' }, 400)
    }
    const svgEnabled = isSvgUploadEnabled(envValue)
    if (extension === 'svg' && !svgEnabled) {
        return c.json({ error: 'SVG upload is disabled' }, 400)
    }

    if (body.byteLength > MAX_BODY_SIZE) {
        return c.json({ error: 'Image size exceeds the limit' }, 400)
    }

    const timestamp = dayjs().format('YYYYMMDDHHmmssSSS') // 时间戳
    const key = `${BUCKET_PREFIX}${timestamp}-${generateRandomId()}.${extension}` // 文件名
    const storage = StorageFactory.getStorage(STORAGE_TYPE, envValue)
    const compressedBody = await compressImage(body, extension as Format, quality, { sanitizeSvg: svgEnabled })
    const result = await storage.upload(compressedBody, key, contentType)
    return c.json({ ...result, success: true, status: 200 }, 200)
}

// 从URL转存图片
app.post('/upload-from-url', async (c) => {
    let payload: unknown
    try {
        payload = await c.req.json()
    } catch {
        return c.json({ error: 'Invalid JSON body' }, 400)
    }
    const url = typeof payload === 'object' && payload !== null && 'url' in payload
        ? (payload as { url?: unknown }).url
        : undefined
    if (typeof url !== 'string' || !url.trim()) {
        return c.json({ error: 'URL is required' }, 400)
    }

    const envValue = env(c)
    const BASE_URL = envValue.S3_BASE_URL || envValue.R2_BASE_URL
    if (BASE_URL && isUrlWithinBase(url, BASE_URL)) { // 如果已经保存到 S3/R2，直接返回
        return c.json({ url, status: 200 }, 200)
    }

    const MAX_BODY_SIZE = parseInteger(envValue.MAX_BODY_SIZE, 100 * 1024 * 1024)
    const configuredDownloadLimit = parseInteger(envValue.MAX_DOWNLOAD_SIZE, 0)
    const maxDownloadSize = configuredDownloadLimit > 0 ? configuredDownloadLimit : MAX_BODY_SIZE
    const timeoutMs = (() => {
        const parsed = parseInteger(envValue.TIMEOUT, 60000)
        return parsed > 0 ? parsed : 60000
    })()

    let response: Response
    try {
        // CVE-2026-111497：拒绝 br 响应，避免 Node 的 Brotli 解码器处理不可信数据
        response = await safeFetch(url, {
            headers: getHeaders(url),
            signal: AbortSignal.timeout(timeoutMs),
        })
    } catch (error) {
        return respondFetchError(c, error)
    }

    if (!response.ok) {
        await response.body?.cancel().catch(() => undefined)
        return c.json({ error: `下载失败: HTTP ${response.status}` }, 400)
    }

    let body: Buffer
    try {
        body = await readBodyWithLimit(response, maxDownloadSize)
    } catch (error) {
        return respondFetchError(c, error)
    }
    const contentType = normalizeContentType(response.headers.get('Content-Type'))
        || await getFileType(body)
        || 'application/octet-stream' // 如果没有Content-Type头，尝试从body中检测
    return handleUpload(c, body, contentType)
})

// 从请求body中转存图片
app.post('/upload-from-body', async (c) => {
    const body = Buffer.from(await c.req.arrayBuffer())
    const contentType = c.req.header('Content-Type')
        || await getFileType(body)
        || 'application/octet-stream' // 如果没有Content-Type头，尝试从body中检测
    return handleUpload(c, body, contentType)
})

export default app
