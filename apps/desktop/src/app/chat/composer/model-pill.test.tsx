import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { atom } from 'nanostores'
import { useContext } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { ChatBarState } from '@/app/chat/composer/types'
import { type SessionView, SessionViewProvider } from '@/app/chat/session-view'
import { ModelMenuCloseContext } from '@/app/shell/model-menu-panel'
import { registry } from '@/contrib/registry'
import { formatModelPillLabel } from '@/lib/model-status-label'
import { $gatewayRetrying } from '@/store/gateway-retrying'
import {
  $activeSessionId,
  $currentModel,
  setCurrentFastMode,
  setCurrentModel,
  setCurrentModelSource,
  setCurrentServiceTier,
  setGatewayState
} from '@/store/session'
import { $shellChoice } from '@/store/shell-variant'

import { COMPOSER_AREAS, type ComposerModelPillContext, type ComposerModelPillProvider } from './contrib'
import { requestModelMenuToggle } from './focus'
import { ModelPill } from './model-pill'
import { RICH_INPUT_SLOT } from './rich-editor'

const modelState = (over: Partial<ChatBarState['model']> = {}): ChatBarState['model'] => ({
  canSwitch: true,
  model: 'gpt-6',
  provider: 'openai',
  ...over
})

afterEach(() => {
  cleanup()
  $activeSessionId.set(null)
  setCurrentFastMode(false)
  setCurrentModel('')
  setCurrentModelSource('')
  setCurrentServiceTier('')
  setGatewayState('idle')
  $gatewayRetrying.set(false)
  $shellChoice.set(null)
})

// #62055: a manual composer pick is sticky and silently overrides the
// Settings → Model default for every NEW chat. The pill must say so.
describe('ModelPill pinned-override badge', () => {
  it('shows the pin dot on a draft running a manual pick', () => {
    setCurrentModel('deepseek/deepseek-v4-flash')
    setCurrentModelSource('manual')
    $activeSessionId.set(null)

    render(<ModelPill disabled={false} model={modelState({ model: 'deepseek/deepseek-v4-flash' })} />)

    expect(screen.getByTestId('model-pinned-dot')).toBeTruthy()
  })

  it('stays quiet when the composer reflects the profile default', () => {
    setCurrentModel('google/gemma-4-26b-a4b-it:free')
    setCurrentModelSource('default')
    $activeSessionId.set(null)

    render(<ModelPill disabled={false} model={modelState()} />)

    expect(screen.queryByTestId('model-pinned-dot')).toBeNull()
  })

  it('stays quiet on a live session (footer shows that session, not the pin)', () => {
    setCurrentModel('deepseek/deepseek-v4-flash')
    setCurrentModelSource('manual')
    $activeSessionId.set('live-1')

    render(<ModelPill disabled={false} model={modelState()} />)

    expect(screen.queryByTestId('model-pinned-dot')).toBeNull()
  })

  it('is exercised in both render paths', () => {
    setCurrentModel('deepseek/deepseek-v4-flash')
    setCurrentModelSource('manual')
    $activeSessionId.set(null)

    // Fallback (no live menu) path.
    const { unmount } = render(
      <ModelPill disabled={false} model={modelState({ model: 'deepseek/deepseek-v4-flash' })} />
    )

    expect(screen.getByTestId('model-pinned-dot')).toBeTruthy()
    unmount()

    // Live-menu (dropdown) path.
    render(
      <ModelPill
        disabled={false}
        model={modelState({ model: 'deepseek/deepseek-v4-flash', modelMenuContent: <div /> })}
      />
    )
    expect(screen.getByTestId('model-pinned-dot')).toBeTruthy()
    expect($currentModel.get()).toBe('deepseek/deepseek-v4-flash')
  })
})

function MenuChoice() {
  const close = useContext(ModelMenuCloseContext)

  return <button onClick={() => close?.()}>Choose model</button>
}

