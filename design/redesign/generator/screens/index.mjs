/** Board registry, in reading order. */
import { COVER_BOARDS } from './cover.mjs';
import { FOUNDATIONS } from './foundations.mjs';
import { COMPONENT_BOARDS } from './components.mjs';
import { PROJECT_BOARDS } from './projects.mjs';
import { PLAN_BOARDS } from './plan.mjs';
import { STRUCTURE_BOARDS } from './structure.mjs';
import { DESIGN_BOARDS } from './design.mjs';
import { PREVIEW_BOARDS } from './preview.mjs';
import { EXPORT_BOARDS } from './export.mjs';
import { ENTRY_BOARDS } from './entry.mjs';
import { RESPONSIVE_BOARDS } from './responsive.mjs';

export const BOARDS = [COVER_BOARDS[0], ...FOUNDATIONS, COVER_BOARDS[1], ...COMPONENT_BOARDS, ...ENTRY_BOARDS, ...PROJECT_BOARDS, ...PLAN_BOARDS, ...STRUCTURE_BOARDS, ...DESIGN_BOARDS, ...PREVIEW_BOARDS, ...EXPORT_BOARDS, ...RESPONSIVE_BOARDS];
