# Plugin catalogue

A searchable list of the public plugins, themes and projects for Pi Roam, and the Pi Roam plugin that updates it every day: https://ivanrvpereira.github.io/pi-roam-catalog/

It is unofficial and not made or approved by Earendil. **Being listed doesn't mean that a plugin was reviewed or is safe.** Look at its code before you install it. An AI model writes the categories, summaries and tags from each project's own text, so they can be wrong.

## Have an entry removed or corrected

[Open an issue](https://github.com/ivanrvpereira/pi-roam-catalog/issues/new) and name the entry. Removals go into `curation/removed.json`, which wins over everything else, also after the repository is renamed. While GitHub can't say what a repository with a removal is called now, no run goes on.

## What is listed

- Public GitHub repositories created on or after 13 December 2026 that have to do with Pi Roam. Older ones stay out, also when they hold a plugin.
- Copies, unchanged forks, templates and test plugins stay out. `data/excluded.json` on the `gh-pages` branch says which and why.
- A picture is copied into the page only where every licence the project states allows it. Otherwise the page shows it from its address on GitHub and keeps nothing.
- An install command is never copied from a README. It is made anew from the entry's own repository, or from an npm package that the repository itself declares and its text names. Where neither is clear, there is none. It keeps the branch, tag or version that the entry's own README names first, or that all texts agree on; never a commit.

Of a repository, the update reads its public facts, the names of its files, `plugin.json`, `package.json`, READMEs and pictures. It never clones, installs or runs anything from it.

## In which order

A search shows the best match first: the exact title, then words in the title, the tags, the names of author and repository, and the summary. Whole words come before beginnings of words, singular and plural are the same, and stars only break ties. Without a search, entries go by the stars of their repository, and repositories take turns, so none fills a list.

## Install and set up the plugin

You need Pi Roam 1.10 or newer on macOS or Linux, and these programs on the machine it runs on:

| Program | Debian, Ubuntu | Homebrew |
| --- | --- | --- |
| `git` | `git` | `git` |
| GitHub's `gh`, signed in | [cli.github.com](https://cli.github.com) | `gh` |
| `cwebp`, `gif2webp`, `webpmux` | `webp` | `webp` |

1. Make the GitHub repository that holds the catalogue: a fork or copy of this one. With its `gh-pages` branch it keeps the descriptions there are; without it, the model describes every entry again.
2. On that machine, run `gh auth login` as the user Pi runs as. The account needs write access to the repository.
3. Run `pi-roam plugin install git:github.com/ivanrvpereira/pi-roam-catalog`, or use **Plugins → Add plugin**.
4. Open **Plugin catalogue** from Home. Only the Pi's owner can. It says if a program is missing or `gh` is signed out.
5. Set the repository, the folder for the working copy, the time and time zone, and a model. The folder is made if it isn't there; one that holds anything else than a clean clone on `main` is refused. Press **Run now**.
6. Look at the result, then press **Publish this page**, or turn on **Publish by itself**.
7. On GitHub, under **Settings → Pages**, choose **Deploy from a branch**, `gh-pages`, `/ (root)`.

The plugin has its own clock and needs no session and no open page. A run that a restart cuts off goes on afterwards. Runs missed while Pi was down are made up for by one run at the next start. There is never more than one at a time.

The model gets one repository's text at a time: no tools, no session, no files. Its answers are checked before they are used. A run asks it at most 300 times, at most 150 of them to judge repositories, and takes turns between repositories; the rest waits for the next one. Without a model, or when it fails, new entries wait and old ones keep their description. A provider with a changed address or headers, or a compatible endpoint, can't be used here: Pi gives its settings to sessions only.

## What a run does

1. `prepare`: updates the working copy and its hand-made decisions, also when a run goes on.
2. `discover`: searches GitHub, npm and [pi-roam-directory](https://github.com/exomoon0/pi-roam-directory).
3. `gate`: decides by removal list, visibility and date before any file is read.
4. `judge`: asks the model about repositories that don't show whether they have to do with Pi Roam. Unsure means out.
5. `fetch`: reads the repositories that changed and chooses the pictures.
6. `describe`: asks the model about entries that are new or whose own text changed.
7. `build`: writes the page into `site/`.
8. `check`: looks at the result.

One bad repository, entry or picture doesn't stop a run: it is left out, or stays as the page has it when GitHub gives no whole answer, and the run's result says which and why. Pictures over 40 megapixels or 1,000 frames aren't opened. Of one repository at most 500 plugins and 10 MB of text are read, of a README line 10,000 characters. When GitHub fails for many repositories, the run ends and the page stays.

The check refuses the page when more than 10% of the entries are gone, an entry has no category or summary, a picture is missing, the data isn't valid, or something looks like a secret. Then nothing is published and the public page stays as it was. Publishing refuses anything but exactly the content that passed, and any repository but the one the run was for.

The page and its data are on the `gh-pages` branch, always as one commit, so replaced and removed pictures don't pile up. The plugin never commits to `main`.

## Without Pi

The collection needs only Node 24 or newer and the programs above. It refuses to work in a folder where the plugin is at work. In a clone:

```sh
node collect/cli.ts update --repo <owner/name>
node collect/cli.ts publish --repo <owner/name>
```

Each stage also runs alone (`node collect/cli.ts check --repo <owner/name>`). There is no model here, so new entries wait. After a large drop that you have looked at and want, run `check --allow-drop`, then `publish`.

## Decisions made by hand

`curation/` on `main` holds them. A run takes them from there.

| File | Holds |
| --- | --- |
| `removed.json` | What stays out: `{ "repo": "owner/name", "path": "folder", "why": "…" }`. Without `path`, the whole repository. |
| `repos.json` | Repositories that are related or not, forks that became projects of their own, and repositories to leave out. |
| `plugins.json` | Where copied plugins come from, and names of examples. |
| `pictures.json` | Pictures to skip or add, and which part of an animation to show. |

## Limits

- GitHub's search doesn't find everything and gives at most 1,000 results for a query. A new plugin can take days to appear.
- GitHub limits code searches to 10 a minute, so a run takes several minutes.
- A fork is listed only after it is named in `curation/repos.json`.
- A picture shown from GitHub disappears when its author moves it. The entry then shows as text until the next run.
- Removing an entry takes it off the page and the branch. GitHub may keep the replaced commit for a while.

## Develop

With Node 26.15.1 or newer:

```sh
npm install --ignore-scripts
npm run check
npm test
```

The tests use no network. Those of the plugin's page need Chromium: set `CHROMIUM_BIN` to its executable, or they are skipped.

`collect/` is the collection and knows nothing of Pi. `server/` and `web/` are the plugin. `page/` is the public page; `page/rank.js` decides its order.

## Licence

The code is under the [MIT licence](LICENSE). Descriptions, names and pictures of the listed projects belong to their authors. Some listings come from [pi-roam-directory](https://github.com/exomoon0/pi-roam-directory) by exomoon0, under the [MIT licence](licenses/pi-roam-directory.txt).
