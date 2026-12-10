import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import ProjectBrandMark from './ProjectBrandMark'

afterEach(cleanup)

describe('ProjectBrandMark', () => {
  it.each([
    ['Holla', 'Logo Holla', 'holla'],
    ['Hojja', 'Logo Hojja', 'hojja'],
    ['Texturin Surabaya', 'Logo Texturin', 'texturin'],
    ['Texturin Bali', 'Logo Texturin', 'texturin'],
  ])('maps %s to the right brand asset', (company, alt, brand) => {
    render(<ProjectBrandMark company={company} />)
    expect(screen.getByRole('img', { name: alt })).toHaveAttribute('src')
    expect(screen.getByRole('img', { name: alt }).parentElement).toHaveAttribute('data-brand', brand)
  })

  it('fails closed for an unknown company', () => {
    const { container } = render(<ProjectBrandMark company="Unknown" />)
    expect(container.firstChild).toBeNull()
  })
})
