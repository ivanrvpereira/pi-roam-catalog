# Security

## Report a problem

Please [report it privately](https://github.com/ivanrvpereira/pi-roam-catalog/security/advisories/new), not in an issue. Only the newest version on `main` is supported.

A harmful plugin in the catalogue isn't a flaw of this project, but it should go: use the form to [remove an entry](https://github.com/ivanrvpereira/pi-roam-catalog/issues/new?template=3-remove-an-entry.yml), and tell GitHub about its repository.

## What the plugin can reach

A Pi Roam plugin runs with the rights of the user Pi runs as. This one uses:

- **The GitHub sign-in of `gh`** on that machine, to read public repositories and to push the `gh-pages` branch of the repository you choose. It stores no token of its own. That sign-in usually reaches all your repositories.
- **The sign-in of the model you choose**, through Pi.
- **The working copy's folder**, and the network: GitHub and its file servers, npm's search and your model provider.

Only the Pi's owner can open and steer it.

## Text from strangers

Names, descriptions, READMEs and pictures come from repositories anyone can make.

- The model gets that text with no tools, no session and no files, so an instruction hidden in it can at worst list something that doesn't belong, or give a wrong category, summary or tag. The answer has to fit a fixed shape.
- Nothing from a listed repository is cloned, installed or run. Install commands are made anew, never copied.
- Pictures are converted by the `webp` programs on your machine. Keep those up to date.
- The page shows the text as text, and its content security policy allows no scripts but its own.
- A page that holds something that looks like a credential is not published.
