# Making mods for RI Music

Open **Settings > Mods > Open folder**. The first time you get two examples to copy from. Every mod is one folder:

```
mods/
  my-mod/
    mod.json    name, about, author, version (optional)
    mod.css     a style mod
    mod.js      a script mod
```

Use `mod.css`, `mod.js` or both, up to 512 KB each. After a change press **Load again**. New mods start switched off.

> A script mod can do anything RI Music can do, including reading your library. Only switch on mods from people you trust.

## Style mods

Normal CSS on top of the app. Handy variables on `body`: `--c1 --c2 --c3` (background colours), `--accent` (buttons), `--blur`.

```css
body { --accent: #7dd3fc !important; }
```

## Script mods

Your script gets one object, `mod`. Anything added through it is removed when the mod is switched off.

| Call | What it does |
| --- | --- |
| `mod.onSong(song => …)` | a new song starts (`id title artist duration thumb source`) |
| `mod.onTime((now, length) => …)` | about 4 times a second while playing |
| `mod.onState(playing => …)` | play or pause |
| `mod.onStop(() => …)` | the mod is switched off: clean up your own things |
| `mod.every(seconds, () => …)` | again and again |
| `mod.song()` `mod.queue()` `mod.playing()` `mod.time()` | what is going on now |
| `mod.toggle()` `mod.next()` `mod.prev()` `mod.seek(seconds)` | control the player |
| `mod.toast(text)` | a short message on the screen |
| `mod.css(text)` `mod.add(element)` | add a style or an element |
| `mod.save(name, value)` `mod.load(name, fallback)` | remember something |
| `mod.log(text)` | write to `ri.log` |

```js
mod.onSong(song => { if (song.duration > 600) mod.toast('Long one! Get comfortable.'); });
```

A mod that fails three times is switched off by itself. So is one that froze or crashed the app while starting.