it('returns to the exact caret or backward selection after the model menu closes', async () => {
  const surface = document.createElement('div')
  surface.dataset.composerTarget = 'main'
  const editor = document.createElement('div')
  editor.dataset.slot = RICH_INPUT_SLOT
  editor.contentEditable = 'true'
  editor.tabIndex = 0
  editor.textContent = 'before and after'
  surface.append(editor)
  document.body.append(surface)

  try {
    render(<ModelPill disabled={false} model={modelState({ modelMenuContent: <MenuChoice /> })} />)

    for (const [anchor, focus] of [
      [3, 3],
      [10, 4]
    ]) {
      editor.focus()
      window.getSelection()!.setBaseAndExtent(editor.firstChild!, anchor, editor.firstChild!, focus)
      await act(async () => {
        requestModelMenuToggle()
        await new Promise(resolve => setTimeout(resolve, 0))
      })
      const choice = await screen.findByText('Choose model')
      choice.focus()
      window.getSelection()!.removeAllRanges()
      fireEvent.click(choice)
      await waitFor(() => expect(document.activeElement).toBe(editor))
      expect(window.getSelection()!.anchorOffset).toBe(anchor)
      expect(window.getSelection()!.focusOffset).toBe(focus)
    }
  } finally {
    surface.remove()
  }
})

describe('ModelPill per-surface model label', () => {
  it('shows the chat-bar model even when the primary global differs', () => {
    setCurrentModel('primary/model')
    $activeSessionId.set('primary-runtime')

    const tileView: SessionView = {
      kind: 'tile',
      $awaitingResponse: atom(false),
      $busy: atom(false),
      $cwd: atom(''),
      $fast: atom(false),
      $lastVisibleIsUser: atom(false),
      $messages: atom([]),
      $messagesEmpty: atom(true),
      $model: atom('tile/claude-sonnet'),
      $provider: atom('anthropic'),
      $reasoningEffort: atom('high'),
      $reasoningEffortPending: atom(false),
      $reasoningEffortWire: atom(''),
      $runtimeId: atom('tile-runtime'),
      $storedId: atom('stored-tile'),
      $transcriptStoredId: atom('stored-tile'),
      $turnStartedAt: atom<number | null>(null)
    }

    render(
      <SessionViewProvider value={tileView}>
        <ModelPill
          disabled={false}
          model={modelState({ model: 'tile/claude-sonnet', provider: 'anthropic', modelMenuContent: <div /> })}
        />
      </SessionViewProvider>
    )

    expect(screen.getByText('Sonnet')).toBeTruthy()
    expect(screen.queryByText(/primary/i)).toBeNull()
  })
})

