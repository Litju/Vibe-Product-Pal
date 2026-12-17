/** The studio shell: header, artifact region and the Product Pal margin. */
import { C } from './tokens.mjs';
import { ground } from './base.mjs';
import { appHeader } from './nav.mjs';
import { marginTab, palColumn } from './pal.mjs';
import { g, rect } from './svg.mjs';

export const W = 1440;
export const H = 900;
export const HEADER = 56;
export const PAL_MARGIN = 384;

/**
 * studio({ active, frontier, projectName, palWidth, palMode: margin|stage|collapsed,
 *          artifact(x, y, w, h), pal(x, y, w, h), overlay(), header: {...} })
 */
export const studio = (o) => {
  const w = o.w ?? W;
  const h = o.h ?? H;
  const palMode = o.palMode ?? 'margin';
  const palW = palMode === 'collapsed' ? 56 : (o.palWidth ?? PAL_MARGIN);
  const parts = [ground(w, h)];
  const ax = palMode === 'stage' ? palW : 0;
  const artW = w - palW;
  const px = palMode === 'stage' ? 0 : w - palW;
  // In Plan the artifact (the brief) sits left and Pal takes the stage on the right.
  const artifactX = palMode === 'stage' ? 0 : 0;
  const palX = palMode === 'stage' ? w - palW : px;
  parts.push(g({}, o.artifact(artifactX, HEADER, artW, h - HEADER)));
  if (palMode === 'collapsed') parts.push(marginTab(palX, HEADER, h - HEADER, { unread: o.unread }));
  else {
    parts.push(palColumn(palX, HEADER, palW, h - HEADER, { stage: palMode === 'stage' }));
    if (o.pal) parts.push(g({}, o.pal(palX, HEADER, palW, h - HEADER)));
  }
  void ax;
  parts.push(appHeader(w, { projectName: o.projectName, active: o.active, frontier: o.frontier, palOpen: palMode !== 'collapsed', ...(o.header ?? {}) }));
  const body = parts.join('');
  if (o.overlay) return o.overlay(body);
  return body;
};

export { rect, C };
