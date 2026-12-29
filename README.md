# Plugin catalogue

[![CI](https://github.com/ivanrvpereira/pi-roam-catalog/actions/workflows/ci.yml/badge.svg)](https://github.com/ivanrvpereira/pi-roam-catalog/actions/workflows/ci.yml)
[![Licence: MIT](https://img.shields.io/badge/licence-MIT-blue)](LICENSE)

A searchable page of the public plugins, themes and projects for Pi Roam: **[ivanrvpereira.github.io/pi-roam-catalog](https://ivanrvpereira.github.io/pi-roam-catalog/)**

[![The catalogue: categories on the left, plugins with pictures and short summaries on the right](docs/screenshot.webp)](https://ivanrvpereira.github.io/pi-roam-catalog/)

It is unofficial and not made or approved by Earendil. **Being listed doesn't mean that a plugin was reviewed or is safe:** look at its code before you install it. The featured plugins at the top are ones the maintainer tried and picked, which is no safety review. An AI model writes the categories, summaries and tags from each project's own text, so they can be wrong.

## Ask your agent

"Ask an agent what fits you" on the page gives you a prompt for an agent that can read your workspace. It searches [the catalogue as JSON](https://ivanrvpereira.github.io/pi-roam-catalog/data/catalog.json), one entry a line, which you can use for your own tools too. "Ask an agent about it" on a plugin gives you one that has an agent read the plugin's code before you install it.

## Suggest, correct or remove an entry

- [Suggest a plugin](https://github.com/ivanrvpereira/pi-roam-catalog/issues/new?template=1-suggest-a-plugin.yml)
- [Correct an entry](https://github.com/ivanrvpereira/pi-roam-catalog/issues/new?template=2-correct-an-entry.yml)
- [Remove an entry](https://github.com/ivanrvpereira/pi-roam-catalog/issues/new?template=3-remove-an-entry.yml). If it is yours, you need no reason.

Or add `owner/name` on its own line to [`submissions.txt`](submissions.txt) in a pull request. A check looks whether the repository is public, holds a plugin Pi Roam can load, and isn't listed or removed.

To help with the code, see [CONTRIBUTING.md](CONTRIBUTING.md). To report a security problem, see [SECURITY.md](SECURITY.md).

## What is listed

- Public GitHub repositories created on or after 13 December 2026 that have to do with Pi Roam. Of older ones, only their plugins for Pi Roam.
- As a plugin counts what Pi Roam can load: a folder with a valid `plugin.json` and a server, worker or web file. A part of another plugin has no entry of its own.
- Copies, unchanged forks, templates and test plugins stay out.
- A picture is copied into the page only where every licence the project states allows it. Otherwise the page shows it from its address on GitHub.
- Install commands are never copied from a README. They are made from the entry's own repository or npm package. Where neither is clear, there is none.

[How it works](docs/how-it-works.md) has the details.

## Run your own

The page is ready to use. The Pi Roam plugin in this repository, which is to update it every day, is still being tested: **please don't install it yet.** [Run your own](docs/run-your-own.md) describes how it will be set up.

## Licence and credits

The code is under the [MIT licence](LICENSE). It doesn't cover the descriptions, names and pictures of the listed projects, here and on the `gh-pages` branch: they belong to their authors, under each project's own licence.

Some listings come from [pi-roam-directory](https://github.com/exomoon0/pi-roam-directory) by exomoon0, under the [MIT licence](licenses/pi-roam-directory.txt). The Pi logo on the page belongs to Earendil and follows the brand guidelines in the press kit on [pi.dev](https://pi.dev): it only shows what the list is about.