// A provider fallback answering for the pick: the gateway keeps reporting the pick, so the pill
// must name the fallback that is really serving (it read "Gemini 4 Neon" while DeepSeek replied).
describe('ModelPill provider fallback', () => {
  const fallbackView = (fallback: null | { model: string; primaryModel?: string; provider: string }): SessionView => ({
    kind: 'tile',
    $awaitingResponse: atom(false),
    $busy: atom(true),
    $cwd: atom(''),
    $fallbackRoute: atom(fallback),
    $fast: atom(false),
    $lastVisibleIsUser: atom(false),
    $messages: atom([]),
    $messagesEmpty: atom(true),
    $model: atom('ag/gemini-4-neon'),
    $provider: atom('inferhub'),
    $reasoningEffort: atom('high'),
    $reasoningEffortPending: atom(false),
    $reasoningEffortWire: atom(''),
    $runtimeId: atom('runtime-1'),
    $storedId: atom('stored-1'),
    $transcriptStoredId: atom('stored-1'),
    $turnStartedAt: atom<number | null>(null)
  })

  const renderPill = (view: SessionView) =>
    render(
      <SessionViewProvider value={view}>
        <ModelPill
          disabled={false}
          model={modelState({ model: 'ag/gemini-4-neon', modelMenuContent: <div />, provider: 'inferhub' })}
        />
      </SessionViewProvider>
    )

  it('names the fallback model, not the pick, while the fallback serves', () => {
    renderPill(fallbackView({ model: 'deepseek-v4-flash', primaryModel: 'ag/gemini-4-neon', provider: 'deepseek' }))

    const pill = screen.getByTestId('model-pill')
    expect(pill.textContent).toContain(formatModelPillLabel('deepseek-v4-flash'))
    expect(pill.textContent).not.toMatch(/gemini/i)
    expect(pill.getAttribute('aria-label')).toMatch(/deepseek-v4-flash/)
    expect(pill.getAttribute('aria-label')).toMatch(/ag\/gemini-4-neon/)
  })

  it('names the pick when no fallback stands', () => {
    renderPill(fallbackView(null))

    const pill = screen.getByTestId('model-pill')
    expect(pill.textContent).toContain(formatModelPillLabel('ag/gemini-4-neon'))
    expect(pill.getAttribute('aria-label')).not.toMatch(/deepseek/)
  })

  it('tints only the selected model name: green when live (a serving fallback included), red when offline', () => {
    setGatewayState('open')
    const { unmount } = renderPill(fallbackView(null))
    const name = () => screen.getByTestId('model-pill-name')

    expect(name().dataset.health).toBe('live')
    expect(name().className).toContain('text-(--ui-green)')
    unmount()

    renderPill(fallbackView({ model: 'deepseek-v4-flash', provider: 'deepseek' }))
    expect(name().dataset.health).toBe('live')
    expect(name().className).toContain('text-(--ui-green)')
    cleanup()

    act(() => setGatewayState('closed'))
    renderPill(fallbackView(null))
    expect(name().dataset.health).toBe('offline')
    expect(name().className).toContain('text-(--ui-red)')
    cleanup()

    act(() => setGatewayState('connecting'))
    renderPill(fallbackView(null))
    expect(name().dataset.health).toBeUndefined()
    expect(name().className).not.toMatch(/ui-(green|red)/)

    act(() => $gatewayRetrying.set(true))
    expect(name().dataset.health).toBe('offline')
  })

  it('turns red as soon as the pick itself is unavailable, unless a fallback is answering for it', () => {
    setGatewayState('open')
    const renderUnavailable = (view: SessionView) =>
      render(
        <SessionViewProvider value={view}>
          <ModelPill
            disabled={false}
            model={modelState({
              model: 'ag/gemini-4-neon',
              modelMenuContent: <div />,
              provider: 'inferhub',
              unavailable: true
            })}
          />
        </SessionViewProvider>
      )

    renderUnavailable(fallbackView(null))
    expect(screen.getByTestId('model-pill-name').dataset.health).toBe('offline')
    cleanup()

    renderUnavailable(fallbackView({ model: 'deepseek-v4-flash', provider: 'deepseek' }))
    expect(screen.getByTestId('model-pill-name').dataset.health).toBe('live')
  })

  it('stays uncolored while the live check for the pick runs, and names the failure once it fails', () => {
    setGatewayState('open')
    const renderPick = (pick: Partial<ChatBarState['model']>) =>
      render(
        <SessionViewProvider value={fallbackView(null)}>
          <ModelPill
            disabled={false}
            model={modelState({ model: 'ag/gemini-4-neon', modelMenuContent: <div />, provider: 'inferhub', ...pick })}
          />
        </SessionViewProvider>
      )

    renderPick({ checking: true })
    expect(screen.getByTestId('model-pill-name').dataset.health).toBeUndefined()
    cleanup()

    renderPick({ unavailable: true, unavailableReason: 'inferhub rejected the API key (HTTP 401).' })
    expect(screen.getByTestId('model-pill').getAttribute('aria-label')).toMatch(/rejected the API key/)
  })
})

