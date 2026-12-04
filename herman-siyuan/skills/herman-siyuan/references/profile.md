# Private profile

Save `profile.md` under `.config/herman-siyuan` in your user home on Linux, macOS or Windows (under `%USERPROFILE%` on Windows). Use one plain field per line. Copy this fictional example and replace the values.

```text
notebook: Sample Garden
read_connection: garden-reader
writer: garden-editor
```

Supply the notebook's display name and the exact client registration name of your read-only Sisyphus MCP connection. Your server must enforce access to that notebook and the permitted reads. The optional writer is the name of a trusted local workflow or an absolute path to your existing writer script. Omit it for read-only use.

For a script, keep its trusted `SKILL.md` beside it or one directory above its containing folder. If both locations contain guides, or yours lives elsewhere, set `writer_workflow` to the absolute path of the trusted Markdown guide. The guide specifies where the writer runs, what input it accepts and how to validate the result.

Register the connection yourself using your client's MCP settings. The profile holds selectors only. Keep commands, tokens and credential-file references out of it. On Windows, use `py -3` to run the route helper if that is your Python launcher.
