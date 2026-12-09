import { Codicon } from '@/components/ui/codicon'

import {
  SIDEBAR_LEAD_ICON_SIZE,
  SidebarRowBody,
  SidebarRowLabel,
  SidebarRowLead,
  SidebarRowLeadGlyph,
  SidebarRowShell
} from './chrome'

// The flat sidebar's Projects section, before any project exists: one row that
// opens the New project dialog, laid out like the session rows around it.
export function SidebarNewProjectRow({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <SidebarRowShell className="group/project hover:bg-(--chrome-action-hover)" data-new-project-row>
      <SidebarRowBody className="text-(--ui-text-tertiary)" onClick={onClick}>
        <SidebarRowLead>
          <SidebarRowLeadGlyph>
            <Codicon name="add" size={SIDEBAR_LEAD_ICON_SIZE} />
          </SidebarRowLeadGlyph>
        </SidebarRowLead>
        <SidebarRowLabel className="group-hover/project:text-foreground">{label}</SidebarRowLabel>
      </SidebarRowBody>
    </SidebarRowShell>
  )
}
