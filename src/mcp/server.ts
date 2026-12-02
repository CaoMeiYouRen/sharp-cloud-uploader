import { Buffer } from 'buffer'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp'
import * as z from 'zod/v4'
import dayjs from 'dayjs'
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
    sanitizeFilename,
} from '@/utils/file'
import { getHeaders } from '@/utils/referers'
import { StorageFactory } from '@/libs/storage-factory'
import { compressImage, Format, SvgUploadDisabledError } from '@/utils/sharp'
import { InvalidSvgError } from '@/utils/svg'
import { isTruthy, parseInteger } from '@/env'
import { isUrlWithinBase } from '@/utils/url'

function getEnvValue(env: Bindings) {
    const STORAGE_TYPE = env.STORAGE_TYPE || 's3'
    const BUCKET_PREFIX = env.BUCKET_PREFIX || ''
    const IMAGE_QUALITY = (() => {
        const parsed = parseInteger(env.IMAGE_QUALITY, 90)
        return Math.min(Math.max(parsed, 1), 100)
    })()
    const MAX_BODY_SIZE = parseInteger(env.MAX_BODY_SIZE, 100 * 1024 * 1024)
    const configuredDownloadLimit = parseInteger(env.MAX_DOWNLOAD_SIZE, 0)
    const MAX_DOWNLOAD_SIZE = configuredDownloadLimit > 0 ? configuredDownloadLimit : MAX_BODY_SIZE
    const TIMEOUT = (() => {
        const parsed = parseInteger(env.TIMEOUT, 60000)
        return parsed > 0 ? parsed : 60000
    })()
    const SVG_SANITIZE = isTruthy(env.SVG_SANITIZE, true)
    const BASE_URL = env.S3_BASE_URL || env.R2_BASE_URL
    return { STORAGE_TYPE, BUCKET_PREFIX, IMAGE_QUALITY, MAX_BODY_SIZE, MAX_DOWNLOAD_SIZE, TIMEOUT, SVG_SANITIZE, BASE_URL }
}

function describeUploadError(error: unknown): string {
    if (error instanceof UnsafeContentEncodingError) {
        return '不支持 Brotli 编码的响应'
    }
    if (error instanceof UnsafeUrlError) {
        return error.message
    }
    if (error instanceof ResponseTooLargeError) {
        return '图片大小超过限制'
    }
    if (error instanceof InvalidSvgError) {
        return '无效的 SVG 内容'
    }
    if (error instanceof SvgUploadDisabledError) {
        return 'SVG 上传已禁用'
    }
    if (error instanceof DOMException && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
        return '下载超时'
    }
    return '上传失败'
}

