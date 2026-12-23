# 404Lyrics for Spotifast

A port of [404Lyrics](https://github.com/Chrisss666/404Lyrics), a Spicetify
app by Christian Reitbauer-Rieger, to a plugin for
[Spotifast](https://spotifast.rocks). It replaces the lyrics panel and full
screen lyrics.

It needs a Spotifast build with the custom plugin system (plugin API 1).
Upstream Spotifast has none. The Spicetify app itself is not in this
repository; use the original for that.

## Features

- **Synchronised lyrics** from Spotifast, with LRCLIB as a fallback. Click a
  line to seek there.
- **Word-by-word karaoke** when Netease has real word timing for the song, and
  line sync when it does not. Word timing is never made up.
- **Translation** under each line, off by default.
- **Focus Mode**: only the line being sung and its neighbours.
- **Full screen visualizer**: an orb around the cover that follows the live
  sound of the computer Spotifast plays on. While another device plays, it
  makes up its motion.
- **Lyric cards**: pick up to 8 lines, then copy the image or save it as a PNG.
- **Backgrounds** from the artwork, with blur, dim and animation settings.

## Install

1. In Spotifast, open **Settings > Plugins** and click **Open folder**.
2. Put this folder, or a link to it, in there. In PowerShell:

   ```powershell
   New-Item -ItemType Junction -Path "<plugins folder>\404Lyrics" -Target "<this folder>"
   ```

3. Click **Refresh** and turn 404Lyrics on.

Its settings are on the same page.

## Network

The plugin may only reach the hosts listed in `spotifast-plugin.json`:

| Host | For | When |
| --- | --- | --- |
| `lrclib.net` | lyrics | Spotifast has none |
| `music.163.com` | word timing | "Word-by-word when available" is on (the default) |
| `translate.googleapis.com`, `clients5.google.com`, `api.mymemory.translated.net` | translation, tried in that order | translation is on |

The translation endpoints are unofficial and rate-limited. Lines that fail
keep showing the original. Translated lines are cached.

## Development

There is no build step. Spotifast runs the scripts in the order
`spotifast-plugin.json` lists them, in one shared scope; each exposes one
`LX*` object. Click **Refresh** to load a change.

```
spotifast-plugin.json  permissions, settings and script order
spotifast/host.js      stands in for the parts of Spicetify and the browser
                       that src/ uses
spotifast/main.js      state, loading, and the view, drawn on a canvas
src/net.js             GET helper and gated logging
src/settings.js        preferences and their defaults
src/player.js          track info, position, seek, subscriptions
src/providers.js       lyrics: Netease, Spotifast, LRCLIB; parsing
src/translate.js       translation providers, cache, batching
src/colors.js          palette from the artwork
src/sync.js            active line, active word, progress
src/visualizer.js      the orb
src/sharecard.js       lyric card drawing
```

`src/` is upstream's code and still speaks Spicetify, which `host.js`
translates. The only change there is the `host.listen` hook in
`visualizer.js`. Keep it that way, so that upstream's fixes merge cleanly:

```sh
git remote add upstream https://github.com/Chrisss666/404Lyrics.git   # once
git fetch upstream
git merge upstream/main
```

Files deleted here that changed upstream show up as conflicts; keep them
deleted.

## License

Copyright © 2026 Christian Reitbauer-Rieger (Chrisss666). Modified in December
2026 to run on Spotifast.

[GNU General Public License v3.0](LICENSE), as the original.
