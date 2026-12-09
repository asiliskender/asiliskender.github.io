A minimal landing page for asiliskender.com

## What's here

- Clean, typography-focused design
- Landing page with navigation
- Now page for current focus
- Ready for GitHub Pages

Built with vanilla HTML/CSS.

## Notes

`notes/` and `attachments/` are an Obsidian vault folder. On every push to `main`,
GitHub Actions (`.github/workflows/pages.yml`) runs `npm run build`, which compiles
the markdown into `asiliskender.com/notes/<note>` (wikilinks, backlinks, graph,
stacked panes) and deploys it together with the home and now pages.

- `scripts/build.mjs` – the compiler (output in `_site/`)
- `theme/` – CSS/JS for the notes pages
- `inbox/` is git-ignored and never published; a note with `publish: false`
  in its front matter is skipped.
- New top-level static pages must be added to `STATIC_ENTRIES` in the build script.

Local preview: `npm install` once, then `npm run dev` and open http://localhost:4000/notes/
