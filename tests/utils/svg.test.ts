import { describe, expect, it } from 'vitest'
import { InvalidSvgError, sanitizeSvg } from '@/utils/svg'

describe('sanitizeSvg', () => {
    it('removes scripts, event handlers, external references and style', () => {
        const dirty = [
            '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10">',
            '<script>alert(1)</script>',
            '<rect width="10" height="10" fill="red" onload="alert(1)"/>',
            '<a xlink:href="javascript:alert(1)"><text>x</text></a>',
            '<foreignObject><iframe src="https://evil"></iframe></foreignObject>',
            '<style>@import url(https://evil)</style>',
            '<use href="https://evil/x.svg#a"/>',
            '<animate attributeName="href" values="javascript:alert(1)"/>',
            '<image href="data:image/svg+xml;base64,PHN2Zz4="/>',
            '</svg>',
        ].join('')

        const cleaned = sanitizeSvg(dirty)
        expect(cleaned).not.toContain('<script')
        expect(cleaned).not.toContain('onload')
        expect(cleaned).not.toContain('javascript')
        expect(cleaned).not.toContain('foreignObject')
        expect(cleaned).not.toContain('<iframe')
        expect(cleaned).not.toContain('<style')
        expect(cleaned).not.toContain('@import')
        expect(cleaned).not.toContain('https://evil')
        expect(cleaned).not.toContain('<animate')
        expect(cleaned).not.toContain('<image')
    })

    it('preserves safe SVG structure and case-sensitive attributes', () => {
        const cleaned = sanitizeSvg(
            '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><linearGradient id="g" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#fff"/></linearGradient><rect width="10" height="10" fill="url(#g)"/></svg>',
        )
        expect(cleaned).toContain('viewBox="0 0 10 10"')
        expect(cleaned).toContain('<linearGradient')
        expect(cleaned).toContain('gradientUnits="userSpaceOnUse"')
        expect(cleaned).toContain('fill="url(#g)"')
    })

    it('strips external url() references but keeps fragment references', () => {
        const cleaned = sanitizeSvg(
            '<svg xmlns="http://www.w3.org/2000/svg"><rect fill="url(https://evil/x)" width="1" height="1"/><rect fill="url(#safe)" width="1" height="1"/></svg>',
        )
        expect(cleaned).not.toContain('https://evil')
        expect(cleaned).toContain('fill="url(#safe)"')
    })

    it('keeps fragment-only href attributes', () => {
        const cleaned = sanitizeSvg('<svg xmlns="http://www.w3.org/2000/svg"><use href="#shape"/></svg>')
        expect(cleaned).toContain('href="#shape"')
    })

    it('adds the SVG namespace when missing', () => {
        const cleaned = sanitizeSvg('<svg viewBox="0 0 1 1"><rect width="1" height="1"/></svg>')
        expect(cleaned).toContain('xmlns="http://www.w3.org/2000/svg"')
    })

    it('drops everything outside the outermost svg element', () => {
        const cleaned = sanitizeSvg('<script>alert(1)</script><svg xmlns="http://www.w3.org/2000/svg"><rect/></svg><script>alert(2)</script>')
        expect(cleaned.startsWith('<svg')).toBe(true)
        expect(cleaned.endsWith('</svg>')).toBe(true)
        expect(cleaned).not.toContain('alert')
    })

    it('rejects non-SVG content', () => {
        expect(() => sanitizeSvg('<html><body>hello</body></html>')).toThrow(InvalidSvgError)
        expect(() => sanitizeSvg('not an image')).toThrow(InvalidSvgError)
    })
})
