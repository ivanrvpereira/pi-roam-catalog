# Changelog

## [0.2.0]

- **Stop** in the plugin ends the run at work. A restart doesn't take it up again.

## [0.1.0]

- The catalogue page with search, categories, pictures and install commands.
- Links to suggest a plugin and to correct or remove an entry, and to this repository.
- Prompts to copy, with which your own agent finds plugins that fit your workspace, or looks at one before you install it.
- A search shows the best match first. Without one, repositories take turns by their stars.
- Featured plugins at the top of the page, picked by hand in `curation/featured.json`.
- The Pi Roam plugin that updates it every day: collects, describes, checks and publishes.
- The plugin shows a run at work: its stage, how far it is, its model, problems as they come up, and its log.
- Decision models can settle which repositories are clearly about Pi Roam or not, and which descriptions still fit a changed text. The model does the rest.
- Install commands keep the branch, tag or version their author names.
- `submissions.txt`: repositories people suggest in a pull request, which a check looks at.
- Plugins in repositories older than Pi Roam are found and listed too, without the repository itself.
- Only what Pi Roam would load counts as a plugin.
- Unclear repositories are judged by where their manifests are and what their README says about Pi Roam.
- The check compares entries one by one, also in each category, and names what is gone and why.
- A run reads a limited part of each repository, shares the model's requests between repositories, and says why the model failed.
