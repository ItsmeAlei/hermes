import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { SidebarProjectsListSection } from './projects-list-section'
import type { SidebarProjectTree } from './projects/workspace-groups'

const project = (id: string, label: string, sessionCount: number): SidebarProjectTree => ({
  id,
  label,
  path: null,
  repos: [],
  sessionCount
})

function renderSection(projects: SidebarProjectTree[], open = true) {
  const handlers = { onNewProject: vi.fn(), onOpenProject: vi.fn(), onToggle: vi.fn() }

  const { container } = render(
    <SidebarProjectsListSection
      emptyLabel="New project"
      label="Projects"
      open={open}
      projects={projects}
      {...handlers}
    />
  )

  return { ...handlers, rows: () => container.querySelectorAll('[data-project-row]') }
}

afterEach(cleanup)

describe('SidebarProjectsListSection', () => {
  it('lists one row per project with its session count, and a click enters it', () => {
    const { onOpenProject, rows: projectRows } = renderSection([
      project('p_1', 'Hermes', 12),
      project('/code/site', 'site', 3)
    ])

    const rows = projectRows()
    expect(rows).toHaveLength(2)
    expect(rows[0]?.textContent).toContain('Hermes')
    expect(rows[0]?.textContent).toContain('12')
    expect(rows[1]?.textContent).toContain('3')

    fireEvent.click(screen.getByText('site'))
    expect(onOpenProject).toHaveBeenCalledWith('/code/site')
  })

  it('offers "New project" when there are no projects', () => {
    const { onNewProject, rows } = renderSection([])

    expect(rows()).toHaveLength(0)
    fireEvent.click(screen.getByText('New project'))
    expect(onNewProject).toHaveBeenCalledOnce()
  })

  it('collapses from its header and hides the rows when closed', () => {
    const { onToggle, rows } = renderSection([project('p_1', 'Hermes', 1)], false)

    expect(rows()).toHaveLength(0)
    fireEvent.click(screen.getByText('Projects'))
    expect(onToggle).toHaveBeenCalledOnce()
  })
})
