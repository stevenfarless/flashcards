# Contributing

Thanks for your interest in Flashcards. This is a small project with a
single maintainer, so help is welcome but responses are best-effort.
There is no response-time promise, and a quiet issue or pull request
usually means limited time, not a lack of interest.

## Before you start

- For a bug, open an issue with the app version and build commit (in
  Settings, under "App version"), your browser and device, and steps
  to reproduce. Do not attach private decks, account details, or other
  personal data to a public issue.
- For a feature or a large change, open an issue first so the direction
  can be agreed before you spend time on it. Small, focused fixes can
  go straight to a pull request.
- For a security problem, do not open a public issue. Follow
  [SECURITY.md](SECURITY.md) instead.

## Development

The stack is Vite, Preact, and TypeScript.

```bash
npm install
npm run dev        # http://localhost:5173
npm test           # unit tests
npm run typecheck
npm run build      # production build into dist/
```

See the Development section of the [README](README.md) for the layout
of the source tree, and [docs/glossary.md](docs/glossary.md) for the
project's vocabulary.

## Pull requests

- Keep each pull request to one change, and say what changed and how
  you tested it.
- Update or add tests when behavior changes, and make sure `npm test`,
  `npm run typecheck`, and `npm run build` pass before opening the
  pull request. CI also runs a production dependency audit and a
  license check.
- Match the style of the surrounding code. Prefer small, plain changes
  over new abstractions or new dependencies.
- The app must work well on a phone and on desktop; check both widths
  for interface changes.

## License

Contributions are accepted under the GNU General Public License v3.0
only (GPL-3.0-only), the license of this project's original work. See
[LICENSE](LICENSE). Portions retained from the original MIT-licensed
upstream project remain under that license; see
[LICENSE-MIT](LICENSE-MIT) and
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
