// A script mod. `mod` is everything you get; what you add through it is removed again when the mod is switched off.
let n = mod.load('count', 0);
mod.onSong(song => {
  n++; mod.save('count', n);
  if (n % 10 === 0) mod.toast(`That was song number ${n}. Now: ${song.title}`);
});
