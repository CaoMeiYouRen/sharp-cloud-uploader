import { describe, expect, it } from 'vitest'
import pkg from '../../package.json'

describe('package exports', () => {
    it('is ESM-only and points imports at the built ESM entry', () => {
        expect(pkg.type).toBe('module')
        expect(pkg.main).toBe('dist/index.mjs')
        expect(pkg.module).toBe('dist/index.mjs')
        expect(pkg.exports).toEqual({
            '.': {
                import: './dist/index.mjs',
            },
        })
        expect(pkg).not.toHaveProperty('types')
    })
})
