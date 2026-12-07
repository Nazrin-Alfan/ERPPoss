import React from 'react'
import { describe, it, expect, vi } from 'vitest'
import { renderToString } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import PricingSection from '../PricingSection.jsx'

describe('PricingSection Skema B2 SSR Component Test', () => {
  it('TC_UI_01: renders all 3 Skema B2 tiers with annual-first headline pricing on landing', () => {
    const html = renderToString(
      <MemoryRouter>
        <PricingSection variant="landing" />
      </MemoryRouter>
    )

    expect(html).toContain('STARTER')
    expect(html).toContain('PRO')
    expect(html).toContain('ENTERPRISE')
    expect(html).toContain('Populer')
    expect(html).toContain('60.000')
    expect(html).toContain('149.000')
    expect(html).toContain('299.000')
    expect(html).toContain('Bulanan')
    expect(html).toContain('3 Bulanan')
    expect(html).toContain('Tahunan')
    expect(html).toContain('/login?mode=register')
  })

  it('TC_UI_02: renders Midtrans checkout triggers and active tier badge in checkout variant', () => {
    const html = renderToString(
      <PricingSection
        variant="checkout"
        activeTier="pro"
        onSelectPlan={vi.fn()}
      />
    )

    expect(html).toContain('Bayar Pro')
    expect(html).toContain('QRIS / VA')
    expect(html).toContain('Aktif Saat Ini')
  })

  it('TC_UI_03: routes authenticated users straight to /admin?tab=license with plan & cycle', () => {
    const html = renderToString(
      <MemoryRouter>
        <PricingSection variant="landing" isAuthenticated={true} />
      </MemoryRouter>
    )

    expect(html).toContain('/admin?tab=license&amp;plan=starter&amp;cycle=ANNUAL')
    expect(html).toContain('/admin?tab=license&amp;plan=pro&amp;cycle=ANNUAL')
    expect(html).toContain('/admin?tab=license&amp;plan=enterprise&amp;cycle=ANNUAL')
    expect(html).not.toContain('/login?mode=register')
  })

  it('TC_UI_04: renders Skema B2 monthly pricing when initialCycle is MONTHLY', () => {
    const html = renderToString(
      <MemoryRouter>
        <PricingSection variant="checkout" initialCycle="MONTHLY" onSelectPlan={vi.fn()} />
      </MemoryRouter>
    )

    expect(html).toContain('79.000')
    expect(html).toContain('199.000')
    expect(html).toContain('399.000')
  })
})