// #49340: long model names ("DeepSeek V4 Flash · Med") were truncated with a
// finite `max-w-*` cap even when the composer row had room to spare. The pill
// now sizes to its content and only gives width back (shrink + min-w-0) under
// real space pressure, so the label never clips unless the row is actually
// out of room.
describe('ModelPill width', () => {
  it('imposes no finite width cap on the label', () => {
    setCurrentModel('deepseek/deepseek-v4-flash')
    $activeSessionId.set(null)

    render(<ModelPill disabled={false} model={modelState({ model: 'deepseek/deepseek-v4-flash' })} />)

    const pill = screen.getByRole('button')
    expect(pill.className).not.toMatch(/\bmax-w-/)
    // The squeeze path (collapse stages) still has to work: the pill must keep
    // yielding width, not overflow the composer row.
    expect(pill.className).toMatch(/\bmin-w-0\b/)
    expect(pill.className).toMatch(/\bshrink\b/)
  })
})

// The `composer.modelPill` slot: a provider may override the pill's LABEL
// (compact reasoning label, custom naming) while the pill keeps its chrome,
// pin dot, and menu. A declining provider leaves the core label untouched.
describe('ModelPill label providers', () => {
  const disposers: Array<() => void> = []

  afterEach(() => {
    disposers.splice(0).forEach(dispose => dispose())
  })

  const register = (label: ComposerModelPillProvider['label'], id = 'pill-label') =>
    disposers.push(
      registry.register({
        area: COMPOSER_AREAS.modelPill,
        data: { label } satisfies ComposerModelPillProvider,
        id,
        source: 'disk'
      })
    )

  it('renders a provider-supplied label, and the core label once the provider declines', () => {
    setCurrentModel('deepseek/deepseek-v4-flash')

    const label = vi.fn(
      ({ model, reasoningEffort }: ComposerModelPillContext) => `${model} · ${reasoningEffort || 'none'}`
    )

    register(label)

    const { unmount } = render(
      <ModelPill disabled={false} model={modelState({ model: 'deepseek/deepseek-v4-flash' })} />
    )

    expect(screen.getByText('deepseek/deepseek-v4-flash · none')).toBeTruthy()
    expect(label).toHaveBeenCalled()
    unmount()

    // Floating-composer (compact) mode renders only the chevron: providers are
    // not consulted at all (the chevron has no text to leak, so only the spy
    // proves the skip).
    label.mockClear()

    const compactRender = render(
      <ModelPill compact disabled={false} model={modelState({ model: 'deepseek/deepseek-v4-flash' })} />
    )

    expect(label).not.toHaveBeenCalled()
    compactRender.unmount()

    // Declining provider: the override text is gone, the core label is back.
    disposers.splice(0).forEach(dispose => dispose())
    register(() => null)

    render(<ModelPill disabled={false} model={modelState({ model: 'deepseek/deepseek-v4-flash' })} />)

    expect(screen.queryByText(/· none/)).toBeNull()
    expect(screen.getByText(formatModelPillLabel('deepseek/deepseek-v4-flash', { fastMode: false }))).toBeTruthy()
  })

  it('falls through on throw and on a non-string return; the first string wins and later providers are not asked', () => {
    setCurrentModel('deepseek/deepseek-v4-flash')

    register(() => {
      throw new Error('broken provider')
    }, 'broken')
    // A non-string (object/array/number) is not a label: rendering it would
    // throw inside ModelPill (no error boundary there) and blank the composer.
    register(() => ({ text: 'object label' }) as unknown as string, 'wrong-type')
    register(() => 'first wins', 'first')
    const second = vi.fn(() => 'second loses')
    register(second, 'second')

    render(<ModelPill disabled={false} model={modelState({ model: 'deepseek/deepseek-v4-flash' })} />)

    expect(screen.getByText('first wins')).toBeTruthy()
    expect(second).not.toHaveBeenCalled()
  })
})

