import { Codicon } from '@/components/ui/codicon'
import { DisclosureCaret } from '@/components/ui/disclosure-caret'
import { SidebarGroup, SidebarGroupContent } from '@/components/ui/sidebar'
import { Tip } from '@/components/ui/tooltip'
import { useI18n } from '@/i18n'

import { SidebarPanelLabel } from '../../shell/sidebar-label'

import {
  SIDEBAR_LEAD_ICON_SIZE,
  SidebarRowBody,
  SidebarRowLabel,
  SidebarRowLead,
  SidebarRowLeadGlyph,
  SidebarRowShell,
  SidebarSectionAddButton
} from './chrome'
import { projectIcon } from './projects/overview-row'
import type { SidebarProjectTree } from './projects/workspace-groups'

interface SidebarProjectsListSectionProps {
  // Shown as the lone row when there are no real projects yet.
  emptyLabel: string
  label: string
  onNewProject: () => void
  onOpenProject: (id: string) => void
  onToggle: () => void
  open: boolean
  // Real projects only — the caller drops the synthetic Home bucket.
  projects: SidebarProjectTree[]
}

// The flat sidebar's door into projects: one row per real project with its
// session count, under Sessions. Clicking a row enters the project (same as
// the grouped overview row). The header and rows reuse the cron section's
// chrome so both lists line up with the session rows above them.
export function SidebarProjectsListSection({
  emptyLabel,
  label,
  onNewProject,
  onOpenProject,
  onToggle,
  open,
  projects
}: SidebarProjectsListSectionProps) {
  const { t } = useI18n()
  const p = t.sidebar.projects

  return (
    <SidebarGroup className="shrink-0 p-0 pb-1" data-sidebar-projects-list>
      <div className="group/section flex shrink-0 items-center justify-between pb-1 pt-1.5">
        <button
          aria-expanded={open}
          className="group/section-label flex w-fit min-w-0 items-center gap-1 bg-transparent text-left leading-none"
          onClick={onToggle}
          type="button"
        >
          <SidebarPanelLabel>{label}</SidebarPanelLabel>
          <DisclosureCaret
            className="text-(--ui-text-tertiary) opacity-0 transition group-hover/section-label:opacity-100"
            open={open}
          />
        </button>
        <SidebarSectionAddButton ariaLabel={p.newButton} onPlainClick={onNewProject} />
      </div>
      {open && (
        <SidebarGroupContent className="scrollbar-fade flex max-h-72 flex-col gap-px overflow-x-hidden overflow-y-auto overscroll-contain pb-1.75 compact:max-h-none compact:overflow-visible">
          {projects.length === 0 ? (
            <SidebarRowShell className="group/project hover:bg-(--chrome-action-hover)">
              <SidebarRowBody className="text-(--ui-text-tertiary)" onClick={onNewProject}>
                <SidebarRowLead>
                  <SidebarRowLeadGlyph>
                    <Codicon name="add" size={SIDEBAR_LEAD_ICON_SIZE} />
                  </SidebarRowLeadGlyph>
                </SidebarRowLead>
                <SidebarRowLabel className="group-hover/project:text-foreground">{emptyLabel}</SidebarRowLabel>
              </SidebarRowBody>
            </SidebarRowShell>
          ) : (
            projects.map(project => (
              <SidebarRowShell
                actions={
                  <span className="text-[0.6875rem] text-(--ui-text-tertiary) tabular-nums">
                    {project.sessionCount}
                  </span>
                }
                className="group/project hover:bg-(--chrome-action-hover)"
                data-project-row={project.id}
                key={project.id}
              >
                <Tip label={project.label}>
                  <SidebarRowBody aria-label={p.enter(project.label)} onClick={() => onOpenProject(project.id)}>
                    <SidebarRowLead>{projectIcon(project)}</SidebarRowLead>
                    <SidebarRowLabel className="group-hover/project:text-foreground">{project.label}</SidebarRowLabel>
                  </SidebarRowBody>
                </Tip>
              </SidebarRowShell>
            ))
          )}
        </SidebarGroupContent>
      )}
    </SidebarGroup>
  )
}
