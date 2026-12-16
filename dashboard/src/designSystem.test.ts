// @ts-expect-error Vitest runs in Node; the browser app tsconfig intentionally omits Node types.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const designSystemCss = readFileSync('src/design-system.css', 'utf8')

describe('design system action contrast', () => {
  it('keeps the topbar add action primary instead of overriding it as a secondary button', () => {
    expect(designSystemCss).toMatch(/\.topbar-add\s*{[^}]*background:\s*var\(--primary\);[^}]*color:\s*#ffffff;/s)
    expect(designSystemCss).toMatch(/html\[data-theme='dark'\] \.topbar-add,\s*html\[data-theme='dark'\] \.topbar-add:hover:not\(:disabled\)\s*{[^}]*color:\s*var\(--holla-navy\);/s)
    expect(designSystemCss).not.toMatch(/\.secondary-button\s*,\s*\.topbar-add\s*{[^}]*background:\s*var\(--surface-raised\)/s)
  })
})