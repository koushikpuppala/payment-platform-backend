# 0004. Design system and UI foundation: decision record

Build spec: [index.md](index.md). This file holds the reasoning. `/develop` does not read it.

> **Update 2026-12-05: Light, Dark and System added.** The first version of this spec chose light only. After the five light Stitch screens were generated, you asked for a dynamic theme with a switch. That reverses the "Why light only" reasoning below, which is replaced in place. The new decisions are in [Colour modes and the theme switch](#colour-modes-and-the-theme-switch).

> **Update 2026-12-05, later: the approval moved from Stitch to the `/design` gallery.** The Stitch tools could not hold the ten screens, so the gate in AC-1 and task 3 now runs on the rendered gallery at two review points. Stitch stays as optional reference. The reasoning is in [Approval in the gallery, not in Stitch](#approval-in-the-gallery-not-in-stitch). Text below that still describes the Stitch gate is history and is replaced where it would mislead.

## Context

> ⚠️ Premise note (history, the approval gate later moved to the gallery, see the update at the top): the scope row says this feature "starts from your Stitch export", but no export exists. The only Stitch project for this app (`8109587367362789494`, created Dec 3) has no screens and no theme. If the build waited for an export, every screen row after it would wait too. The framing used here: this spec fixes the visual direction and the token contract, and the first build tasks create the Stitch design system and screens from that direction, then pause for your approval before the tokens are finalised.
The frontend has almost no UI yet. `globals.css` holds two colour tokens that follow the system dark mode, `components/ui/` holds a button, a text field and a toast, and the one page is a backend status check. Every later screen (sign in, invoices, checkout, payment search, gateway configuration, admin monitoring) needs the same base: a palette, a type scale, form controls, tables, badges, dialogs, and three page frames for the three kinds of user, plus a fourth small frame for sign in.

Forces that shaped the choice:

- **Two day build.** The scope's cut line drops screens from the bottom of the build order first. This foundation must therefore be quick to build on and must not need rework when later rows add screens.
- **Money and trust.** Payment screens must read clearly, never show a status by colour alone, and work with a keyboard and a screen reader. The scope row asks for focus and keyboard handling, and the assignment report will be judged on it.
- **Three audiences, two densities.** Customers see a handful of invoices on a phone. Staff and admin scan long payment tables at a desk.
- **Strict repo rules.** Biome enforces camelCase and PascalCase file names, arrow functions, types only in `src/types`, bare path imports, and no hex values in classes. Code copied from other projects must be rewritten to fit.
- **Server only backend access.** The browser never calls the backend, so lists are server rendered and their paging and sorting come from the URL.
- **Existing assets.** The Stitch MCP is connected. A tested data table already exists in the factory ERP project (TanStack Table v9, URL driven, with a phone card layout). The `Content Studio` project already used the pattern of a written `DESIGN.md` that feeds Stitch.
- **Money is in INR and USD.** The rupee sign and tabular figures must render.
- **People use the product in different light.** A customer paying at night and a staff member on a dark desktop both expect the product to follow their system, and to let them override it. The page must never flash the wrong colours when it opens.
- **Cache Components is on.** Pages are prerendered. Anything the server must read per request (a cookie, a header) in the root layout blocks every page under it, so the theme cannot depend on request data.

If nothing is decided, each screen row invents its own colours, spacing and components, and the three layouts drift apart.

## Options considered

### Option 1: Own the components. Headless UI primitives with custom styled components, tokens from a written `design.md`, the factory ERP table ported (chosen)

Build the components in `components/ui/` on Headless UI for the interactive parts (dialog, menu, tabs, switch, checkbox, select, fields) and write the rest (badge, card, alert, table, toast, tooltip) by hand. Write `design.md` from the direction below, derive the `globals.css` tokens from it, build the first components and a gallery, and get your approval of the rendered pages at two review points. Port the factory ERP data table for lists.

**Pros**:
- You own every line, so a payments specific change (status badges, money cells) needs no library workaround.
- Headless UI handles focus trapping, keyboard navigation, Escape and screen reader roles, which are the hardest parts to get right by hand. It is unstyled, so it does not fight the design tokens, and the same version (2.2) already runs in the factory ERP project.
- `design.md` with a Token column makes the design to code link testable.
- The table is already built and tested, including URL state and a phone layout.

**Cons**:
- Headless UI has no tooltip, table, badge, card, alert or toast, so those are written by hand and every component is styled by us.
- No ready made look: the result depends entirely on the tokens and the design you approve.
- A large surface (about twenty components and four shells) for a two day build.

### Option 2: A full UI kit (MUI, Mantine or similar)

Install a complete component library and theme it.

**Pros**:
- Fastest to a working screen, and a ready made data table and dialogs.

**Cons**:
- The look comes from the kit, so matching our own design is a fight with its theming system.
- Large bundle, its own styling engine beside Tailwind 4, and no ownership of the code.
- Does not follow the repo's Tailwind and token rules.

### Option 3: Hand build everything on native elements

Use native dialog, select and table, with a few small helpers.

**Pros**:
- No new dependency, smallest bundle.

**Cons**:
- Focus trapping, menus, tabs and tooltips are easy to get subtly wrong, and the accessibility bar (WCAG 2.2 AA) is a stated requirement.
- Native select cannot be styled to a design, and native date and select popups look different on every device.

### Component foundation detail (inside Option 1)

| Choice | Picked | Runner up | Why |
|---|---|---|---|
| Primitives | Headless UI (`@headlessui/react` 2.x) | React Aria Components, or Radix through shadcn/ui | You chose it, it is proven in the factory ERP project, and it is unstyled so the design tokens are not fought |
| Tokens | Role names (background, card, muted, primary, ring) plus status tokens | Stitch Material names | Short, familiar names, and the values are written once in `design.md` |
| Colour modes | Light, Dark and System, System by default | Light only (the first version of this spec) | You asked for a dynamic theme. Tokens by role make it cheap, and tests carry most of the extra checking |
| Typeface | Inter as a committed local variable font, tabular figures for amounts | Geist | Rupee sign and tabular numerals, plain and legible at small sizes in tables; a local file needs no network at build |
| Icons | lucide-react | Heroicons | Consistent stroke style, covers finance and admin icons |
| Density | Customer comfortable, staff and admin compact | One density | Customers need clarity on phones, staff need rows per screen |
| Navigation | Customer top bar, staff and admin left sidebar | Sidebar everywhere | Customers have two destinations, staff and admin have more |
| Table | Port of the factory ERP table | Plain semantic table | See Rationale |
| Gallery | A development only `/design` route | Storybook | No new tool or second build |
| Accessibility | WCAG 2.2 AA with axe in each component test | Manual checks only | Gives a repeatable proof for the report |

## Rationale

**Why Option 1.** The decisive forces are the accessibility bar and the written design. A UI kit (Option 2) would make matching our own design a theming fight and would add a second styling system next to Tailwind 4. Native elements (Option 3) leave focus trapping, menus and tabs to be written by hand, which is the part most likely to fail an accessibility review. Headless UI gives tested behaviour with no styling of its own, and you own every styled file, so the payments specific parts (status badges, money cells, the table) are ordinary code.

**Why `design.md` first, then tokens, then a gallery you approve.** There is nothing to export, so writing the direction down first gives every later screen one source. A Token column in the colour table of `design.md` ties each colour to one CSS variable, so a test can prove `design.md` and `globals.css` agree (AC-2). You approve the rendered gallery at two review points, so a wrong colour costs one revision of `design.md` and `globals.css`, not a rebuild, because components hold no colours. A wrong radius, type scale, spacing step or font needs a spec edit instead. This replaces the first plan, which sent `design.md` through Stitch and approved screens there.

**Why Light, Dark and System (replaces "why light only").** Dark mode doubles the visual checking, which was the reason for light only. Two things change that. Tokens are named by role, so a dark block changes no component, and a scan that forbids `dark:` classes keeps it that way. And the checking that grows is mostly automated: the contrast test and the token parity test run once per mode, so the extra cost is ten screens and a gallery that draws each section twice, not ten times the manual review. The cut order still protects the build, and the tooltip, tabs, textarea and phone filter sheet are cut first.

## Colour modes and the theme switch

### Options considered for storing and applying the mode

| Option | Verdict | Why |
|---|---|---|
| **A. Inline script in `<head>` reading `localStorage`, setting `data-theme` (chosen)** | Chosen | Runs while the browser parses, before first paint, and needs no request data, so pages stay prerendered. It is the pattern in the Next.js guide for this version. Cost: one inline script, and a future Content Security Policy needs a nonce |
| B. Cookie read on the server with `cookies()` in the root layout | Rejected | The Next.js guide says this opts the whole app out of static prerendering and, under Cache Components, blocks every segment under the layout. A cookie read by the script instead gives nothing over `localStorage` here, because the server never uses the value |
| C. `next-themes` | Rejected | It does the same job as option A with an extra dependency. About thirty lines of our own code are easier to test with the existing scan and parity tests, and the Next.js guide already shows the pattern |
| D. CSS only, `prefers-color-scheme`, no switch | Rejected | No flash and no script, but no way to override the system, which you asked for |
| E. Read storage in `useEffect` and set the class | Rejected | The server HTML paints in light first, then flips, which is exactly the flash to avoid. `useLayoutEffect` helps after hydration but not before React loads on a slow connection |

**Storage, picked by you:** `localStorage`, key `theme`. Runner up: a cookie, worth it only if the server one day renders the theme itself.

**One dark block, no media query copy.** The script always writes the resolved theme (`light` or `dark`) to `data-theme`, so `globals.css` needs one dark block, not a second copy inside `@media (prefers-color-scheme: dark)`. That keeps the parity test simple and removes a place for the two copies to drift. The cost is that a visitor with scripts blocked sees light. For a payments app that needs scripts anyway, and the light theme is fully readable, so this is acceptable.

**Why `@theme inline` and selectors that work on any element.** Utilities then read `var(--background)` where they are used, and `[data-theme='dark']` can sit on any `div`. That is what lets the gallery draw a light panel and a dark panel side by side on one page, without a second route or a reload. The limit is that Headless UI portals render at `body`, so overlays follow the live theme, which the gallery page states.

**Switch form, picked by you:** a three option segmented control (Headless UI `RadioGroup`). Runner up: one icon button that opens a menu, smaller on a phone but hiding the current choice and dependent on `DropdownMenu`, which lands in task 8. The segmented control has no such dependency, so the thin thread can ship it in task 5.

**Dark look, picked by you:** deep slate blue. Runner up: neutral near black. The slate blue keeps the cool tint of the light canvas, so one product reads as one in both modes, and the lighter indigo accent keeps its link to the light theme. I checked every AC-3 pair for both palettes with a script before writing the values. All pass, and the closest margin is `input` on `muted` at 3.39 in dark against a minimum of 3, so a colour change at review point A should be re-run through the contrast test.

**Depth in dark.** A shadow is nearly invisible on a dark page, so depth comes from a lighter surface (`background`, then `card`, then `overlay`) with the same hairline border as light. Only overlays keep a shadow, stronger in dark, and a `scrim` dims the page behind a dialog. That is why the spec adds two tokens, `overlay` and `scrim`, to the original set. Without `overlay`, a dialog and a card would be the same colour in dark and the dialog would not read as above the page.

**Status colours in dark.** Light inks on deep tinted wells (for example `#86EFAC` on `#0F2A1A`) keep the same pattern as light (a soft well, a readable ink, and always an icon and a label), so meaning never depends on colour. The ink and well pair of each tone is in the AC-3 list, so a future edit that breaks it fails a test.

**Stitch and two modes.** Stitch is optional reference. One Stitch design system has one colour mode, so a Stitch copy of this system needs two design systems and ten screens, and `design.md` stays the source of truth with a `Light` and a `Dark` column. Nothing in the build depends on the Stitch project.

**The quality bar.** Depth, motion and spacing are written as tests where a test can hold them, because a written rule alone drifts. Motion has two durations and one easing, and the existing `motion-safe:` scan already makes reduced motion the default. Spacing uses a short list of steps so two screens built by two sessions line up, and density sets card padding and section gap the same way it sets control and row height. The spacing scan is the strictest new rule, so if it blocks work in the thin thread, relax the step list in `design.md` and the test together, not one of them.

**What the cross check changed for the colour modes.** An independent read only review (Opus) found no blocker and confirmed the core claims by compiling samples with the repo's Tailwind: `@theme inline` plus a nested `data-theme` works, `bg-scrim/60` compiles, and a layout with a constant script and no request data stays prerendered. It also found build level gaps, all closed in the spec: a danger button had no text token (white on the dark `danger` is 1.90 to 1), so `danger-foreground` was added; a bare `duration-200` would animate under reduced motion, so the motion scan now also requires `motion-safe:` on durations and easings; `text-(--text-body)` compiles to a colour, so density text uses `text-(length:--text-body)`; the shadow variable must not be registered in `@theme`, because it would reference itself; the focus ring needs an outline reset and `focus-visible:` on the offset; the store needs its own listeners because the `storage` event does not fire in the tab that wrote; `THEME_COLOR` and `src/app/fonts.ts` keep layout code testable outside Next; the density defaults sit on `:root`; and Stitch cannot delete a screen, so extras are renamed `scratch`. The review's smaller points were applied directly.

**What I did not decide silently.** Default mode on a first visit is System. That follows from "Light, Dark and System" and keeps the product from forcing light on a dark device, but if you want Light as the default, change the `system` fallback in `constants/theme.ts` and AC-15.

**Where the engineer overrode the recommendation.** Two choices differ from what I recommended, and both work.

- *Table.* I recommended a plain semantic table with sorting and paging in the URL, because the backend already sorts and pages and TanStack Table assumes client side state. You chose the factory ERP table. It already keeps sorting, filters and paging in the URL with manual (server side) modes, so the mismatch I expected is small. It also has a phone card layout and tests, so the port is cheaper than a new build. The cost is a new dependency (`@tanstack/react-table`) and about 1,400 lines to rename and adapt. The URL names change from `pageSize`, `sortBy` and `order` to `page`, `limit` and `sort`, so a list page passes the URL straight to the typed client with no mapping.
- *Primitives.* I recommended shadcn/ui on Radix. You chose Headless UI with custom components instead. That also removes the two library problem I had flagged for the table, because the factory table already uses Headless UI, and it removes the work of rewriting copied shadcn files to the repo's Biome rules. The cost is that Headless UI has no tooltip, table, badge, card, alert or toast, so those are written by hand.

**What the cross check changed in the table port.** An independent review (Opus, read only) found that the factory table cannot be copied as is. It pulls in a date range picker with its own CSS and hex colours, `react-icons` and `dayjs`, writes URL keys the backend does not know (`search`, `hide_<col>`, an id prefix), jumps to the last page by itself, and only sorts by names the backend may not allow. The port therefore drops those, uses two native date inputs, and sends every list URL through one `parseListQuery` function, so the backend only ever receives `page`, `limit`, `sort`, `from`, `to` and known filters. The review also found that a server page cannot pass the table its column functions, so each feature defines its columns in a small client wrapper, and that nav icons must cross as string names.

**Phone tables.** The ported table shows stacked cards below 768px. This replaces the earlier idea of sideways scrolling for staff and admin, because the cards come with the port and read better on a phone. Both the grid and the cards are rendered and a CSS rule hides one, which removes the media query hook and the first paint flash I had accepted before the cross check. The cost is that a list page sends its rows twice, which is small at 20 rows.

**Density through one attribute.** A `data-density` attribute on the shell root switches CSS variables (control height, row height, text size), so a component never takes a density prop and the same Button works in all three shells.

**Alternatives for navigation, brand and assets.** A text wordmark with a lucide icon and lucide icons in empty states mean nothing to source and nothing to break. Illustrations, a logo file and Stitch generated marks were left out because none exists and none is on the critical path.

**Risks that shaped the plan.** `vitest-axe` and `@tanstack/react-table` v9 are both recent, so the plan carries fallbacks (run `axe-core` directly through a small helper; the factory ERP version of the table is already on v9.3.1 and works). Inter from `next/font/google` downloads at build time, so a Docker or CI build without network would fail, and its default `latin` subset lacks the rupee sign. The font is therefore a committed variable file loaded with `next/font/local`, which settles both. The cross check also found that the starting `input` border colour (`#8A91A3`) is 2.995 to 1 on the page background, just under the 3 to 1 rule, so it moved to `#80879A`, and that a focus ring in the primary colour is invisible on a primary button unless it has a 2px offset in the background colour. Task order was changed so the palette scan and the four existing components move to tokens in one task, otherwise CI would be red for about nine tasks. shadcn and Radix are not used, and the shadcn skill that was installed during the interview was removed again.

## Approval in the gallery, not in Stitch

**What happened.** On 2026-12-05 the build tried tasks 2 and 3. Stitch accepted `create_design_system` twice and returned asset IDs, but `list_design_systems` stayed empty and the project theme did not change. `update_design_system` answered "Request contains an invalid argument" even for a minimal body. The five light screens exist as nodes with no screenshot and no HTML download, so `generate_variants` on one of them answered "Requested entity was not found". Earlier in the same feature, generated screens did not reach the canvas and `download_file` and `get_screen` failed the same way. The tool could not hold the ten screens the gate needed.

| Option | Verdict | Why |
|---|---|---|
| **A. Approve in the code gallery (chosen, your pick)** | Chosen | The gallery is the real product in both modes with the real tokens, so what you approve is what ships. The gate cannot fail because of a tool, and screenshots come from the browser. Cost: approval comes after the tokens and some components exist, and Stitch's generated layout ideas are lost (layouts come from `design.md` section 6) |
| B. Retry ten Stitch generations | Rejected | Earlier attempts timed out or did not land, so the time cannot be bounded and the gate would still depend on one tool |
| C. You rebuild Stitch by hand in its editor, then resume | Rejected for now | It blocks the build on manual work and keeps the gate tied to a tool that has failed twice. You can still do it later as a reference |

**Two review points, my recommendation (you asked for ten screens, the timing is mine).** The component sheet exists at task 5 and the shells at task 10. One gate at the end would come too late to change the look cheaply, so the ten screens split. Point A (task 5): the component sheet in light and dark, two screens, where the palette and depth are judged. Point B (task 10): the four shells in both modes, eight screens. If you prefer a single gate, move it to the end of task 10 and drop point A, at the cost of finding a palette problem five tasks later. At point A the sheet only shows the parts built by task 5. Later components follow the approved tokens and the quality bar, and the screenshots taken at each point stay as your approval record.

**What stays the same.** `design.md` is still the only source of truth, AC-2 and AC-3 still test it against `globals.css` in both modes, and the colour values stay a starting point until you approve point A. Moving `/design/shells/[shell]` from task 13 to task 10 is the only reordering, because review point B needs those pages.

**Leftovers in Stitch.** Two empty design system assets and five light screens with no screenshot remain in project `8109587367362789494`. They are listed in the spec Follow-up, and none of them is needed.

**What the cross check changed for the gallery gate.** A read only review (Opus) found no flaw in the two review point design and closed these gaps. `/design` draws both modes at once, so the screenshots needed a single panel mode (`?mode=light|dark`) and fixed file names. The capture method, the shell fixture body, a current nav item for `aria-current`, full bleed shell pages without a second toggle, the `[shell]` route mechanics (`generateStaticParams`, awaited `params`, `notFound()`) and a `ShellUser` type were all unnamed and are now in AC-1, AC-11 and the Value sourcing table. If an approved colour fails AC-3, AC-3 wins. The review also said the "cheap rejection" claim covered colour only, so the spec now lists what each review point can change without a spec edit. It offered a simpler option (take all ten screenshots once at task 13), which I did not take because screenshots taken at the moment of approval are the better record. The staff and admin shells are approved before the data table exists, so their fixture body shows the `Table` primitives with badges and amounts instead.

