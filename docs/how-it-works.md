# How the catalogue works

What a run reads, decides, checks and publishes, how the page orders entries, and which decisions are made by hand.

## What a run does

1. `prepare`: updates the working copy and its hand-made decisions, also when a run goes on.
2. `discover`: searches GitHub, npm and [pi-roam-directory](https://github.com/exomoon0/pi-roam-directory).
3. `gate`: decides by removal list, visibility and the dates a repository was made and last pushed to before any file is read. Then it looks for evidence in the repositories that nothing says anything about yet.
4. `judge`: asks the model about repositories that don't show whether they have to do with Pi Roam. Unsure means out. A decision model settles the clear ones before.
5. `fetch`: reads the repositories that changed and chooses the pictures.
6. `describe`: asks the model about entries that are new or whose own text changed. A decision model first looks at the changed ones, and those whose description still fits keep it.
7. `build`: writes the page into `site/`.
8. `check`: looks at the result.

Of a repository, a run reads its public facts, the names of its files, `plugin.json`, `package.json`, READMEs and pictures. It never clones, installs or runs anything from it.

One bad repository, entry or picture doesn't stop a run: it is left out, or stays as the page has it when GitHub gives no whole answer, and the run's result says which and why. When GitHub fails for many repositories, the run ends and the page stays.

An install command is made anew from the entry's own repository, or from an npm package that the repository itself declares and its text names. It keeps the branch, tag or version that the entry's own README names first. Where that README names no source, it keeps one only if all other texts agree on it. A commit is left off: it would keep people on it for good.

## Which repositories have to do with Pi Roam

A repository is a clear case when a `plugin.json` in it names Pi Roam's schema, or the `package.json` beside one or at the top names Pi Roam's package. For any other, the model gets its description, topics and the names at its top, where its `plugin.json` files are, and the lines of its README around mentions of Pi Roam. It is asked again only when one of these or the question changes. Repositories nobody judged yet come first, and their owners take turns.

A repository made before 13 December 2026, when Pi Roam became public, is listed with its plugins alone, never as a project. It has to be a clear case or in pi-roam-directory: the model isn't asked. One that nobody pushed to since that day isn't read. Where it holds the same plugin as a newer repository, the newer one's is listed.

## What counts as a plugin

A run goes by the rules of Pi Roam 1.12:

- A `plugin.json` that Pi Roam reads: a name, version, title and description it takes, and no more than 16 KiB.
- A `server`, `worker` or `web` file (`.ts`, `.tsx`, `.js` or `.mjs`) at the top of the plugin's folder, no two of one kind. Where there is none, the folder's `src` counts, unless the repository lists its plugins.
- Where the repository's `package.json` lists its plugins in `chord.plugins`, only those.
- A plugin inside another plugin's folder is a part of it.

## Check and publish

The check refuses the page when too much is gone, an entry has no category or summary, a picture is missing, the data isn't valid, or something looks like a secret. Then nothing is published and the public page stays as it was.

Too much is gone when more than 10% of the published entries are, or more than half of a category that had ten or more. Entries are compared one by one, so new ones don't make up for lost ones, and a plugin whose repository is now listed as a project is lost. A renamed repository, a removal, and in the first run by new rules what these leave out on purpose don't count. The check names what is gone and why.

Publishing refuses anything but exactly the content that passed, and any repository but the one the run was for.

The page and its data are on the `gh-pages` branch, always as one commit, so replaced and removed pictures don't pile up. `data/excluded.json` there says what was left out and why. The plugin never commits to `main`.

## In which order

A search shows the best match first: the exact title, then words in the title, the tags, the names of author and repository, and the summary. Whole words come before beginnings of words, singular and plural are the same, and stars only break ties. Without a search, entries go by the stars of their repository, and repositories take turns, so none fills a list.

The featured plugins at the top are in the order a person gave them, and don't show again in the short lists of the categories below. A search or filter hides that row. Each is in the category Featured beside its own, and has a badge in lists and searches.

## Decisions made by hand

`curation/` on `main` holds them. A run takes them from there.

| File | Holds |
| --- | --- |
| `removed.json` | What stays out: `{ "repo": "owner/name", "path": "folder", "why": "…" }`. Without `path`, the whole repository. |
| `featured.json` | The plugins at the top of the page, in that order: `{ "repo": "owner/name", "path": "folder" }`, without `path` for one at the top of its repository. `whole` makes one card for a repository with several plugins, with a title, summary, category, install command and picture written by hand. One that isn't listed is left out and noted. |
| `repos.json` | Repositories that are related or not, forks that became projects of their own, and repositories to leave out. |
| `plugins.json` | Where copied plugins come from, and names of examples. |
| `pictures.json` | Pictures to skip or add, and which part of an animation to show. |

`submissions.txt` at the top of `main` holds the repositories people suggested and a maintainer accepted: one `owner/name` a line, and `#` starts a comment. They need not be found by a search or judged. All other rules hold for them too. A bad line is noted and left out. Without the file, or where it is a link, a run fails.

In a pull request, a check reads the new lines and their repositories through GitHub's API. It names lines that were taken out. It doesn't look for copies of listed plugins.

A removal wins over everything else, also after the repository is renamed. While GitHub can't say what a repository with a removal is called now, no run goes on.

## Limits

- Of one repository, a run reads at most 500 plugins and 10 MB of text, no file of 400 kB or more, and 10,000 characters of a README's line. Pictures over 40 megapixels or 1,000 frames aren't opened.
- A run asks the model at most 300 times. What is left waits for the next run. Questions to decision models don't count: there is at most one for each unclear repository and each entry whose text changed.
- GitHub's search doesn't find everything and gives at most 1,000 results for a query. A new plugin can take days to appear.
- GitHub limits code searches to 10 a minute, so a run takes several minutes.
- A fork is listed only after it is named in `curation/repos.json`.
- A picture shown from GitHub disappears when its author moves it. The entry then shows as text until the next run.
- Removing an entry takes it off the page and the branch. GitHub may keep the replaced commit for a while.
