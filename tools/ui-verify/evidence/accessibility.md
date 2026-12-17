# Responsive accessibility gate

- Origin: disposable development server at `http://localhost:3167`
- Run: `node scripts/run-responsive-accessibility.mjs http://localhost:3167`
- Recorded: 2026-12-17 02:06 UTC
- Viewports: 1440×900, 1280×800, 1024×768, 768×1024, 390×844
- Coverage: 40/40 measurements (Projects, Plan, Structure, Design, Preview, Export, Product Pal, Account/Security at every viewport)
- Result: responsive and accessibility gates passed; zero failures.
- Layout: zero horizontal overflow, modal collisions, or occluded elements; all measured surfaces had one main landmark and one h1.
- axe: zero serious and zero critical violations across all 40 surfaces. The runner checks WCAG 2.0/2.1 A/AA and best-practice rules; its receipt summarizes serious/critical findings only.

No gate deviations. The [run receipt](accessibility.json) contains every layout and axe reading. The disposable project identifier and server address were omitted.
