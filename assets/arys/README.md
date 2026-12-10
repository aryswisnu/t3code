# Thor Agent macOS icon

The macOS icon uses the pearl and graphite hammer-T design.

To generate the 1024-pixel icon and the previews, run this command from the repository root.

```sh
fnm exec --using=26.14.0 -- node assets/arys/make-thor-icon.mjs
```

The desktop packaging script creates the macOS `.icns` file from `thor-agent-macos-1024.png`.
