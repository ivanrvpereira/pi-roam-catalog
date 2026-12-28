# How the catalogue works

What a run reads, decides, checks and publishes, how the page orders entries, and which decisions are made by hand.

## What a run does

1. `prepare`: updates the working copy and its hand-made decisions, also when a run goes on.
2. `discover`: searches GitHub, npm and [pi-roam-directory](https://github.com/exomoon0/pi-roam-directory).
3. `gate`: decides by removal list, visibility and date before any file is read.
4. `judge`: asks the model about repositories that don't show whether they have to do with Pi Roam. Unsure means out.
5. `fetch`: reads the repositories that changed and chooses the pictures.
6. `describe`: asks the model about entries that are new or whose own text changed.
7. `build`: writes the page into `site/`.
8. `check`: looks at the result.

Of a repository, a run reads its public facts, the names of its files, `plugin.json`, `package.json`, READMEs and pictures. It never clones, installs or runs anything from it.

One bad repository, entry or picture doesn't stop a run: it is left out, or stays as the page has it when GitHub gives no whole answer, and the run's result says which and why. When GitHub fails for many repositories, the run ends and the page stays.

An install command is made anew from the entry's own repository, or from an npm package that the repository itself declares and its text names. It keeps the branch, tag or version that the entry's own README names first. Where that README names no source, it keeps one only if all other texts agree on it. A commit is left off: it would keep people on it for good.

## Check and publish

The check refuses the page when more than 10% of the entries are gone, an entry has no category or summary, a picture is missing, the data isn't valid, or something looks like a secret. Then nothing is published and the public page stays as it was. Publishing refuses anything but exactly the content that passed, and any repository but the one the run was for.

The page and its data are on the `gh-pages` branch, always as one commit, so replaced and removed pictures don't pile up. `data/excluded.json` there says what was left out and why. The plugin never commits to `main`.

## In which order

A search shows the best match first: the exact title, then words in the title, the tags, the names of author and repository, and the summary. Whole words come before beginnings of words, singular and plural are the same, and stars only break ties. Without a search, entries go by the stars of their repository, and repositories take turns, so none fills a list.

## Decisions made by hand

`curation/` on `main` holds them. A run takes them from there.

| File | Holds |
| --- | --- |
| `removed.json` | What stays out: `{ "repo": "owner/name", "path": "folder", "why": "…" }`. Without `path`, the whole repository. |
| `repos.json` | Repositories that are related or not, forks that became projects of their own, and repositories to leave out. |
| `plugins.json` | Where copied plugins come from, names of examples, and plugins of a repository that are no entries of their own. |
| `pictures.json` | Pictures to skip or add, and which part of an animation to show. |

A removal wins over everything else, also after the repository is renamed. While GitHub can't say what a repository with a removal is called now, no run goes on.

## Limits

- Of one repository, a run reads at most 500 plugins and 10 MB of text, no file of 400 kB or more, and 10,000 characters of a README's line. Pictures over 40 megapixels or 1,000 frames aren't opened.
- A run asks the model at most 300 times. What is left waits for the next run.
- GitHub's search doesn't find everything and gives at most 1,000 results for a query. A new plugin can take days to appear.
- GitHub limits code searches to 10 a minute, so a run takes several minutes.
- A fork is listed only after it is named in `curation/repos.json`.
- A picture shown from GitHub disappears when its author moves it. The entry then shows as text until the next run.
- Removing an entry takes it off the page and the branch. GitHub may keep the replaced commit for a while.
