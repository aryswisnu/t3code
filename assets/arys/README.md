# Thor Agent macOS icon

The macOS icon uses `thor-agent-artwork.png`, a black-and-white Thor portrait with a raised hammer and lightning. The artwork already holds the rounded-square shape, the rim and the shadow.

The script raises the contrast of the artwork by 20% and keeps its transparency. To generate the 1024-pixel icon and the previews, run this command from the repository root.

```sh
fnm exec --using=26.14.0 -- node assets/arys/make-thor-icon.mjs
```

The desktop packaging script creates the macOS `.icns` file from `thor-agent-macos-1024.png`.
