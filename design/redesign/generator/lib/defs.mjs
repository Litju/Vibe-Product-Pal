/**
 * Shared <defs> and interaction CSS for every board.
 *
 * Depth model (light falls from above, slightly left):
 *   shallows  void / well  — recessed, inner shadow, lower rim catches light
 *   ground                — the studio floor, faint grain + lamplight
 *   planes 1–4            — raised, top rim highlight, soft long shadow
 */
import { C } from './tokens.mjs';

export const defs = () => `
<defs>
  <linearGradient id="g-raised" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0" stop-color="${C.plane3}"/><stop offset="1" stop-color="${C.plane2}"/>
  </linearGradient>
  <linearGradient id="g-float" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0" stop-color="${C.plane4}"/><stop offset="1" stop-color="${C.plane3}"/>
  </linearGradient>
  <linearGradient id="g-panel" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0" stop-color="#121110"/><stop offset="1" stop-color="${C.plane}"/>
  </linearGradient>
  <linearGradient id="g-primary" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0" stop-color="${C.vellumHi}"/><stop offset="1" stop-color="${C.vellumLo}"/>
  </linearGradient>
  <linearGradient id="g-well" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0" stop-color="#040403"/><stop offset="1" stop-color="${C.well}"/>
  </linearGradient>
  <linearGradient id="g-fade-down" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0" stop-color="${C.ground}" stop-opacity="0"/><stop offset="1" stop-color="${C.ground}" stop-opacity="1"/>
  </linearGradient>
  <linearGradient id="g-fade-pal" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0" stop-color="${C.plane}" stop-opacity="0"/><stop offset="1" stop-color="${C.plane}" stop-opacity="1"/>
  </linearGradient>
  <linearGradient id="g-fade-code" x1="0" y1="0" x2="1" y2="0">
    <stop offset="0" stop-color="${C.void}" stop-opacity="0"/><stop offset="1" stop-color="${C.void}" stop-opacity="1"/>
  </linearGradient>
  <radialGradient id="g-lamp" cx="0.32" cy="0.18" r="0.75">
    <stop offset="0" stop-color="#fff1dc" stop-opacity="0.055"/>
    <stop offset="0.55" stop-color="#fff1dc" stop-opacity="0.012"/>
    <stop offset="1" stop-color="#fff1dc" stop-opacity="0"/>
  </radialGradient>
  <radialGradient id="g-spot" cx="0.5" cy="0.5" r="0.5">
    <stop offset="0" stop-color="#fff1dc" stop-opacity="0.07"/>
    <stop offset="1" stop-color="#fff1dc" stop-opacity="0"/>
  </radialGradient>
  <radialGradient id="g-vignette" cx="0.5" cy="0.5" r="0.75">
    <stop offset="0.6" stop-color="#000" stop-opacity="0"/>
    <stop offset="1" stop-color="#000" stop-opacity="0.35"/>
  </radialGradient>
  <radialGradient id="g-halo" cx="0.5" cy="0.5" r="0.5">
    <stop offset="0" stop-color="${C.vellum}" stop-opacity="0.22"/>
    <stop offset="1" stop-color="${C.vellum}" stop-opacity="0"/>
  </radialGradient>

  <filter id="sh-raised" color-interpolation-filters="sRGB" x="-20%" y="-20%" width="140%" height="160%">
    <feDropShadow dx="0" dy="1" stdDeviation="0.8" flood-color="#000" flood-opacity="0.5"/>
    <feDropShadow dx="0" dy="8" stdDeviation="10" flood-color="#000" flood-opacity="0.38"/>
  </filter>
  <filter id="sh-soft" color-interpolation-filters="sRGB" x="-20%" y="-20%" width="140%" height="160%">
    <feDropShadow dx="0" dy="1" stdDeviation="0.6" flood-color="#000" flood-opacity="0.45"/>
    <feDropShadow dx="0" dy="3" stdDeviation="4" flood-color="#000" flood-opacity="0.3"/>
  </filter>
  <filter id="sh-float" color-interpolation-filters="sRGB" x="-30%" y="-30%" width="160%" height="180%">
    <feDropShadow dx="0" dy="2" stdDeviation="2" flood-color="#000" flood-opacity="0.45"/>
    <feDropShadow dx="0" dy="22" stdDeviation="24" flood-color="#000" flood-opacity="0.55"/>
  </filter>
  <filter id="sh-modal" color-interpolation-filters="sRGB" x="-30%" y="-30%" width="160%" height="180%">
    <feDropShadow dx="0" dy="2" stdDeviation="2" flood-color="#000" flood-opacity="0.5"/>
    <feDropShadow dx="0" dy="36" stdDeviation="40" flood-color="#000" flood-opacity="0.7"/>
  </filter>
  <filter id="sh-left" color-interpolation-filters="sRGB" x="-10%" y="-5%" width="120%" height="110%">
    <feDropShadow dx="-10" dy="0" stdDeviation="14" flood-color="#000" flood-opacity="0.35"/>
  </filter>
  <filter id="sh-down" color-interpolation-filters="sRGB" x="-5%" y="-20%" width="110%" height="200%">
    <feDropShadow dx="0" dy="6" stdDeviation="10" flood-color="#000" flood-opacity="0.35"/>
  </filter>
  <filter id="inset" color-interpolation-filters="sRGB" x="-5%" y="-5%" width="110%" height="110%">
    <feOffset in="SourceAlpha" dx="0" dy="2" result="o"/>
    <feGaussianBlur in="o" stdDeviation="3" result="b"/>
    <feComposite in="SourceAlpha" in2="b" operator="out" result="ring"/>
    <feFlood flood-color="#000" flood-opacity="0.85"/>
    <feComposite in2="ring" operator="in" result="shadow"/>
    <feMerge><feMergeNode in="SourceGraphic"/><feMergeNode in="shadow"/></feMerge>
  </filter>
  <filter id="glow" color-interpolation-filters="sRGB" x="-50%" y="-50%" width="200%" height="200%">
    <feGaussianBlur in="SourceAlpha" stdDeviation="6" result="b"/>
    <feFlood flood-color="${C.vellum}" flood-opacity="0.28"/>
    <feComposite in2="b" operator="in" result="g"/>
    <feMerge><feMergeNode in="g"/><feMergeNode in="SourceGraphic"/></feMerge>
  </filter>
  <filter id="blur-bg" color-interpolation-filters="sRGB" x="0" y="0" width="100%" height="100%">
    <feGaussianBlur stdDeviation="7"/>
  </filter>
  <filter id="grain" color-interpolation-filters="sRGB" x="0" y="0" width="100%" height="100%">
    <feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="2" stitchTiles="stitch" result="n"/>
    <feColorMatrix in="n" type="matrix" values="0 0 0 0 1  0 0 0 0 0.95  0 0 0 0 0.88  0 0 0 0.5 0"/>
  </filter>

  <pattern id="p-dots" width="22" height="22" patternUnits="userSpaceOnUse">
    <circle cx="11" cy="11" r="0.9" fill="${C.ink}" fill-opacity="0.11"/>
  </pattern>
  <pattern id="p-dots-fine" width="16" height="16" patternUnits="userSpaceOnUse">
    <circle cx="8" cy="8" r="0.7" fill="${C.ink}" fill-opacity="0.08"/>
  </pattern>
  <pattern id="p-hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
    <line x1="0" y1="0" x2="0" y2="6" stroke="${C.ink}" stroke-opacity="0.16" stroke-width="1.2"/>
  </pattern>
  <pattern id="p-hatch-strong" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
    <line x1="0" y1="0" x2="0" y2="5" stroke="${C.ink}" stroke-opacity="0.34" stroke-width="1.2"/>
  </pattern>
  <pattern id="p-grid8" width="8" height="8" patternUnits="userSpaceOnUse">
    <path d="M8 0H0V8" fill="none" stroke="${C.ink}" stroke-opacity="0.05" stroke-width="0.5"/>
  </pattern>
</defs>`;

