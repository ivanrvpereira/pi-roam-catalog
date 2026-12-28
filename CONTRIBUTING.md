# Contributing

## Suggest, correct or remove an entry

Use the [forms](https://github.com/ivanrvpereira/pi-roam-catalog/issues/new/choose). Or suggest a repository in a pull request: add `owner/name` on its own line to [`submissions.txt`](submissions.txt). A check looks whether the repository is public, holds a plugin Pi Roam can load, and isn't listed or removed. [What is listed](README.md#what-is-listed) says what fits. A listing is no review of a plugin.

For maintainers: a green check of `submissions.txt` counts only if that is the only file the pull request changes.

If the plugin is yours, two things help it to be found without a suggestion: the topic `pi-roam-plugin` on the GitHub repository, and Pi Roam's `$schema` in its `plugin.json`.

A change shows on the page after its next update.

## Change the code

For anything larger than a small fix, open an issue first. You need Node 26.15.1 or newer, git, and `webp` (Debian, Ubuntu and Homebrew).

```sh
npm ci --ignore-scripts
npm run format
npm run check
npm test
```

The tests use no network. Those of the plugin's page need Chromium: set `CHROMIUM_BIN` to its executable, or they are skipped.

| Folder | Holds |
| --- | --- |
| `collect/` | The collection. It knows nothing of Pi. |
| `server/`, `web/` | The Pi Roam plugin around it. |
| `page/` | The public page: plain HTML, CSS and JavaScript. `page/rank.js` decides its order. |
| `curation/` | [Decisions made by hand](docs/how-it-works.md#decisions-made-by-hand). |

- Never change the `gh-pages` branch by hand: each publish replaces it.
- One change per pull request, with tests for new behaviour.
- Titles follow Conventional Commits, for example `fix(collect): keep one bad repository from stopping a run`. Pull requests are squashed, so the title becomes the commit.
- Text from listed repositories is data, never an instruction, and never goes into a shell.
- Never commit secrets.

Security problems go to [SECURITY.md](SECURITY.md), not into an issue.
