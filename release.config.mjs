// Automated releases. On every push to master, semantic-release reads the commit messages (Conventional
// Commits) and decides the next version:
//   feat: ...                          minor (1.2.0 to 1.3.0)
//   fix: ... or perf: ...              patch (1.2.0 to 1.2.1)
//   a "!" after the type, or a BREAKING CHANGE: footer     major (1.2.0 to 2.0.0)
//   docs, chore, ci, test, refactor, deps, docker    no release
// It then updates CHANGELOG.md and the version in package.json, commits them, tags the commit and creates
// a GitHub Release with the notes. Docs: https://semantic-release.gitbook.io
export default {
	branches: ['master'],
	plugins: [
		'@semantic-release/commit-analyzer',
		'@semantic-release/release-notes-generator',
		['@semantic-release/changelog', { changelogFile: 'CHANGELOG.md' }],
		// The package is private, so this only updates the version in package.json and never publishes.
		['@semantic-release/npm', { npmPublish: false }],
		[
			'@semantic-release/git',
			{
				assets: ['CHANGELOG.md', 'package.json'],
				// biome-ignore lint/suspicious/noTemplateCurlyInString: semantic-release fills these placeholders in
				message: 'chore(release): ${nextRelease.version} [skip ci]\n\n${nextRelease.notes}',
			},
		],
		'@semantic-release/github',
	],
}
