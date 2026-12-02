import { Buffer } from 'buffer'
import sanitizeHtml from 'sanitize-html'

/**
 * SVG 白名单清洗。
 *
 * 目标是保留常见矢量图形能力，同时移除脚本、事件属性、外部引用、
 * 动画属性注入与 foreignObject 等可执行/可外联内容。
 */

const SVG_NS = 'http://www.w3.org/2000/svg'

const ALLOWED_TAGS = [
    'svg',
    'g',
    'defs',
    'symbol',
    'use',
    'path',
    'rect',
    'circle',
    'ellipse',
    'line',
    'polyline',
    'polygon',
    'text',
    'tspan',
    'title',
    'desc',
    'clipPath',
    'mask',
    'linearGradient',
    'radialGradient',
    'stop',
    'pattern',
    'marker',
    'filter',
    'feGaussianBlur',
    'feOffset',
    'feBlend',
    'feColorMatrix',
    'feMerge',
    'feMergeNode',
    'feComposite',
    'feFlood',
    'feDropShadow',
    'feComponentTransfer',
    'feFuncA',
    'feFuncR',
    'feFuncG',
    'feFuncB',
    'feTurbulence',
    'feDisplacementMap',
]

const ALLOWED_ATTRIBUTES = [
    'xmlns',
    'viewBox',
    'width',
    'height',
    'x',
    'y',
    'x1',
    'y1',
    'x2',
    'y2',
    'cx',
    'cy',
    'r',
    'rx',
    'ry',
    'd',
    'points',
    'fill',
    'fill-opacity',
    'fill-rule',
    'stroke',
    'stroke-width',
    'stroke-opacity',
    'stroke-linecap',
    'stroke-linejoin',
    'stroke-miterlimit',
    'stroke-dasharray',
    'stroke-dashoffset',
    'opacity',
    'transform',
    'transform-origin',
    'offset',
    'stop-color',
    'stop-opacity',
    'gradientUnits',
    'gradientTransform',
    'spreadMethod',
    'patternUnits',
    'patternContentUnits',
    'patternTransform',
    'clip-path',
    'clip-rule',
    'mask',
    'filter',
    'marker-start',
    'marker-mid',
    'marker-end',
    'markerWidth',
    'markerHeight',
    'markerUnits',
    'refX',
    'refY',
    'orient',
    'preserveAspectRatio',
    'id',
    'href',
    'font-family',
    'font-size',
    'font-weight',
    'text-anchor',
    'dominant-baseline',
    'letter-spacing',
    'word-spacing',
]

const MAX_SVG_BYTES = 20 * 1024 * 1024
const DANGEROUS_SCHEME_PATTERN = /(?:javascript|vbscript|data)\s*:/i
const CSS_EXPRESSION_PATTERN = /expression\s*\(/i
const URL_FUNCTION_PATTERN = /url\s*\(/i
const SAFE_FRAGMENT_URL_PATTERN = /^url\(\s*#[\w.:-]+\s*\)$/i
const SAFE_HREF_PATTERN = /^#[\w.:-]+$/

export class InvalidSvgError extends Error {
    constructor(message = '无效的 SVG 内容') {
        super(message)
        this.name = 'InvalidSvgError'
    }
}

function isUnsafeAttributeValue(value: string): boolean {
    if (DANGEROUS_SCHEME_PATTERN.test(value) || CSS_EXPRESSION_PATTERN.test(value)) {
        return true
    }
    if (URL_FUNCTION_PATTERN.test(value) && !SAFE_FRAGMENT_URL_PATTERN.test(value.trim())) {
        return true
    }
    return false
}

/**
 * 清洗 SVG 字符串，返回仅包含白名单标签/属性的安全 SVG。
 *
 * @throws InvalidSvgError 输入不是可识别的 SVG
 */
export function sanitizeSvg(input: string | Buffer): string {
    const byteLength = typeof input === 'string' ? Buffer.byteLength(input) : input.byteLength
    if (byteLength > MAX_SVG_BYTES) {
        throw new InvalidSvgError('SVG 文件过大')
    }
    const source = typeof input === 'string' ? input : input.toString('utf8')
    if (!/<svg[\s>]/i.test(source)) {
        throw new InvalidSvgError()
    }

    const cleaned = sanitizeHtml(source, {
        allowedTags: ALLOWED_TAGS,
        allowedAttributes: {
            '*': ALLOWED_ATTRIBUTES,
        },
        allowedSchemes: ['http', 'https'],
        allowProtocolRelative: false,
        disallowedTagsMode: 'discard',
        parser: {
            lowerCaseTags: false,
            lowerCaseAttributeNames: false,
            recognizeSelfClosing: true,
        },
        transformTags: {
            '*': (tagName, attribs) => {
                for (const [name, value] of Object.entries(attribs)) {
                    if (name === 'href') {
                        if (!SAFE_HREF_PATTERN.test(value.trim())) {
                            delete attribs[name]
                        }
                        continue
                    }
                    if (isUnsafeAttributeValue(value)) {
                        delete attribs[name]
                    }
                }
                return { tagName, attribs }
            },
        },
    })

    const start = cleaned.indexOf('<svg')
    const end = cleaned.lastIndexOf('</svg>')
    if (start === -1 || end === -1 || end <= start) {
        throw new InvalidSvgError('SVG 内容不完整')
    }

    let result = cleaned.slice(start, end + '</svg>'.length)
    const openingTagEnd = result.indexOf('>')
    const openingTag = result.slice(0, openingTagEnd)
    if (!/\sxmlns\s*=/.test(openingTag)) {
        result = result.replace(/^<svg/i, `<svg xmlns="${SVG_NS}"`)
    }
    return result
}
