import { fileTypeFromBuffer } from 'file-type'

const MIME_TYPE_EXTENSION_MAP: Record<string, string> = {
    'image/jpeg': 'jpg',
    'image/png': 'png',
    'image/gif': 'gif',
    'image/webp': 'webp',
    'image/bmp': 'bmp',
    'image/tiff': 'tiff',
    'image/svg+xml': 'svg',
    'image/jp2': 'jp2',
    'image/avif': 'avif',
    'image/heif': 'heif',
    'image/jxl': 'jxl',
}

/**
 * 获取文件类型
 * @param buffer 文件buffer
 * @returns 文件类型
 */
export const getFileType = async (buffer: Buffer) => {
    const fileType = await fileTypeFromBuffer(buffer)
    return fileType?.mime
}

/**
 * 规范化 Content-Type：去掉参数并转小写。
 */
export function normalizeContentType(contentType: string | null | undefined): string | null {
    if (!contentType) {
        return null
    }
    const baseType = contentType.split(';', 1)[0]?.trim().toLowerCase()
    return baseType || null
}

/**
 * 根据content-type获取文件后缀名。
 * 未知类型返回 undefined，由调用方拒绝。
 */
export function getFileExtension(contentType: string | null): string | undefined {
    const baseType = normalizeContentType(contentType)
    if (!baseType) {
        return undefined
    }
    return MIME_TYPE_EXTENSION_MAP[baseType]
}

/**
 * 校验并清理客户端提供的文件名。
 * 仅允许字母、数字、点、下划线和短横线，且必须以字母或数字开头。
 *
 * @returns 合法文件名；非法时返回 null。
 */
export function sanitizeFilename(filename: string): string | null {
    const trimmed = filename.trim()
    if (!trimmed || trimmed.length > 128) {
        return null
    }
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(trimmed)) {
        return null
    }
    if (trimmed.includes('..')) {
        return null
    }
    return trimmed
}

/**
 * 生成加密随机的文件名片段，避免可预测的对象键。
 */
export function generateRandomId(length = 12): string {
    const safeLength = Math.min(Math.max(length, 8), 64)
    return globalThis.crypto.randomUUID().replace(/-/g, '').slice(0, safeLength)
}