/* Interaction layer: hover/focus fills and motion, live when the SVG is opened directly. */
export const css = `
<style>
  text{white-space:pre}
  .btn,.row,.card,.hit{cursor:pointer}
  .btn .bg,.row .bg,.card .bg{transition:fill .16s cubic-bezier(.2,.8,.2,1),stroke .16s cubic-bezier(.2,.8,.2,1),fill-opacity .16s}
  .btn-primary:hover .bg{fill:${C.vellumHi}}
  .btn-secondary:hover .bg{fill:${C.plane4}}
  .btn-quiet:hover .bg{fill:${C.plane3};fill-opacity:1}
  .btn-danger:hover .bg{fill:${C.plane3};fill-opacity:1}
  .btn-icon:hover .bg{fill:${C.plane4};fill-opacity:1}
  .row:hover .bg{fill:${C.plane3};fill-opacity:1}
  .row .reveal{opacity:0;transition:opacity .16s cubic-bezier(.2,.8,.2,1)}
  .row:hover .reveal{opacity:1}
  .card .lift{transition:transform .24s cubic-bezier(.16,1,.3,1)}
  .card:hover .lift{transform:translateY(-3px)}
  .card:hover .bg{stroke:${C.line3}}
  .spin{transform-box:fill-box;transform-origin:center;animation:spin 1.1s linear infinite}
  .orbit{transform-box:fill-box;transform-origin:center;animation:spin 1.6s linear infinite}
  .orbit-slow{transform-box:fill-box;transform-origin:center;animation:spin 6s linear infinite}
  .caret{animation:blink 1s steps(1) infinite}
  .caret-t{animation:blinkfill 1s steps(1) infinite}
  @keyframes blinkfill{50%{fill-opacity:0}}
  .breathe{animation:breathe 2.4s cubic-bezier(.2,.8,.2,1) infinite}
  @keyframes spin{to{transform:rotate(360deg)}}
  @keyframes blink{50%{opacity:0}}
  @keyframes breathe{0%,100%{opacity:.35}50%{opacity:1}}
  @media (prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}
</style>`;