describe('ModelPill speed-tier gating', () => {
  it('omits Ultrafast when a live session reports fast=false for an unsupported model', () => {
    $activeSessionId.set('live-gemini')
    setCurrentFastMode(false)
    setCurrentServiceTier('ultrafast')

    render(<ModelPill disabled={false} model={modelState({ model: 'gemini-4-neon', provider: 'gemini' })} />)

    expect(screen.getByText('Gemini 4 Neon')).toBeTruthy()
    expect(screen.queryByText(/Ultrafast/)).toBeNull()
  })

  it('omits Ultrafast on a draft when model capabilities report no ultrafast support', () => {
    $activeSessionId.set(null)
    setCurrentFastMode(true)
    setCurrentServiceTier('ultrafast')

    render(
      <ModelPill
        disabled={false}
        model={modelState({
          model: 'gemini-4-neon',
          provider: 'gemini',
          supportsFast: false,
          supportsUltrafast: false
        })}
      />
    )

    expect(screen.getByText('Gemini 4 Neon')).toBeTruthy()
    expect(screen.queryByText(/Ultrafast/)).toBeNull()
  })

  it('omits Ultrafast on a draft before model capabilities load', () => {
    $activeSessionId.set(null)
    setCurrentFastMode(true)
    setCurrentServiceTier('ultrafast')

    render(<ModelPill disabled={false} model={modelState({ model: 'gemini-4-neon', provider: 'gemini' })} />)

    expect(screen.getByText('Gemini 4 Neon')).toBeTruthy()
    expect(screen.queryByText(/Ultrafast/)).toBeNull()
  })

  it('shows Ultrafast when both fastMode and ultrafast support are true', () => {
    $activeSessionId.set('live-codex')
    setCurrentFastMode(true)
    setCurrentServiceTier('ultrafast')

    render(
      <ModelPill
        disabled={false}
        model={modelState({
          model: 'openai/gpt-6.1-sol',
          provider: 'openai-codex',
          supportsFast: true,
          supportsUltrafast: true
        })}
      />
    )

    expect(screen.getByText('GPT-6.1-sol · Ultrafast')).toBeTruthy()
  })
})

// A `-900k` pick is the base model with the larger window: the pill names the base and chips the window.
describe('ModelPill on a large-context pick', () => {
  it('shows the base model label plus the account budget chip, never the raw -900k id', () => {
    render(<ModelPill disabled={false} model={modelState({ contextWindow: 872_000, model: 'gpt-6.2-sol-900k' })} />)

    expect(screen.getByTestId('model-pill-context').textContent).toBe('872K')
    expect(screen.getByText(formatModelPillLabel('gpt-6.2-sol'))).toBeTruthy()
    expect(screen.queryByText(/900k/i)).toBeNull()
  })
})

describe('ModelPill Portal single-caret rule and floating surface hook (HADESK-532)', () => {
  it('hides the caret on ModelPill in Portal when ReasoningPill is available and restores it in model-only mode or Classic', () => {
    $shellChoice.set(true)

    const { unmount } = render(
      <ModelPill
        disabled={false}
        model={modelState({
          modelMenuContent: <div />,
          reasoningMenuContent: <div />,
          supportsReasoning: true
        })}
      />
    )

    const withEffort = screen.getByTestId('model-pill')

    // Hidden by CSS, not dropped: the narrow lane folds Effort into `…` and shows this caret again.
    expect(withEffort.getAttribute('data-caret-hidden')).toBe('true')
    expect(withEffort.querySelector('.portal-composer-pill-caret')).toBeTruthy()
    unmount()

    // Model-only mode (effort unavailable): ModelPill keeps its caret.
    const modelOnly = render(
      <ModelPill
        disabled={false}
        model={modelState({
          modelMenuContent: <div />,
          reasoningMenuContent: <div />,
          supportsReasoning: false
        })}
      />
    )

    expect(screen.getByTestId('model-pill').getAttribute('data-caret-hidden')).toBeNull()
    expect(screen.getByTestId('model-pill').querySelector('.portal-composer-pill-caret')).toBeTruthy()
    modelOnly.unmount()

    // Classic shell: untouched, always keeps its caret even when effort is available.
    $shellChoice.set(false)
    render(
      <ModelPill
        disabled={false}
        model={modelState({
          modelMenuContent: <div />,
          reasoningMenuContent: <div />,
          supportsReasoning: true
        })}
      />
    )

    expect(screen.getByTestId('model-pill').getAttribute('data-caret-hidden')).toBeNull()
    expect(screen.getByTestId('model-pill').querySelector('.portal-composer-pill-caret')).toBeTruthy()
  })
})
