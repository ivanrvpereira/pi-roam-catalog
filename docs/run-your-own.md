# Run your own catalogue

How to set up the plugin that collects the catalogue every day and publishes it to a repository of yours. **It is still being tested: please don't install it yet.**

You need Pi Roam 1.10 or newer on macOS or Linux, and these programs on the machine it runs on:

| Program | Debian, Ubuntu | Homebrew |
| --- | --- | --- |
| `git` | `git` | `git` |
| GitHub's `gh`, signed in | [cli.github.com](https://cli.github.com) | `gh` |
| `cwebp`, `gif2webp`, `webpmux` | `webp` | `webp` |

## Set it up

1. Make the GitHub repository that holds the catalogue: a public fork or copy of this one. With its `gh-pages` branch it keeps the descriptions there are; without it, the model describes every entry again.
2. The page's links and addresses name this repository. Change them in `page/index.html` and `page/app.js` on your `main` branch.
3. On the machine Pi runs on, run `gh auth login` as the user Pi runs as. GitHub Pages wants an admin of the repository with a verified e-mail address.
4. Run `pi-roam plugin install git:github.com/ivanrvpereira/pi-roam-catalog`, or use **Plugins → Add plugin**.
5. Open **Plugin catalogue** from Home. Only the Pi's owner can. It says if a program is missing or `gh` is signed out.
6. Set the repository, the folder for the working copy, the time and time zone, and a model. The folder is made if it isn't there; one that holds anything else than a clean clone on `main` is refused. Press **Run now**.
7. Look at the result, then press **Publish this page**, or turn on **Publish by itself**.
8. On GitHub, under **Settings → Pages**, choose **Deploy from a branch**, `gh-pages`, `/ (root)`. GitHub then puts each publish online within minutes; a failure shows under the repository's **Actions**, not in the plugin.

`scripts/setup-github.sh <owner/name>` does step 8 and sets up labels, security settings and rules as this repository has them. Read it first: it also changes the description, topics and merge settings.

## When it runs

The plugin has its own clock and needs no session and no open page. A run that a restart cuts off goes on afterwards. Runs missed while Pi was down are made up for by one run at the next start. There is never more than one at a time.

## Following a run

While a run is at work the plugin shows its stages, how much of the present one is done, how long ago it last said anything, the model it began with, and problems as they come up. A search of GitHub takes over ten minutes because of GitHub's limits.

**Stop** ends the run at work, and a restart doesn't take it up again. **Run now** within 12 hours goes on where it stopped. The daily runs go on as set; **Pause** holds those back.

**Log** shows the last 200 lines. The whole log of the last run is `work/run.log` in the working copy; `tail -F` follows it. A run that goes on after it was cut off adds to it, a new one begins it anew. Lines that look like they hold a credential are left out.

## The model

The model gets the text of one repository or one entry at a time: no tools, no session, no files. Its answers are checked before they are used. A run asks it at most 300 times, at most 150 of them to judge repositories, those nobody judged yet first. Descriptions take turns: one entry of each repository, then a second of each, so none uses up the requests. The rest waits for the next run. Without a model, or when it fails, new entries wait and old ones keep their description, and the run's result says why it failed. A provider with a changed address or headers, or a compatible endpoint, can't be used here: Pi gives its settings to sessions only.

### Decision models

A decision model writes no text: it says how probable an answer is, fast and for little. Where a model provider of your Pi offers them, as Radius does, a run asks two of them first, on that provider's account, and the model does the rest:

- `jev` judges unclear repositories. From 95% on, one is about Pi Roam; below 5% it isn't. The model is asked about those in between.
- `gemini-decision-2` gets the present description of an entry whose text changed, and the new text. The description is written anew only when it may be wrong or leave out a main feature.

Each did best at its question on examples judged by hand, and the limits hold for that model alone. Where nobody offers one, the model is asked about everything. The same happens when one fails, and the run's result then says why.

## Without Pi

The collection needs only Node 24 or newer and the programs above. It refuses to work in a folder where the plugin is at work. In a clone:

```sh
node collect/cli.ts update --repo <owner/name>
node collect/cli.ts publish --repo <owner/name>
```

Each stage also runs alone (`node collect/cli.ts check --repo <owner/name>`). There is no model here, so new entries wait. After a large drop that you have looked at and want, run `check --allow-drop`, then `publish`.
