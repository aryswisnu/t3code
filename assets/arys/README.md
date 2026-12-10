# Thor Agent macOS icon

The icon uses an ImageGen illustration based on _Tor's Fight with the Giants_ (1872) by Mårten Eskil Winge. The painting is in the public domain.

To generate the icon and previews from `thor-agent-artwork.png`, run this command from the repository root.

```sh
fnm exec --using=26.14.0 -- node assets/arys/make-thor-icon.mjs
```

To regenerate the painting crop used as the illustration reference, add the path to the original PNG after the script name.
