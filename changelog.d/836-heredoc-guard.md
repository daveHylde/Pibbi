### Added

- **File text no longer runs as commands (#836).** A bash call is refused when a heredoc's marker stands alone on a line again after the heredoc has closed: the text held its own marker, and the shell would run the rest of it. The refusal says to use the write tool, and so does the `live-changes` rule. Two heredocs one after another may share a marker. Verified by `test/heredoc-guard.test.ts`.