export function createMcpServer(env: Bindings): McpServer {
    const server = new McpServer({
        name: 'sharp-cloud-uploader',
        version: '1.3.3',
    })

    server.registerTool(
        'upload_image_from_url',
        {
            description: '从指定的远程 URL 下载图片，使用 sharp 进行智能压缩，上传到云存储（S3/R2/Vercel Blob），返回可访问的图片链接',
            inputSchema: z.object({
                url: z.string().url().describe('图片的远程 URL 地址'),
                quality: z.number().int().min(1).max(100).optional().describe('压缩质量 (1-100)，默认使用服务端配置'),
            }),
        },
        async ({ url, quality }) => {
            const { STORAGE_TYPE, BUCKET_PREFIX, IMAGE_QUALITY, MAX_DOWNLOAD_SIZE, TIMEOUT, SVG_SANITIZE, BASE_URL } = getEnvValue(env)
            const finalQuality = quality ?? IMAGE_QUALITY

            // 去重：如果已经是 S3/R2 上的图片，直接返回
            if (BASE_URL && isUrlWithinBase(url, BASE_URL)) {
                return {
                    content: [{ type: 'text' as const, text: JSON.stringify({ url, status: 200, success: true, deduplicated: true }) }],
                }
            }

            try {
                const headers = getHeaders(url)
                // CVE-2026-111497：拒绝 br 响应，避免 Node 的 Brotli 解码器处理不可信数据
                const response = await safeFetch(url, {
                    headers,
                    signal: AbortSignal.timeout(TIMEOUT),
                })
                if (!response.ok) {
                    await response.body?.cancel().catch(() => undefined)
                    return {
                        content: [{ type: 'text' as const, text: `下载失败: HTTP ${response.status} ${response.statusText}` }],
                        isError: true,
                    }
                }

                const body = await readBodyWithLimit(response, MAX_DOWNLOAD_SIZE)
                const contentType = normalizeContentType(response.headers.get('Content-Type'))
                    || await getFileType(body)
                    || 'application/octet-stream'

                if (!contentType.startsWith('image/')) {
                    return {
                        content: [{ type: 'text' as const, text: `不支持的文件类型: ${contentType}` }],
                        isError: true,
                    }
                }

                const extension = getFileExtension(contentType)
                if (!extension) {
                    return {
                        content: [{ type: 'text' as const, text: `不支持的文件类型: ${contentType}` }],
                        isError: true,
                    }
                }
                if (extension === 'svg' && !SVG_SANITIZE) {
                    return {
                        content: [{ type: 'text' as const, text: 'SVG 上传已禁用' }],
                        isError: true,
                    }
                }

                const timestamp = dayjs().format('YYYYMMDDHHmmssSSS')
                const key = `${BUCKET_PREFIX}${timestamp}-${generateRandomId()}.${extension}`

                const storage = StorageFactory.getStorage(STORAGE_TYPE, env)
                const compressedBody = await compressImage(Buffer.from(body), extension as Format, finalQuality, { sanitizeSvg: SVG_SANITIZE })
                const result = await storage.upload(compressedBody, key, contentType)

                return {
                    content: [{ type: 'text' as const, text: JSON.stringify({ ...result, success: true, status: 200 }) }],
                }
            } catch (error) {
                return {
                    content: [{ type: 'text' as const, text: describeUploadError(error) }],
                    isError: true,
                }
            }
        },
    )

    server.registerTool(
        'upload_image_from_base64',
        {
            description: '接收 Base64 编码的图片数据（支持 data URI 格式），使用 sharp 压缩后上传到云存储，返回可访问的图片链接',
            inputSchema: z.object({
                base64: z.string().describe('Base64 编码的图片数据，支持 `data:image/xxx;base64,...` data URI 格式'),
                quality: z.number().int().min(1).max(100).optional().describe('压缩质量 (1-100)，默认使用服务端配置'),
                filename: z.string().optional().describe('自定义文件名（不含路径前缀，仅允许字母数字点下划线短横线），会附加随机前缀以避免覆盖已有对象'),
            }),
        },
        async ({ base64, quality, filename }) => {
            const { STORAGE_TYPE, BUCKET_PREFIX, IMAGE_QUALITY, MAX_BODY_SIZE, SVG_SANITIZE } = getEnvValue(env)
            const finalQuality = quality ?? IMAGE_QUALITY

            try {
                // 处理 data URI 格式
                let base64Data = base64
                let detectedContentType: string | undefined
                const dataUriMatch = base64Data.match(/^data:([^;]+);base64,(.+)$/)
                if (dataUriMatch) {
                    detectedContentType = dataUriMatch[1]
                    base64Data = dataUriMatch[2]
                }

                const body = Buffer.from(base64Data, 'base64')

                if (body.byteLength > MAX_BODY_SIZE) {
                    return {
                        content: [{ type: 'text' as const, text: `图片大小超过限制 (${MAX_BODY_SIZE} bytes)` }],
                        isError: true,
                    }
                }

                const contentType = normalizeContentType(detectedContentType)
                    || await getFileType(body)
                    || 'application/octet-stream'

                if (!contentType.startsWith('image/')) {
                    return {
                        content: [{ type: 'text' as const, text: `不支持的文件类型: ${contentType}` }],
                        isError: true,
                    }
                }

                const extension = getFileExtension(contentType)
                if (!extension) {
                    return {
                        content: [{ type: 'text' as const, text: `不支持的文件类型: ${contentType}` }],
                        isError: true,
                    }
                }
                if (extension === 'svg' && !SVG_SANITIZE) {
                    return {
                        content: [{ type: 'text' as const, text: 'SVG 上传已禁用' }],
                        isError: true,
                    }
                }

                const safeFilename = filename ? sanitizeFilename(filename) : null
                if (filename && !safeFilename) {
                    return {
                        content: [{ type: 'text' as const, text: '非法文件名：仅允许字母、数字、点、下划线和短横线，且不能包含路径' }],
                        isError: true,
                    }
                }

                const timestamp = dayjs().format('YYYYMMDDHHmmssSSS')
                // 即使提供了自定义文件名，也加上随机前缀，避免覆盖桶内已有对象
                const key = safeFilename
                    ? `${BUCKET_PREFIX}${timestamp}-${generateRandomId()}-${safeFilename}`
                    : `${BUCKET_PREFIX}${timestamp}-${generateRandomId()}.${extension}`

                const storage = StorageFactory.getStorage(STORAGE_TYPE, env)
                const compressedBody = await compressImage(body, extension as Format, finalQuality, { sanitizeSvg: SVG_SANITIZE })
                const result = await storage.upload(compressedBody, key, contentType)

                return {
                    content: [{ type: 'text' as const, text: JSON.stringify({ ...result, success: true, status: 200 }) }],
                }
            } catch (error) {
                return {
                    content: [{ type: 'text' as const, text: describeUploadError(error) }],
                    isError: true,
                }
            }
        },
    )

    server.registerTool(
        'get_runtime_info',
        {
            description: '获取图片上传服务的运行状态和配置信息',
            inputSchema: z.object({}).strict(),
        },
        async () => {
            const { STORAGE_TYPE, BUCKET_PREFIX, IMAGE_QUALITY, MAX_BODY_SIZE } = getEnvValue(env)
            return {
                content: [{
                    type: 'text' as const,
                    text: JSON.stringify({
                        storageType: STORAGE_TYPE,
                        bucketPrefix: BUCKET_PREFIX,
                        defaultQuality: IMAGE_QUALITY,
                        maxBodySize: MAX_BODY_SIZE,
                        version: '1.3.3',
                    }),
                }],
            }
        },
    )

    server.registerResource(
        'config',
        'image-uploader://config',
        {
            title: 'Image Uploader Configuration',
            mimeType: 'application/json',
        },
        async () => {
            const { STORAGE_TYPE, BUCKET_PREFIX, IMAGE_QUALITY, MAX_BODY_SIZE, TIMEOUT } = getEnvValue(env)
            return {
                contents: [{
                    uri: 'image-uploader://config',
                    mimeType: 'application/json',
                    text: JSON.stringify({
                        storageType: STORAGE_TYPE,
                        bucketPrefix: BUCKET_PREFIX,
                        defaultQuality: IMAGE_QUALITY,
                        maxBodySize: MAX_BODY_SIZE,
                        timeout: TIMEOUT,
                        version: '1.3.3',
                    }, null, 2),
                }],
            }
        },
    )

    return server
}
