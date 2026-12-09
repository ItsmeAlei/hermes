import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuSub,
  DropdownMenuSubTrigger
} from '@/components/ui/dropdown-menu'

import { type AutoEffortControl, type DaybreakControl, type FastControl, ModelEditSubmenu } from './model-edit-submenu'

// Radix calls these on open; jsdom doesn't implement them.
beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn()
  Element.prototype.hasPointerCapture = vi.fn(() => false)
  Element.prototype.releasePointerCapture = vi.fn()
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

// Render the submenu inside an open menu/sub so its content (switches) mounts.
function renderSubmenu(opts: {
  autoEffort?: AutoEffortControl
  canDisableReasoning?: boolean
  daybreak?: DaybreakControl
  defaultEffort?: string
  effort?: string
  effortLevels?: readonly string[]
  effortWire?: string
  fastControl: FastControl
  isActive?: boolean
  onSelectModel?: (model: string) => void
  onSetOptions: (patch: { effort?: string; fast?: boolean }) => void
  reasoning: boolean
  serviceTier?: string
  ultrafastSupported?: boolean
}) {
  return render(
    <DropdownMenu open>
      <DropdownMenuContent>
        <DropdownMenuSub open>
          <DropdownMenuSubTrigger>edit</DropdownMenuSubTrigger>
          <ModelEditSubmenu
            autoEffort={opts.autoEffort}
            canDisableReasoning={opts.canDisableReasoning}
            daybreak={opts.daybreak}
            defaultEffort={opts.defaultEffort ?? 'medium'}
            effort={opts.effort ?? 'medium'}
            effortLevels={opts.effortLevels}
            effortWire={opts.effortWire}
            fastControl={opts.fastControl}
            isActive={opts.isActive ?? true}
            model="m1"
            onSelectModel={opts.onSelectModel ?? vi.fn()}
            onSetOptions={opts.onSetOptions}
            provider="p1"
            reasoning={opts.reasoning}
            serviceTier={opts.serviceTier}
            ultrafastSupported={opts.ultrafastSupported}
          />
        </DropdownMenuSub>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

// The submenu is PURE: it reports edits and never writes to a session, a
// preset store, or the gateway. That's the invariant that lets the same
// component drive a live chat session AND a detached per-task override — if it
// ever writes directly again, picking an effort for a kanban card would reach
// over and change the user's live chat.
describe('ModelEditSubmenu reports edits without performing them', () => {
  it('param fast: reports the toggle', () => {
    const onSetOptions = vi.fn()
    renderSubmenu({ fastControl: { kind: 'param', on: true }, onSetOptions, reasoning: false })

    fireEvent.click(screen.getByRole('switch'))

    expect(onSetOptions).toHaveBeenCalledWith({ fast: false })
  })

  it('thinking: toggling off reports the none level', () => {
    const onSetOptions = vi.fn()
    renderSubmenu({ fastControl: { kind: 'none' }, onSetOptions, reasoning: true })

    // Thinking starts on (medium); toggling it off reports 'none'.
    fireEvent.click(screen.getByRole('switch'))

    expect(onSetOptions).toHaveBeenCalledWith({ effort: 'none' })
  })

  it('thinking: toggling back on restores the row level, not the hardcoded default', () => {
    const onSetOptions = vi.fn()
    renderSubmenu({
      defaultEffort: 'high',
      effort: 'none',
      fastControl: { kind: 'none' },
      onSetOptions,
      reasoning: true
    })

    fireEvent.click(screen.getByRole('switch'))

    expect(onSetOptions).toHaveBeenCalledWith({ effort: 'high' })
  })

  it('variant fast: swaps the model only when the row is active', () => {
    const onSelectModel = vi.fn()
    const onSetOptions = vi.fn()

    renderSubmenu({
      fastControl: { baseId: 'm1', fastId: 'm1-fast', kind: 'variant', on: false },
      isActive: false,
      onSelectModel,
      onSetOptions,
      reasoning: false
    })

    fireEvent.click(screen.getByRole('switch'))

    // Inactive rows stay preference-only — no model switch.
    expect(onSetOptions).toHaveBeenCalledWith({ fast: true })
    expect(onSelectModel).not.toHaveBeenCalled()
  })

  it('variant fast: active row swaps to the -fast sibling', () => {
    const onSelectModel = vi.fn()
    const onSetOptions = vi.fn()

    renderSubmenu({
      fastControl: { baseId: 'm1', fastId: 'm1-fast', kind: 'variant', on: false },
      onSelectModel,
      onSetOptions,
      reasoning: false
    })

    fireEvent.click(screen.getByRole('switch'))

    expect(onSelectModel).toHaveBeenCalledWith('m1-fast')
  })
})

describe('the Daybreak switch', () => {
  it('appears only when the row is offered it, and reports the flip to its owner', () => {
    const set = vi.fn()
    renderSubmenu({
      daybreak: { on: true, set },
      fastControl: { kind: 'none' },
      onSetOptions: vi.fn(),
      reasoning: false
    })

    fireEvent.click(screen.getByRole('switch', { name: 'Daybreak' }))

    expect(set).toHaveBeenCalledWith(false)
  })

  it('is absent without an offer', () => {
    renderSubmenu({ fastControl: { kind: 'param', on: false }, onSetOptions: vi.fn(), reasoning: false })

    expect(screen.queryByRole('switch', { name: 'Daybreak' })).toBeNull()
  })
})

describe('inherited ultrafast tier on models without ultrafast support', () => {
  it('keeps the Fast switch checked on an active -fast variant model', () => {
    renderSubmenu({
      fastControl: { baseId: 'm1', fastId: 'm1-fast', kind: 'variant', on: true },
      onSetOptions: vi.fn(),
      reasoning: false,
      serviceTier: 'ultrafast',
      ultrafastSupported: false
    })

    expect(screen.getByRole('switch', { name: 'Fast' }).getAttribute('aria-checked')).toBe('true')
    expect(screen.queryByRole('switch', { name: 'Ultrafast' })).toBeNull()
  })

  it('keeps the Fast switch off on a param fast-only model when serviceTier is ultrafast', () => {
    renderSubmenu({
      fastControl: { kind: 'param', on: true },
      onSetOptions: vi.fn(),
      reasoning: false,
      serviceTier: 'ultrafast',
      ultrafastSupported: false
    })

    expect(screen.getByRole('switch', { name: 'Fast' }).getAttribute('aria-checked')).toBe('false')
    expect(screen.queryByRole('switch', { name: 'Ultrafast' })).toBeNull()
  })
})

// #164122: a model whose chat template accepts only some levels declares them
// (`capabilities.reasoning_efforts`); the effort radio offers exactly those, and
// an undeclared model keeps the whole ladder.
describe('the effort radio', () => {
  const offered = () => screen.getAllByRole('menuitemradio').map(row => row.textContent)

  it("offers only the model's declared levels, and every level when none are declared", () => {
    renderSubmenu({
      effortLevels: ['none', 'low', 'high', 'xhigh'],
      fastControl: { kind: 'none' },
      onSetOptions: vi.fn(),
      reasoning: true
    })
    expect(offered()).toEqual(['Low', 'High', 'Extra High'])
    cleanup()

    renderSubmenu({ fastControl: { kind: 'none' }, onSetOptions: vi.fn(), reasoning: true })
    expect(offered()).toHaveLength(7)
  })

  it('marks the level the route sends when the effort is one the model does not offer', () => {
    renderSubmenu({
      effort: '',
      effortLevels: ['none', 'low', 'high'],
      effortWire: 'low',
      fastControl: { kind: 'none' },
      onSetOptions: vi.fn(),
      reasoning: true
    })
    const checked = screen.getAllByRole('menuitemradio').filter(row => row.getAttribute('aria-checked') === 'true')
    expect(checked.map(row => row.textContent)).toEqual(['Low'])
  })
})

// Auto sits above Minimal on a live chat's menu. The submenu stays pure: picking
// Auto only reports `effort: 'auto'`; the controller decides what it means.
describe('the Auto effort row', () => {
  const rows = () => screen.getAllByRole('menuitemradio')
  const checkedLabels = () =>
    rows()
      .filter(row => row.getAttribute('aria-checked') === 'true')
      .map(row => row.textContent)

  it('is offered first, above Minimal, on a surface that can run it', () => {
    renderSubmenu({ autoEffort: { on: false }, fastControl: { kind: 'none' }, onSetOptions: vi.fn(), reasoning: true })

    expect(rows().map(row => row.textContent)).toEqual([
      'Auto',
      'Minimal',
      'Low',
      'Medium',
      'High',
      'Extra High',
      'Max',
      'Ultra'
    ])
    expect(rows()[0].getAttribute('title')).toBe('Picks the effort for each message from how hard it looks')
  })

  it('stays above the declared levels of a model that declares some', () => {
    renderSubmenu({
      autoEffort: { on: false },
      effortLevels: ['low', 'high'],
      fastControl: { kind: 'none' },
      onSetOptions: vi.fn(),
      reasoning: true
    })

    expect(rows().map(row => row.textContent)).toEqual(['Auto', 'Low', 'High'])
  })

  it('is absent where the surface holds a fixed level (a task override)', () => {
    renderSubmenu({ fastControl: { kind: 'none' }, onSetOptions: vi.fn(), reasoning: true })

    expect(rows().map(row => row.textContent)).not.toContain('Auto')
  })

  it('reports Auto when picked', () => {
    const onSetOptions = vi.fn()
    renderSubmenu({ autoEffort: { on: false }, fastControl: { kind: 'none' }, onSetOptions, reasoning: true })

    fireEvent.click(rows()[0])

    expect(onSetOptions).toHaveBeenCalledWith({ effort: 'auto' })
  })

  it('reports a level when one is picked over Auto', () => {
    const onSetOptions = vi.fn()
    renderSubmenu({ autoEffort: { on: true }, fastControl: { kind: 'none' }, onSetOptions, reasoning: true })

    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Low' }))

    expect(onSetOptions).toHaveBeenCalledWith({ effort: 'low' })
  })

  it('is the only checked row while on, and names the level it picked', () => {
    renderSubmenu({
      autoEffort: { on: true, picked: 'high' },
      effort: 'high',
      fastControl: { kind: 'none' },
      onSetOptions: vi.fn(),
      reasoning: true
    })

    expect(checkedLabels()).toEqual(['Auto (High)'])
  })

  it('reads plain Auto before its first message', () => {
    renderSubmenu({ autoEffort: { on: true }, fastControl: { kind: 'none' }, onSetOptions: vi.fn(), reasoning: true })

    expect(checkedLabels()).toEqual(['Auto'])
  })

  it('hides a clamp note on the level rows while Auto is on', () => {
    renderSubmenu({
      autoEffort: { on: true },
      effort: 'ultra',
      effortWire: 'max',
      fastControl: { kind: 'none' },
      onSetOptions: vi.fn(),
      reasoning: true
    })

    expect(rows().map(row => row.textContent)).toContain('Ultra')
  })

  it('shows Thinking on while Auto is on, and turning it off reports none', () => {
    const onSetOptions = vi.fn()
    renderSubmenu({
      autoEffort: { on: true },
      effort: 'none',
      fastControl: { kind: 'none' },
      onSetOptions,
      reasoning: true
    })

    const thinking = screen.getByRole('switch')

    expect(thinking.getAttribute('aria-checked')).toBe('true')
    fireEvent.click(thinking)
    expect(onSetOptions).toHaveBeenCalledWith({ effort: 'none' })
  })
})
