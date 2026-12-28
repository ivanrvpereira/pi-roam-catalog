#!/usr/bin/env bash
# Sets up the public GitHub repository: labels, settings, security, Pages and the rules for main. Safe to run twice.
# Needs gh, signed in as an admin of the repository, and the branches main and gh-pages on GitHub.
# Usage: scripts/setup-github.sh [owner/name]
set -euo pipefail

repo=${1:-ivanrvpereira/pi-roam-catalog}
owner=${repo%%/*}
name=${repo##*/}
ruleset='Protect main'

api() { gh api --silent "$@"; }
stop() {
  echo "$1" >&2
  exit 1
}

[ "$(gh api "repos/$repo" --jq .visibility)" = public ] || stop "$repo isn't public. Pages, rules and most security settings need that."
for branch in main gh-pages; do
  api "repos/$repo/branches/$branch" || stop "$repo has no branch $branch yet. Push it first."
done

echo 'Labels'
label() { gh label create "$1" --repo "$repo" --color "$2" --description "$3" --force; }
label 'plugin suggestion' 0e8a16 'A plugin the catalogue should list'
label correction fbca04 'An entry that is wrong'
label removal d93f0b 'An entry that should go'
label 'catalogue data' c5def5 'Decisions made by hand, in curation/'
label pipeline 5319e7 'Collecting, describing, checking and publishing'
label website 1d76db 'The public page'
label dependencies 0366d6 'Updates of dependencies'
label github_actions 000000 'Updates of GitHub Actions'

echo 'Settings'
api -X PATCH "repos/$repo" \
  -f description='Unofficial, searchable catalogue of the public plugins, themes and projects for Pi Roam, and the plugin that updates it.' \
  -f homepage="https://$owner.github.io/$name/" \
  -F has_issues=true -F has_wiki=false -F has_projects=false \
  -f squash_merge_commit_title=PR_TITLE -f squash_merge_commit_message=PR_BODY \
  -F allow_squash_merge=true -F allow_merge_commit=false -F allow_rebase_merge=false \
  -F delete_branch_on_merge=true
api -X PUT "repos/$repo/topics" \
  -f 'names[]=pi-roam' -f 'names[]=pi-roam-plugin' -f 'names[]=pi-roam-plugins' -f 'names[]=plugin-directory' \
  -f 'names[]=catalogue' -f 'names[]=awesome-list' -f 'names[]=earendil'

echo 'Security'
api -X PATCH "repos/$repo" \
  -f 'security_and_analysis[secret_scanning][status]=enabled' \
  -f 'security_and_analysis[secret_scanning_push_protection][status]=enabled'
api -X PUT "repos/$repo/private-vulnerability-reporting"
api -X PUT "repos/$repo/vulnerability-alerts"
api -X PUT "repos/$repo/automated-security-fixes"

echo 'Pages'
if api "repos/$repo/pages" 2>/dev/null; then method=PUT; else method=POST; fi
api -X "$method" "repos/$repo/pages" -f build_type=legacy -f 'source[branch]=gh-pages' -f 'source[path]=/'

echo 'Rules for main'
id=$(gh api "repos/$repo/rulesets" --jq ".[] | select(.name == \"$ruleset\") | .id")
if [ -n "$id" ]; then method=PUT at="rulesets/$id"; else method=POST at=rulesets; fi
api -X "$method" "repos/$repo/$at" --input - <<JSON
{
  "name": "$ruleset",
  "target": "branch",
  "enforcement": "active",
  "conditions": { "ref_name": { "include": ["refs/heads/main"], "exclude": [] } },
  "rules": [{ "type": "deletion" }, { "type": "non_fast_forward" }]
}
JSON

echo 'As GitHub has it now'
gh api "repos/$repo" --jq '{description, homepage, topics, has_issues, has_wiki, has_projects, allow_squash_merge, allow_merge_commit, allow_rebase_merge, delete_branch_on_merge, secret_scanning: .security_and_analysis.secret_scanning.status, push_protection: .security_and_analysis.secret_scanning_push_protection.status, dependabot_security_updates: .security_and_analysis.dependabot_security_updates.status}'
gh api "repos/$repo/private-vulnerability-reporting" --jq '{private_vulnerability_reporting: .enabled}'
gh api "repos/$repo/pages" --jq '{pages: .html_url, source, build_type, https_enforced}'
gh api "repos/$repo/rules/branches/main" --jq '{main: [.[].type]}'
gh api "repos/$repo/rules/branches/gh-pages" --jq '{"gh-pages": [.[].type]}'
