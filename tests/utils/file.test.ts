import { describe, it, expect } from 'vitest'
import {
    generateRandomId,
    getFileExtension,
    normalizeContentType,
    sanitizeFilename,
} from '@/utils/file'

describe('getFileExtension', () => {
    it('returns jpg for image/jpeg', () => {
        expect(getFileExtension('image/jpeg')).toBe('jpg')
    })

    it('returns png for image/png', () => {
        expect(getFileExtension('image/png')).toBe('png')
    })

    it('returns webp for image/webp', () => {
        expect(getFileExtension('image/webp')).toBe('webp')
    })

    it('returns avif for image/avif', () => {
        expect(getFileExtension('image/avif')).toBe('avif')
    })

    it('returns gif for image/gif', () => {
        expect(getFileExtension('image/gif')).toBe('gif')
    })

    it('returns svg for image/svg+xml', () => {
        expect(getFileExtension('image/svg+xml')).toBe('svg')
    })

    it('returns tiff for image/tiff', () => {
        expect(getFileExtension('image/tiff')).toBe('tiff')
    })

    it('returns undefined for null content type', () => {
        expect(getFileExtension(null)).toBeUndefined()
    })

    it('returns undefined for unknown content type', () => {
        expect(getFileExtension('image/unknown')).toBeUndefined()
    })

    it('normalizes content type parameters and case', () => {
        expect(getFileExtension('IMAGE/JPEG; charset=binary')).toBe('jpg')
        expect(getFileExtension('image/svg+xml;charset=utf-8')).toBe('svg')
    })
})

describe('normalizeContentType', () => {
    it('strips parameters and lowercases', () => {
        expect(normalizeContentType(' Image/PNG ; charset=utf-8 ')).toBe('image/png')
    })

    it('returns null for empty input', () => {
        expect(normalizeContentType('')).toBeNull()
        expect(normalizeContentType(undefined)).toBeNull()
    })
})

describe('sanitizeFilename', () => {
    it('accepts safe filenames', () => {
        expect(sanitizeFilename('photo-1.jpg')).toBe('photo-1.jpg')
        expect(sanitizeFilename('a_b.c.png')).toBe('a_b.c.png')
    })

    it('rejects path separators and traversal', () => {
        expect(sanitizeFilename('../evil.jpg')).toBeNull()
        expect(sanitizeFilename('a/b.jpg')).toBeNull()
        expect(sanitizeFilename('a\\b.jpg')).toBeNull()
        expect(sanitizeFilename('a..b.jpg')).toBeNull()
    })

    it('rejects hidden, empty and overlong names', () => {
        expect(sanitizeFilename('.env')).toBeNull()
        expect(sanitizeFilename('')).toBeNull()
        expect(sanitizeFilename('a'.repeat(129))).toBeNull()
    })

    it('rejects control characters and shell metacharacters', () => {
        expect(sanitizeFilename('a b.jpg')).toBeNull()
        expect(sanitizeFilename('a;b.jpg')).toBeNull()
        expect(sanitizeFilename('a\nb.jpg')).toBeNull()
    })
})

describe('generateRandomId', () => {
    it('returns unpredictable, URL-safe identifiers', () => {
        const first = generateRandomId()
        const second = generateRandomId()
        expect(first).toMatch(/^[0-9a-f]{8,64}$/)
        expect(second).toMatch(/^[0-9a-f]{8,64}$/)
        expect(first).not.toBe(second)
    })
})
